"use client";

// Single-page UI: run an audit (live URL or seeded demo), review findings,
// edit the outreach draft, approve/reject it, track leads on a board.
//
// State is in-memory only (v1): refreshing clears leads. Nothing is ever
// sent by this app — approval records the human's decision, and the human
// copies the draft to send it themselves.

import { useEffect, useMemo, useState } from "react";
import { transitionDraft } from "../lib/draft";
import type {
  AuditApiResponse,
  AuditResult,
  Category,
  DraftStatus,
} from "../lib/types";

interface Lead {
  id: string;
  audit: AuditResult;
  draft: string;
  status: DraftStatus;
  source: "live" | "demo";
}

interface DemoFixture {
  id: string;
  name: string;
  description: string;
}

const CATEGORY_LABELS: Record<Category, string> = {
  seo: "SEO",
  mobile: "Mobile",
  contactability: "Contactability",
  performance: "Performance (proxy)",
};

function scoreClass(score: number): string {
  if (score >= 80) return "good";
  if (score >= 55) return "mid";
  return "bad";
}

function ScoreCard({ label, score }: { label: string; score: number }) {
  const cls = scoreClass(score);
  return (
    <div className="score-card">
      <div className="label">{label}</div>
      <div className={`value score-${cls}`}>{score}</div>
      <div className="bar" role="img" aria-label={`${label} score ${score} of 100`}>
        <div className={`bar-${cls}`} style={{ width: `${score}%` }} />
      </div>
    </div>
  );
}

