// Server-side fetching of a user-supplied URL, behind the SSRF guard.
//
// CONTRACTS:
// - Every hop (initial URL and each redirect) passes validateUrl() and
//   the DNS check before it is fetched. Max 5 redirects.
// - One 8s deadline covers the whole chain, DNS lookups included;
//   the body is capped at 2 MB
//   and reading stops as soon as the cap is exceeded.
// - Only HTML-ish content types are audited.

import {
  UrlGuardError,
  assertHostnameResolvesPublic,
  validateUrl,
} from "./url-guard";

export const FETCH_TIMEOUT_MS = 8_000;
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_REDIRECTS = 5;

export interface FetchedPage {
  html: string;
  finalUrl: string;
  status: number;
  responseTimeMs: number;
  byteLength: number;
}

export async function fetchUrl(input: string): Promise<FetchedPage> {
  let url = validateUrl(input);
  const startedAt = Date.now();
  const deadline = startedAt + FETCH_TIMEOUT_MS;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // DNS counts against the same overall deadline as the fetch itself.
    const dnsBudget = deadline - Date.now();
    if (dnsBudget <= 0) {
      throw new UrlGuardError("fetch-timeout", `Fetching ${url.hostname} timed out after ${FETCH_TIMEOUT_MS} ms.`);
    }
    await assertHostnameResolvesPublic(url.hostname, undefined, dnsBudget);

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new UrlGuardError("fetch-timeout", `Fetching ${url.hostname} timed out after ${FETCH_TIMEOUT_MS} ms.`);
    }

    let response: Response;
    try {
      response = await fetch(url, {
        redirect: "manual", // redirects are re-validated hop by hop below
        signal: AbortSignal.timeout(remaining),
        headers: {
          "user-agent": "website-audit-agent/1.0 (+https://github.com/IsmeetPandey/website-audit-agent)",
          accept: "text/html,application/xhtml+xml",
        },
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new UrlGuardError("fetch-timeout", `Fetching ${url.hostname} timed out after ${FETCH_TIMEOUT_MS} ms.`);
      }
      throw new UrlGuardError("fetch-failed", `Could not fetch ${url.toString()}. The site may be down or blocking automated requests.`);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) {
        throw new UrlGuardError("fetch-failed", `Site returned HTTP ${response.status} without a redirect target.`);
      }
      if (hop === MAX_REDIRECTS) {
        throw new UrlGuardError("too-many-redirects", `Site redirected more than ${MAX_REDIRECTS} times.`);
      }
      // Resolve relative redirects, then run the full guard on the target.
      url = validateUrl(new URL(location, url).toString());
      continue;
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType && !/(text\/html|application\/xhtml)/i.test(contentType)) {
      await response.body?.cancel().catch(() => undefined);
      throw new UrlGuardError(
        "not-html",
        `URL returned "${contentType}", not an HTML page. Audit a web page URL instead.`,
      );
    }

    let text: string;
    let byteLength: number;
    try {
      ({ text, byteLength } = await readBodyCapped(response));
    } catch (error) {
      // The AbortSignal deadline also bounds body reading; surface it as
      // the same typed timeout instead of a raw DOMException.
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new UrlGuardError("fetch-timeout", `Fetching ${url.hostname} timed out after ${FETCH_TIMEOUT_MS} ms.`);
      }
      throw error;
    }
    return {
      html: text,
      finalUrl: url.toString(),
      status: response.status,
      responseTimeMs: Date.now() - startedAt,
      byteLength,
    };
  }
  // Unreachable: the loop returns or throws on the last hop.
  throw new UrlGuardError("too-many-redirects", `Site redirected more than ${MAX_REDIRECTS} times.`);
}

async function readBodyCapped(
  response: Response,
): Promise<{ text: string; byteLength: number }> {
  if (!response.body) return { text: "", byteLength: 0 };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new UrlGuardError(
        "response-too-large",
        `Page HTML exceeds the ${Math.round(MAX_BODY_BYTES / 1024 / 1024)} MB audit cap.`,
      );
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(merged), byteLength: total };
}
