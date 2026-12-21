import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditHtml } from "../lib/audit";
import {
  DraftTransitionError,
  templateDraftGenerator,
  topFindings,
  transitionDraft,
} from "../lib/draft";
import { getFixture } from "../lib/fixtures";

describe("draft state machine", () => {
  it("allows draft -> approved and draft -> rejected", () => {
    expect(transitionDraft("draft", "approved")).toBe("approved");
    expect(transitionDraft("draft", "rejected")).toBe("rejected");
  });

  it("approved and rejected are terminal", () => {
    for (const from of ["approved", "rejected"] as const) {
      for (const to of ["draft", "approved", "rejected"] as const) {
        expect(() => transitionDraft(from, to)).toThrowError(DraftTransitionError);
      }
    }
    expect(() => transitionDraft("draft", "draft")).toThrowError(DraftTransitionError);
  });

  it("the app has no send endpoint and no send function", () => {
    // Walk app/api: no route directory or file may be named for sending.
    const apiRoot = path.join(process.cwd(), "app", "api");
    const entries: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        entries.push(full);
        if (statSync(full).isDirectory()) walk(full);
      }
    };
    walk(apiRoot);
    for (const entry of entries) {
      expect(entry.toLowerCase()).not.toMatch(/send|mail|whatsapp|sms/);
      if (entry.endsWith(".ts")) {
        const source = readFileSync(entry, "utf8");
        expect(source).not.toMatch(/sendMail|sendMessage|nodemailer|twilio/i);
      }
    }
  });
});

describe("template draft generator", () => {
  it("names the business and cites the top findings with evidence", () => {
    const found = getFixture("no-viewport")!;
    const audit = auditHtml(found.html, found.meta);
    const draft = templateDraftGenerator.generate(audit);
    expect(draft).toContain("City Fitness Studio");
    expect(draft).toContain("No viewport meta tag");
    expect(draft).toContain(String(audit.overallScore));
    // Placeholder signature: the human fills in their own identity.
    expect(draft).toContain("[Your name]");
  });

  it("is deterministic for the same audit", () => {
    const found = getFixture("minimal-page")!;
    const audit = auditHtml(found.html, found.meta);
    expect(templateDraftGenerator.generate(audit)).toBe(
      templateDraftGenerator.generate(audit),
    );
  });

  it("handles a clean audit without inventing problems", () => {
    const found = getFixture("good-site")!;
    const audit = auditHtml(found.html, found.meta);
    const draft = templateDraftGenerator.generate(audit);
    expect(draft).toContain("Bright Dental Clinic");
    expect(draft).toContain("no major issues");
  });

  it("topFindings returns errors/warnings only, capped at 3", () => {
    const found = getFixture("minimal-page")!;
    const audit = auditHtml(found.html, found.meta);
    const top = topFindings(audit);
    expect(top.length).toBeLessThanOrEqual(3);
    expect(top.every((f) => f.severity !== "info")).toBe(true);
    expect(top[0].severity).toBe("error");
  });
});