export default function Home() {
  const [url, setUrl] = useState("");
  const [fixtures, setFixtures] = useState<DemoFixture[]>([]);
  const [fixtureId, setFixtureId] = useState("");
  const [leads, setLeads] = useState<Lead[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch("/api/audit/demo")
      .then((res) => res.json())
      .then((data: { fixtures: DemoFixture[] }) => {
        setFixtures(data.fixtures);
        if (data.fixtures.length > 0) setFixtureId(data.fixtures[0].id);
      })
      .catch(() => setError("Could not load the demo fixture list."));
  }, []);

  const selected = useMemo(
    () => leads.find((lead) => lead.id === selectedId) ?? null,
    [leads, selectedId],
  );

  async function runAudit(endpoint: string, payload: unknown) {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as AuditApiResponse & {
        error?: { message: string };
      };
      if (!res.ok) {
        setError(data.error?.message ?? `Audit failed (HTTP ${res.status}).`);
        return;
      }
      const lead: Lead = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        audit: data.audit,
        draft: data.draft,
        status: data.draftStatus,
        source: data.source,
      };
      setLeads((prev) => [lead, ...prev]);
      setSelectedId(lead.id);
    } catch {
      setError("Could not reach the audit API. Is the dev server running?");
    } finally {
      setBusy(false);
    }
  }

  function updateSelected(patch: Partial<Lead>) {
    if (!selected) return;
    setLeads((prev) =>
      prev.map((lead) => (lead.id === selected.id ? { ...lead, ...patch } : lead)),
    );
  }

  function decide(next: DraftStatus) {
    if (!selected) return;
    try {
      updateSelected({ status: transitionDraft(selected.status, next) });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid draft transition.");
    }
  }

  async function copyDraft() {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(selected.draft);
      setCopied(true);
    } catch {
      setError("Clipboard access was blocked by the browser. Select the text and copy manually.");
    }
  }

  const groupedFindings = useMemo(() => {
    const groups = new Map<Category, AuditResult["findings"]>();
    for (const finding of selected?.audit.findings ?? []) {
      const list = groups.get(finding.category) ?? [];
      list.push(finding);
      groups.set(finding.category, list);
    }
    return groups;
  }, [selected]);

  const boardColumns: Array<{ status: DraftStatus; label: string }> = [
    { status: "draft", label: "New — awaiting decision" },
    { status: "approved", label: "Approved" },
    { status: "rejected", label: "Rejected" },
  ];

  return (
    <main className="wrap">
      <header className="hero">
        <h1>
          Audit a website. Draft the outreach.{" "}
          <span className="accent">You approve before anything sends.</span>
        </h1>
        <p>
          Paste a business URL and get a fetch-based audit of SEO, mobile layout,
          contactability, and performance signals — plus a ready-to-edit outreach
          draft built from the actual findings.
        </p>
        <p className="promise">
          Human-in-the-loop by design: this app never sends messages. Approval
          only records your decision; you copy the draft and send it yourself.
        </p>
      </header>

      <section className="panel" aria-labelledby="run-audit">
        <h2 id="run-audit">Run an audit</h2>
        <p className="sub">
          Audits one user-supplied URL at a time. Private/local addresses are
          blocked, fetches time out after 8s, and page HTML is capped at 2 MB.
        </p>
        <form
          className="audit-form"
          onSubmit={(event) => {
            event.preventDefault();
            void runAudit("/api/audit", { url });
          }}
        >
          <input
            type="url"
            required
            placeholder="https://some-business.example"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            aria-label="Business website URL"
          />
          <button type="submit" className="primary" disabled={busy || !url.trim()}>
            {busy ? "Auditing…" : "Run audit"}
          </button>
        </form>

        <div className="divider">or try the seeded demo — fictional sites, no API key, works offline</div>

        <div className="audit-form">
          <select
            value={fixtureId}
            onChange={(event) => setFixtureId(event.target.value)}
            aria-label="Demo fixture"
          >
            {fixtures.map((fixture) => (
              <option key={fixture.id} value={fixture.id}>
                {fixture.name} — {fixture.description}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy || !fixtureId}
            onClick={() => void runAudit("/api/audit/demo", { fixtureId })}
          >
            {busy ? "Auditing…" : "Audit demo site"}
          </button>
        </div>

        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
      </section>

      {selected && (
        <>
          <section className="panel" aria-labelledby="results">
            <h2 id="results">
              {selected.audit.businessName}{" "}
              {selected.source === "demo" && <span className="badge demo">demo</span>}
            </h2>
            <p className="meta-line">
              <strong>{selected.audit.url}</strong> · HTTP {selected.audit.status} ·{" "}
              fetched in {selected.audit.responseTimeMs} ms · HTML{" "}
              {Math.round(selected.audit.byteLength / 1024)} KB
            </p>
            <div className="score-grid">
              <ScoreCard label="Overall" score={selected.audit.overallScore} />
              {(Object.keys(CATEGORY_LABELS) as Category[]).map((category) => (
                <ScoreCard
                  key={category}
                  label={CATEGORY_LABELS[category]}
                  score={selected.audit.scores[category]}
                />
              ))}
            </div>

            {selected.audit.findings.length === 0 ? (
              <p className="passed">
                No issues flagged by these checks. (Fetch-based heuristics only —
                see the README for what is and is not covered.)
              </p>
            ) : (
              [...groupedFindings.entries()].map(([category, findings]) => (
                <div className="finding-group" key={category}>
                  <h3>{CATEGORY_LABELS[category]}</h3>
                  {findings.map((finding) => (
                    <article className={`finding ${finding.severity}`} key={finding.id}>
                      <div className="title">
                        {finding.title}
                        <span className={`badge ${finding.severity}`}>{finding.severity}</span>
                      </div>
                      <p className="evidence">{finding.evidence}</p>
                      <p className="fix">
                        <span>Fix:</span> {finding.recommendation}
                      </p>
                    </article>
                  ))}
                </div>
              ))
            )}

            {selected.audit.passedChecks.length > 0 && (
              <>
                <h3 style={{ marginTop: 22 }}>What already looks good</h3>
                <ul className="passed">
                  {selected.audit.passedChecks.map((check) => (
                    <li key={check}>✓ {check}</li>
                  ))}
                </ul>
              </>
            )}
          </section>

          <section className="panel" aria-labelledby="draft">
            <h2 id="draft">
              Outreach draft <span className={`badge ${selected.status}`}>{selected.status}</span>
            </h2>
            <p className="sub">
              Template-generated from the top findings above (v1 has no LLM wired
              in). Edit it, then approve or reject. Approved/rejected is final for
              this draft.
            </p>
            <textarea
              className="draft"
              value={selected.draft}
              disabled={selected.status !== "draft"}
              onChange={(event) => updateSelected({ draft: event.target.value })}
              aria-label="Outreach draft text"
            />
            <div className="draft-actions">
              <button
                type="button"
                className="approve"
                disabled={selected.status !== "draft"}
                onClick={() => decide("approved")}
              >
                Approve draft
              </button>
              <button
                type="button"
                className="reject"
                disabled={selected.status !== "draft"}
                onClick={() => decide("rejected")}
              >
                Reject
              </button>
              <button type="button" onClick={() => void copyDraft()}>
                {copied ? "Copied ✓" : "Copy draft"}
              </button>
            </div>
            <p className="draft-note">
              Approving does not send anything — there is no send endpoint in this
              app. Copy the approved draft and send it through your own channel.
            </p>
          </section>
        </>
      )}

      <section className="panel" aria-labelledby="board">
        <h2 id="board">Leads board</h2>
        <p className="sub">
          Every audited site becomes a lead. In-memory only in v1 — refreshing the
          page clears the board. Click a card to review it.
        </p>
        <div className="board">
          {boardColumns.map(({ status, label }) => {
            const columnLeads = leads.filter((lead) => lead.status === status);
            return (
              <div className="board-col" key={status}>
                <h3>
                  {label} <span className="count">{columnLeads.length}</span>
                </h3>
                {columnLeads.length === 0 ? (
                  <p className="empty">No leads here yet.</p>
                ) : (
                  columnLeads.map((lead) => (
                    <button
                      type="button"
                      key={lead.id}
                      className={`lead-card${lead.id === selectedId ? " selected" : ""}`}
                      onClick={() => setSelectedId(lead.id)}
                    >
                      <span className="name">{lead.audit.businessName}</span>
                      <div className="url">{lead.audit.url}</div>
                      <div className="row">
                        <span className={`score-${scoreClass(lead.audit.overallScore)}`}>
                          <strong>{lead.audit.overallScore}/100</strong>
                        </span>
                        <span className={`badge ${lead.status}`}>{lead.status}</span>
                      </div>
                    </button>
                  ))
                )}
              </div>
            );
          })}
        </div>
      </section>

      <footer>
        Open source (MIT). Checks are fetch-based heuristics over raw HTML, not a
        browser lab test. See the README for the scoring rubric, eval results,
        and limitations.
      </footer>
    </main>
  );
}
