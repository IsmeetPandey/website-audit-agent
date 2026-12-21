// Pure, deterministic website audit engine.
//
// CONTRACTS (enforced by tests/audit.test.ts and the eval harness):
// - auditHtml(html, meta) is pure: no I/O, no clock, no randomness.
//   Same input -> identical findings and scores, every time.
// - Scores are integers in [0, 100] per category plus a weighted overall.
// - Every finding carries `evidence` taken from the actual page.
//
// These are fetch-based heuristics over the raw HTML (title/meta lengths,
// viewport, alt coverage, contact links, page weight, response time...).
// They are NOT a browser lab test and do not render the page: JavaScript-
// injected content is invisible here. See README "Limitations".

import type {
  AuditMeta,
  AuditResult,
  Category,
  CategoryScores,
  Finding,
  Severity,
} from "./types";

// Scoring rubric (also documented in README). Each category starts at 100.
const DEDUCTIONS: Record<Severity, number> = { error: 25, warning: 12, info: 5 };
const CATEGORY_WEIGHTS: Record<Category, number> = {
  seo: 0.3,
  mobile: 0.25,
  contactability: 0.25,
  performance: 0.2,
};

// Thresholds, named so the rubric is auditable in one place.
export const THRESHOLDS = {
  titleMinChars: 15,
  titleMaxChars: 60,
  metaDescriptionMinChars: 70,
  metaDescriptionMaxChars: 160,
  slowResponseWarnMs: 1500,
  slowResponseErrorMs: 3000,
  largePageWarnBytes: 500_000,
  largePageErrorBytes: 1_500_000,
  manyScripts: 20,
  manyImages: 50,
  renderBlockingScripts: 5,
} as const;

// ---------- tiny tolerant HTML helpers (no parser dependency) ----------

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

// Linear-time tag scanning. The previous regexes (`<a\\b[^>]*>`,
// `<[^>]*>`, `<title[^>]*>([\\s\\S]*?)</title>`) backtracked
// quadratically on unclosed-tag soup ("<a <a <a ..." with no ">"):
// ~360 KB took ~13 s, blocking the event loop. The scanners below walk
// the string once with indexOf and cache the next ">" position, so a
// hostile page costs O(n) regardless of how many unclosed tags it has.
// A single tag longer than MAX_TAG_LENGTH is treated as malformed and
// skipped (real tags, even with srcset/data URIs, are far shorter).
const MAX_TAG_LENGTH = 16_384;

function stripTags(html: string): string {
  let text = "";
  let pos = 0;
  for (;;) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) {
      text += html.slice(pos);
      break;
    }
    const gt = html.indexOf(">", lt + 1);
    if (gt === -1) {
      text += html.slice(pos); // unclosed "<" at the end is literal text
      break;
    }
    text += `${html.slice(pos, lt)} `;
    pos = gt + 1;
  }
  return decodeEntities(text).replace(/\s+/g, " ").trim();
}

/**
 * Attribute value from a single tag string, or null. Handles ' " and bare.
 * The name must be preceded by whitespace (or start of string) so that
 * data-href / data-src / xhref never masquerade as href / src.
 */
function attr(tag: string, name: string): string | null {
  const match = tag.match(
    new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"),
  );
  if (!match) return null;
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? "");
}

interface OpenTag {
  tag: string;
  /** Index just past the closing ">". */
  end: number;
}

/** All `<name ...>` open tags, scanned in one linear pass. */
function openTags(html: string, name: string): OpenTag[] {
  const found: OpenTag[] = [];
  const lowerName = name.toLowerCase();
  let pos = 0;
  let nextGt = -2; // cached indexOf(">", pos); -2 = not computed yet
  for (;;) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) break;
    const nameStart = lt + 1;
    const nameEnd = nameStart + lowerName.length;
    let nameMatches = true;
    for (let k = 0; k < lowerName.length; k++) {
      const code = html.charCodeAt(nameStart + k);
      const lower = code >= 65 && code <= 90 ? code + 32 : code;
      if (lower !== lowerName.charCodeAt(k)) {
        nameMatches = false;
        break;
      }
    }
    const boundary = html[nameEnd];
    if (
      !nameMatches ||
      !(
        boundary === undefined ||
        boundary === " " ||
        boundary === "\t" ||
        boundary === "\n" ||
        boundary === "\r" ||
        boundary === "\f" ||
        boundary === "/" ||
        boundary === ">"
      )
    ) {
      pos = lt + 1;
      continue;
    }
    if (nextGt < lt) nextGt = html.indexOf(">", nameEnd);
    if (nextGt === -1) break; // no ">" anywhere after here: no more tags
    if (nextGt - lt + 1 > MAX_TAG_LENGTH) {
      // Malformed/oversized tag: skip this candidate, keep the cached
      // ">" so the next candidate does not rescan the same span.
      pos = nameEnd;
      continue;
    }
    found.push({ tag: html.slice(lt, nextGt + 1), end: nextGt + 1 });
    pos = nextGt + 1;
  }
  return found;
}

