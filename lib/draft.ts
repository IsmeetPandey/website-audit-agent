// Outreach draft generation + human-approval state machine.
//
// CONTRACTS (enforced by tests/draft.test.ts):
// - The app NEVER sends anything. There is no send function and no send
//   API route. "Approved" only records the human's decision in UI state;
//   the human copies the text and sends it themselves, outside this app.
// - State machine: draft -> approved | rejected. Both are terminal.
// - Draft generation sits behind the DraftGenerator adapter interface.
//   v1 ships a deterministic template generator (no API key, works
//   offline). An LLM-backed generator can implement the same interface
//   later without touching the UI or the state machine.

import type { AuditResult, DraftStatus, Finding } from "./types";

export class DraftTransitionError extends Error {}

const ALLOWED: Record<DraftStatus, DraftStatus[]> = {
  draft: ["approved", "rejected"],
  approved: [], // terminal: an approved draft cannot be un-approved or re-decided
  rejected: [], // terminal: run a fresh audit to create a new draft
};

export function transitionDraft(current: DraftStatus, next: DraftStatus): DraftStatus {
  if (!ALLOWED[current].includes(next)) {
    throw new DraftTransitionError(
      `Cannot move a draft from "${current}" to "${next}". ` +
        (current === "draft"
          ? "A draft can only be approved or rejected."
          : `"${current}" is final.`),
    );
  }
  return next;
}

export interface DraftGenerator {
  readonly name: string;
  generate(audit: AuditResult): string;
}

const SEVERITY_RANK = { error: 0, warning: 1, info: 2 } as const;

/** Top findings for outreach: errors first, then warnings, max 3. */
export function topFindings(audit: AuditResult, limit = 3): Finding[] {
  return [...audit.findings]
    .filter((finding) => finding.severity !== "info")
    .sort(
      (a, b) =>
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        a.id.localeCompare(b.id),
    )
    .slice(0, limit);
}

/**
 * Deterministic template draft. Every claim in it comes from the audit
 * findings (title + evidence), so it never invents problems.
 */
export const templateDraftGenerator: DraftGenerator = {
  name: "template-v1",
  generate(audit: AuditResult): string {
    const top = topFindings(audit);
    const lines: string[] = [
      `Hi ${audit.businessName} team,`,
      "",
      `I had a quick look at your website (${audit.url}) and ran it through a short audit of speed, SEO, mobile layout, and how easy it is for customers to contact you. Overall it scored ${audit.overallScore}/100.`,
      "",
    ];
    if (top.length === 0) {
      lines.push(
        "Good news: the basics are in good shape — no major issues stood out. If you are planning a redesign or want help getting more enquiries from the site, I would be happy to share a few ideas.",
      );
    } else {
      lines.push("A few things stood out that are likely costing you enquiries:");
      lines.push("");
      top.forEach((finding, index) => {
        lines.push(`${index + 1}. ${finding.title} — ${finding.evidence}.`);
        lines.push(`   Fix: ${finding.recommendation}`);
      });
      lines.push("");
      lines.push(
        "None of these need a full rebuild. I can fix them and re-audit the site so you can see the before/after scores. Would a short call this week work to walk through it?",
      );
    }
    lines.push("", "Thanks for your time,", "[Your name]", "[Your phone / WhatsApp]");
    return lines.join("\n");
  },
};
