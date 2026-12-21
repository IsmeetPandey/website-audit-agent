// Shared types for the audit engine, draft generator, and API.
//
// Contract: an AuditResult is produced only by auditHtml() in lib/audit.ts.
// It is a pure function of (html, meta) — same input, same findings/scores.

export type Category = "seo" | "mobile" | "contactability" | "performance";
export type Severity = "error" | "warning" | "info";

export interface Finding {
  /** Stable machine-readable id, e.g. "missing-viewport". Eval labels use these. */
  id: string;
  category: Category;
  severity: Severity;
  /** Short human-readable title. */
  title: string;
  /** Evidence taken from the actual page (values, counts), never invented. */
  evidence: string;
  /** Concrete fix suggestion, reused in the outreach draft. */
  recommendation: string;
}

export interface AuditMeta {
  /** Final URL after redirects (or the fixture URL in demo mode). */
  url: string;
  /** HTTP status code of the fetched page. */
  status: number;
  /** Wall-clock time to fetch the page, in milliseconds. */
  responseTimeMs: number;
  /**
   * Size of the HTML document in bytes. Optional: auditHtml measures the
   * string itself when omitted. Fixtures set this to simulate large pages
   * without committing megabytes of sample HTML.
   */
  byteLength?: number;
}

export interface CategoryScores {
  seo: number;
  mobile: number;
  contactability: number;
  performance: number;
}

export interface AuditResult {
  url: string;
  /** Best-effort business name: og:site_name, else <title>, else hostname. */
  businessName: string;
  status: number;
  responseTimeMs: number;
  byteLength: number;
  /** 0-100 per category. */
  scores: CategoryScores;
  /** Weighted 0-100 overall score. */
  overallScore: number;
  findings: Finding[];
  /** Signals that passed, so a report can show strengths too. */
  passedChecks: string[];
}

export type DraftStatus = "draft" | "approved" | "rejected";

export interface AuditApiResponse {
  audit: AuditResult;
  /** Template-generated outreach draft. The app never sends it. */
  draft: string;
  draftStatus: DraftStatus;
  source: "live" | "demo";
}

export interface ApiError {
  error: { code: string; message: string };
}
