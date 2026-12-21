// Eval harness: does the audit engine flag the right issues?
//
// Runs auditHtml over every hand-labelled fixture in fixtures/labels.json
// and scores finding detection (by finding id) with precision / recall.
// Writes evals/results.json — the README numbers come from that file.
//
// Run: npm run eval

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { auditHtml } from "../lib/audit";
import { getFixture, listFixtures } from "../lib/fixtures";

interface FixtureResult {
  id: string;
  expected: string[];
  detected: string[];
  truePositives: string[];
  falsePositives: string[];
  falseNegatives: string[];
  exactMatch: boolean;
  overallScore: number;
}

const results: FixtureResult[] = [];
let tp = 0;
let fp = 0;
let fn = 0;

for (const fixture of listFixtures()) {
  const found = getFixture(fixture.id);
  if (!found) throw new Error(`Fixture ${fixture.id} listed but not loadable`);
  const audit = auditHtml(found.html, found.meta);
  const detected = audit.findings.map((f) => f.id).sort();
  const expected = [...fixture.expectedFindings].sort();
  const truePositives = detected.filter((id) => expected.includes(id));
  const falsePositives = detected.filter((id) => !expected.includes(id));
  const falseNegatives = expected.filter((id) => !detected.includes(id));
  tp += truePositives.length;
  fp += falsePositives.length;
  fn += falseNegatives.length;
  results.push({
    id: fixture.id,
    expected,
    detected,
    truePositives,
    falsePositives,
    falseNegatives,
    exactMatch: falsePositives.length === 0 && falseNegatives.length === 0,
    overallScore: audit.overallScore,
  });
}

const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
const exactMatches = results.filter((r) => r.exactMatch).length;

const summary = {
  generatedBy: "npm run eval (scripts/eval.ts)",
  fixtureCount: results.length,
  labelledFindings: tp + fn,
  truePositives: tp,
  falsePositives: fp,
  falseNegatives: fn,
  precision: Number(precision.toFixed(4)),
  recall: Number(recall.toFixed(4)),
  f1: Number(f1.toFixed(4)),
  exactMatchFixtures: exactMatches,
  fixtures: results,
};

mkdirSync(path.join(process.cwd(), "evals"), { recursive: true });
writeFileSync(
  path.join(process.cwd(), "evals", "results.json"),
  JSON.stringify(summary, null, 2) + "\n",
);

console.log("website-audit-agent eval — finding detection vs hand labels\n");
console.log(
  `${"fixture".padEnd(32)} ${"score".padStart(5)}  ${"expected".padStart(8)}  ${"detected".padStart(8)}  result`,
);
for (const r of results) {
  const note = r.exactMatch
    ? "exact"
    : `FP: [${r.falsePositives.join(", ")}] FN: [${r.falseNegatives.join(", ")}]`;
  console.log(
    `${r.id.padEnd(32)} ${String(r.overallScore).padStart(5)}  ${String(r.expected.length).padStart(8)}  ${String(r.detected.length).padStart(8)}  ${note}`,
  );
}
console.log(
  `\n${results.length} fixtures, ${tp + fn} labelled findings: ` +
    `TP=${tp} FP=${fp} FN=${fn}`,
);
console.log(
  `precision=${precision.toFixed(3)} recall=${recall.toFixed(3)} f1=${f1.toFixed(3)} ` +
    `exact-match fixtures=${exactMatches}/${results.length}`,
);
console.log("Wrote evals/results.json");
