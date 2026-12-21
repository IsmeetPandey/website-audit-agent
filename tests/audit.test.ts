import { describe, expect, it } from "vitest";
import { auditHtml } from "../lib/audit";
import { getFixture, listFixtures } from "../lib/fixtures";
import type { AuditMeta } from "../lib/types";

const META: AuditMeta = {
  url: "https://example.com/",
  status: 200,
  responseTimeMs: 400,
};

function findingIds(html: string, meta: AuditMeta = META): string[] {
  return auditHtml(html, meta).findings.map((f) => f.id);
}

describe("auditHtml contracts", () => {
  it("is deterministic: same input -> identical output", () => {
    const html = "<html><head><title>Hi</title></head><body><p>x</p></body></html>";
    expect(auditHtml(html, META)).toEqual(auditHtml(html, META));
  });

  it("keeps every score within 0-100, even for a bare page", () => {
    const result = auditHtml("<html></html>", {
      url: "http://example.com/",
      status: 500,
      responseTimeMs: 9000,
      byteLength: 5_000_000,
    });
    for (const score of Object.values(result.scores)) {
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(100);
      expect(Number.isInteger(score)).toBe(true);
    }
    expect(result.overallScore).toBeGreaterThanOrEqual(0);
    expect(result.overallScore).toBeLessThanOrEqual(100);
  });

  it("every finding has id, severity, and non-empty evidence", () => {
    const result = auditHtml("<html><body></body></html>", META);
    expect(result.findings.length).toBeGreaterThan(0);
    for (const finding of result.findings) {
      expect(finding.id).toMatch(/^[a-z0-9-]+$/);
      expect(["error", "warning", "info"]).toContain(finding.severity);
      expect(finding.evidence.length).toBeGreaterThan(0);
      expect(finding.recommendation.length).toBeGreaterThan(0);
    }
  });
});

describe("auditHtml checks", () => {
  it("flags missing title, description, viewport, h1, and contact method", () => {
    const ids = findingIds("<html><body><p>Hello</p></body></html>");
    expect(ids).toContain("missing-title");
    expect(ids).toContain("missing-meta-description");
    expect(ids).toContain("missing-viewport");
    expect(ids).toContain("missing-h1");
    expect(ids).toContain("no-contact-method");
  });

  it("flags non-HTTPS and HTTP error status", () => {
    const ids = findingIds("<html></html>", {
      url: "http://example.com/",
      status: 404,
      responseTimeMs: 100,
    });
    expect(ids).toContain("not-https");
    expect(ids).toContain("http-error-status");
  });

  it("flags slow response and large page weight by severity bands", () => {
    const warn = auditHtml("<html></html>", { ...META, responseTimeMs: 2000, byteLength: 600_000 });
    expect(warn.findings.find((f) => f.id === "slow-response")?.severity).toBe("warning");
    expect(warn.findings.find((f) => f.id === "large-page-weight")?.severity).toBe("warning");

    const error = auditHtml("<html></html>", { ...META, responseTimeMs: 5000, byteLength: 2_000_000 });
    expect(error.findings.find((f) => f.id === "slow-response")?.severity).toBe("error");
    expect(error.findings.find((f) => f.id === "large-page-weight")?.severity).toBe("error");
  });

  it("counts image alt coverage as evidence", () => {
    const html =
      '<html lang="en"><body><h1>x</h1><img src="a.jpg"><img src="b.jpg" alt="Bee"></body></html>';
    const finding = auditHtml(html, META).findings.find((f) => f.id === "images-missing-alt");
    expect(finding?.evidence).toContain("1 of 2 images");
  });

  it("detects tel/mailto/WhatsApp contact links", () => {
    const html = `<html lang="en"><body><h1>x</h1>
      <a href="tel:+919999999999">call</a>
      <a href="mailto:hi@example.com">mail</a>
      <a href="https://wa.me/919999999999">chat</a></body></html>`;
    const ids = findingIds(html);
    expect(ids).not.toContain("no-contact-method");
    expect(ids).not.toContain("no-phone-link");
    expect(ids).not.toContain("no-email-link");
    expect(ids).not.toContain("no-whatsapp-link");
  });

  it("extracts business name from og:site_name, then title, then hostname", () => {
    const withOg = '<html><head><meta property="og:site_name" content="Acme Dental"></head></html>';
    expect(auditHtml(withOg, META).businessName).toBe("Acme Dental");
    const withTitle = "<html><head><title>Acme Dental | Implants</title></head></html>";
    expect(auditHtml(withTitle, META).businessName).toBe("Acme Dental");
    expect(auditHtml("<html></html>", META).businessName).toBe("example.com");
  });
});

describe("hand-labelled fixtures (eval set)", () => {
  it("has at least 12 fixtures", () => {
    expect(listFixtures().length).toBeGreaterThanOrEqual(12);
  });

  it("detected findings exactly match the hand labels for every fixture", () => {
    for (const fixture of listFixtures()) {
      const found = getFixture(fixture.id);
      expect(found, fixture.id).not.toBeNull();
      const detected = auditHtml(found!.html, found!.meta)
        .findings.map((f) => f.id)
        .sort();
      expect(detected, fixture.id).toEqual([...fixture.expectedFindings].sort());
    }
  });

  it("the good-site fixture scores 100 with zero findings", () => {
    const found = getFixture("good-site")!;
    const result = auditHtml(found.html, found.meta);
    expect(result.findings).toEqual([]);
    expect(result.overallScore).toBe(100);
  });
});

describe("regression: hostile markup (QA defects 1 and 3)", () => {
  it("audits ~500 KB of unclosed-tag soup fast (no quadratic regex)", () => {
    // No ">" anywhere: the old <a\b[^>]*> scan took ~13 s at 360 KB.
    const soup = "<a ".repeat(170_000) + "<title ".repeat(10_000);
    expect(soup.length).toBeGreaterThan(500_000);
    const started = performance.now();
    const result = auditHtml(soup, META);
    const elapsedMs = performance.now() - started;
    expect(elapsedMs).toBeLessThan(1000);
    expect(result.findings.map((f) => f.id)).toContain("missing-title");
  });

  it("audits unclosed tags with a distant closing bracket fast", () => {
    const soup = `${"<img ".repeat(100_000)}>`;
    const started = performance.now();
    auditHtml(soup, META);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("data-href / data-alt / data-src do not masquerade as real attributes", () => {
    const html = `<html lang="en"><body><h1>x</h1>
      <a data-href="tel:+919999999999">call</a>
      <a href="mailto:hi@example.com">mail</a>
      <img src="a.jpg" data-alt="not alt text">
      ${'<script data-src="x.js"></script>'.repeat(25)}
      </body></html>`;
    const ids = findingIds(html);
    expect(ids).toContain("no-phone-link"); // data-href="tel:..." must not pass
    expect(ids).not.toContain("no-email-link"); // real href still counts
    expect(ids).toContain("images-missing-alt"); // data-alt is not alt
    expect(ids).not.toContain("too-many-scripts"); // data-src is not src
  });
});