function tags(html: string, name: string): string[] {
  return openTags(html, name).map((open) => open.tag);
}

/** Inner HTML of the first `<name>...</name>`, or null. Linear scan. */
function elementInner(html: string, name: string): string | null {
  const open = openTags(html, name)[0];
  if (!open) return null;
  const close = new RegExp(`</${name}[^>]{0,64}>`, "i");
  close.lastIndex = open.end;
  const match = close.exec(html);
  if (!match) return null;
  return html.slice(open.end, match.index);
}

/** content="..." of <meta name|property="key">, or null. */
function metaContent(html: string, key: string): string | null {
  for (const tag of tags(html, "meta")) {
    const name = attr(tag, "name") ?? attr(tag, "property");
    if (name?.toLowerCase() === key) return attr(tag, "content");
  }
  return null;
}

function titleText(html: string): string | null {
  const inner = elementInner(html, "title");
  if (inner === null) return null;
  const text = stripTags(inner);
  return text.length > 0 ? text : null;
}

function hrefs(html: string): string[] {
  return tags(html, "a")
    .map((tag) => attr(tag, "href"))
    .filter((href): href is string => href !== null);
}

function businessName(html: string, url: string): string {
  const siteName = metaContent(html, "og:site_name")?.trim();
  if (siteName) return siteName;
  const title = titleText(html);
  if (title) {
    // "Bright Dental Clinic | Implants in Pune" -> "Bright Dental Clinic"
    const first = title.split(/\s*[|–—-]\s*/)[0].trim();
    if (first.length >= 2) return first;
    return title;
  }
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

// ---------- the audit ----------

export function auditHtml(html: string, meta: AuditMeta): AuditResult {
  const findings: Finding[] = [];
  const passed: string[] = [];
  const add = (
    id: string,
    category: Category,
    severity: Severity,
    title: string,
    evidence: string,
    recommendation: string,
  ) => findings.push({ id, category, severity, title, evidence, recommendation });

  const byteLength = meta.byteLength ?? new TextEncoder().encode(html).length;
  const lower = html.toLowerCase();

  // ----- SEO -----
  if (meta.status >= 400) {
    add("http-error-status", "seo", "error", "Page returns an HTTP error",
      `HTTP status ${meta.status} for ${meta.url}`,
      "Fix the server error so the page returns HTTP 200.");
  } else {
    passed.push(`HTTP status ${meta.status}`);
  }

  if (!meta.url.toLowerCase().startsWith("https://")) {
    add("not-https", "seo", "error", "Site is not served over HTTPS",
      `URL uses ${meta.url.split(":")[0]}:// — browsers mark it "Not secure"`,
      "Install a TLS certificate and redirect all traffic to HTTPS.");
  } else {
    passed.push("Served over HTTPS");
  }

  const title = titleText(html);
  if (!title) {
    add("missing-title", "seo", "error", "Missing <title> tag",
      "No <title> element found in the HTML",
      "Add a descriptive title of 15-60 characters with the main service and city.");
  } else if (title.length < THRESHOLDS.titleMinChars) {
    add("title-too-short", "seo", "warning", "Title tag is very short",
      `Title is ${title.length} characters: "${title}"`,
      "Expand the title to 15-60 characters describing the service and location.");
  } else if (title.length > THRESHOLDS.titleMaxChars) {
    add("title-too-long", "seo", "warning", "Title tag is too long",
      `Title is ${title.length} characters (search results truncate around 60): "${title}"`,
      "Shorten the title to 60 characters or fewer, key words first.");
  } else {
    passed.push(`Title tag (${title.length} chars)`);
  }

  const description = metaContent(html, "description")?.trim();
  if (!description) {
    add("missing-meta-description", "seo", "error", "Missing meta description",
      "No <meta name=\"description\"> found",
      "Add a 70-160 character meta description with a clear call to action.");
  } else if (description.length < THRESHOLDS.metaDescriptionMinChars) {
    add("meta-description-too-short", "seo", "warning", "Meta description is very short",
      `Meta description is ${description.length} characters: "${description}"`,
      "Expand the meta description to 70-160 characters.");
  } else if (description.length > THRESHOLDS.metaDescriptionMaxChars) {
    add("meta-description-too-long", "seo", "warning", "Meta description is too long",
      `Meta description is ${description.length} characters (truncated around 160 in results)`,
      "Shorten the meta description to 160 characters or fewer.");
  } else {
    passed.push(`Meta description (${description.length} chars)`);
  }

  const h1Count = tags(html, "h1").length;
  if (h1Count === 0) {
    add("missing-h1", "seo", "warning", "No <h1> heading",
      "No <h1> element found",
      "Add one <h1> stating the main service the page offers.");
  } else if (h1Count > 1) {
    add("multiple-h1", "seo", "warning", "Multiple <h1> headings",
      `Found ${h1Count} <h1> elements; one clear main heading works better`,
      "Keep a single <h1> and demote the rest to <h2>.");
  } else {
    passed.push("Single <h1> heading");
  }

  const htmlTag = tags(html, "html")[0] ?? "";
  if (!attr(htmlTag, "lang")) {
    add("missing-lang", "seo", "info", "Missing lang attribute",
      "<html> has no lang attribute",
      "Add lang=\"en\" (or the page language) to the <html> tag.");
  } else {
    passed.push(`lang="${attr(htmlTag, "lang")}"`);
  }

  const images = tags(html, "img");
  const imagesWithoutAlt = images.filter((tag) => {
    const alt = attr(tag, "alt");
    return alt === null || alt.trim() === "";
  });
  if (images.length > 0 && imagesWithoutAlt.length > 0) {
    const pct = Math.round((imagesWithoutAlt.length / images.length) * 100);
    add("images-missing-alt", "seo", pct >= 50 ? "warning" : "info",
      "Images missing alt text",
      `${imagesWithoutAlt.length} of ${images.length} images (${pct}%) have no alt text`,
      "Add short descriptive alt text to every meaningful image.");
  } else if (images.length > 0) {
    passed.push(`All ${images.length} images have alt text`);
  }

  if (lower.includes("application/ld+json") || lower.includes("itemscope")) {
    passed.push("Structured data present");
  } else {
    add("missing-structured-data", "seo", "info", "No structured data",
      "No JSON-LD or microdata found; search engines can't read business details directly",
      "Add LocalBusiness JSON-LD with name, phone, address, and opening hours.");
  }

  const canonical = tags(html, "link").some(
    (tag) => attr(tag, "rel")?.toLowerCase() === "canonical",
  );
  if (!canonical) {
    add("missing-canonical", "seo", "info", "No canonical link",
      "No <link rel=\"canonical\"> found",
      "Add a canonical link pointing to the preferred URL of this page.");
  } else {
    passed.push("Canonical link present");
  }

  if (!metaContent(html, "og:title") && !metaContent(html, "og:description")) {
    add("missing-open-graph", "seo", "info", "No Open Graph tags",
      "No og:title / og:description; shared links will look plain on WhatsApp and social apps",
      "Add og:title, og:description, and og:image so shared links show a rich preview.");
  } else {
    passed.push("Open Graph tags present");
  }

  // ----- Mobile -----
  const viewport = metaContent(html, "viewport");
  if (!viewport) {
    add("missing-viewport", "mobile", "error", "No viewport meta tag",
      "No <meta name=\"viewport\"> — phones render the desktop layout shrunk down",
      "Add <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">.");
  } else if (!/width\s*=\s*device-width/i.test(viewport)) {
    add("viewport-not-responsive", "mobile", "warning", "Viewport is not responsive",
      `Viewport content is "${viewport}" instead of width=device-width`,
      "Set the viewport to width=device-width, initial-scale=1.");
  } else {
    passed.push("Responsive viewport meta");
  }

  // ----- Contactability -----
  const links = hrefs(html);
  const hasPhone = links.some((h) => h.toLowerCase().startsWith("tel:"));
  const hasEmail = links.some((h) => h.toLowerCase().startsWith("mailto:"));
  const hasWhatsApp = links.some((h) =>
    /(wa\.me|api\.whatsapp\.com|whatsapp:)/i.test(h),
  );
  const hasContactPage = links.some((h) => /contact/i.test(h));
  const hasForm = tags(html, "form").length > 0;

  if (!hasPhone && !hasEmail && !hasWhatsApp && !hasContactPage && !hasForm) {
    add("no-contact-method", "contactability", "error", "No way to contact the business",
      "No tel:, mailto:, or WhatsApp link, no contact page link, and no form found",
      "Add a tap-to-call phone number and a WhatsApp link in the header.");
  } else {
    if (!hasPhone) {
      add("no-phone-link", "contactability", "warning", "No tap-to-call phone link",
        "No tel: link found; mobile visitors cannot call in one tap",
        "Wrap the phone number in a tel: link, visible in the header.");
    } else {
      passed.push("Tap-to-call phone link");
    }
    if (!hasEmail) {
      add("no-email-link", "contactability", "info", "No email link",
        "No mailto: link found",
        "Add a mailto: link for visitors who prefer email.");
    } else {
      passed.push("Email link");
    }
    if (!hasWhatsApp) {
      add("no-whatsapp-link", "contactability", "info", "No WhatsApp link",
        "No wa.me / WhatsApp link found",
        "Add a WhatsApp chat link — many customers prefer messaging over calling.");
    } else {
      passed.push("WhatsApp link");
    }
    if (hasContactPage) passed.push("Contact page link");
    if (hasForm) passed.push("Contact form present");
  }

  // ----- Performance (fetch-based proxy, not a browser lab test) -----
  if (meta.responseTimeMs > THRESHOLDS.slowResponseErrorMs) {
    add("slow-response", "performance", "error", "Slow server response",
      `HTML took ${meta.responseTimeMs} ms to fetch (over ${THRESHOLDS.slowResponseErrorMs} ms)`,
      "Speed up hosting / enable caching so the HTML arrives in under ~1.5 s.");
  } else if (meta.responseTimeMs > THRESHOLDS.slowResponseWarnMs) {
    add("slow-response", "performance", "warning", "Slow server response",
      `HTML took ${meta.responseTimeMs} ms to fetch (over ${THRESHOLDS.slowResponseWarnMs} ms)`,
      "Speed up hosting / enable caching so the HTML arrives in under ~1.5 s.");
  } else {
    passed.push(`HTML fetched in ${meta.responseTimeMs} ms`);
  }

  const kb = Math.round(byteLength / 1024);
  if (byteLength > THRESHOLDS.largePageErrorBytes) {
    add("large-page-weight", "performance", "error", "Very heavy HTML page",
      `HTML document is ${kb} KB before images and scripts are even counted`,
      "Trim inline scripts/styles and defer non-essential code; aim well under 500 KB of HTML.");
  } else if (byteLength > THRESHOLDS.largePageWarnBytes) {
    add("large-page-weight", "performance", "warning", "Heavy HTML page",
      `HTML document is ${kb} KB before images and scripts are even counted`,
      "Trim inline scripts/styles and defer non-essential code; aim well under 500 KB of HTML.");
  } else {
    passed.push(`HTML page weight ${kb} KB`);
  }

  const scripts = tags(html, "script").filter((tag) => attr(tag, "src"));
  if (scripts.length > THRESHOLDS.manyScripts) {
    add("too-many-scripts", "performance", "warning", "Many external scripts",
      `${scripts.length} external <script> files referenced`,
      "Bundle or remove scripts; every extra file delays the page on mobile data.");
  }

  const headHtml = elementInner(html, "head") ?? "";
  const blocking = tags(headHtml, "script").filter(
    (tag) => attr(tag, "src") && !/\b(async|defer)\b/i.test(tag),
  );
  if (blocking.length > THRESHOLDS.renderBlockingScripts) {
    add("render-blocking-scripts", "performance", "warning",
      "Render-blocking scripts in <head>",
      `${blocking.length} scripts in <head> load without async/defer, delaying first paint`,
      "Add defer/async to head scripts or move them to the end of <body>.");
  }

  if (images.length > THRESHOLDS.manyImages) {
    add("too-many-images", "performance", "warning", "Very many images",
      `${images.length} <img> elements on one page`,
      "Lazy-load below-the-fold images and compress them for mobile.");
  }

  // ----- Scores -----
  const scores: CategoryScores = {
    seo: 100, mobile: 100, contactability: 100, performance: 100,
  };
  for (const finding of findings) {
    scores[finding.category] = Math.max(
      0,
      scores[finding.category] - DEDUCTIONS[finding.severity],
    );
  }
  const overallScore = Math.round(
    (Object.keys(CATEGORY_WEIGHTS) as Category[]).reduce(
      (sum, category) => sum + scores[category] * CATEGORY_WEIGHTS[category],
      0,
    ),
  );

  // Deterministic order: category, then severity (error first), then id.
  const severityRank: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  findings.sort(
    (a, b) =>
      a.category.localeCompare(b.category) ||
      severityRank[a.severity] - severityRank[b.severity] ||
      a.id.localeCompare(b.id),
  );

  return {
    url: meta.url,
    businessName: businessName(html, meta.url),
    status: meta.status,
    responseTimeMs: meta.responseTimeMs,
    byteLength,
    scores,
    overallScore,
    findings,
    passedChecks: passed,
  };
}
