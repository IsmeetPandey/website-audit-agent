// Seeded demo fixtures: hand-labelled sample pages in fixtures/.
// Used by the demo API (works offline, no API key) and the eval harness.
// All businesses are fictional and URLs use the reserved .example TLD.

import { readFileSync } from "node:fs";
import path from "node:path";
import type { AuditMeta } from "./types";

export interface Fixture {
  id: string;
  name: string;
  description: string;
  file: string;
  url: string;
  status: number;
  responseTimeMs: number;
  byteLength?: number;
  expectedFindings: string[];
}

let cache: Fixture[] | null = null;

export function listFixtures(): Fixture[] {
  if (!cache) {
    const labelsPath = path.join(process.cwd(), "fixtures", "labels.json");
    const parsed = JSON.parse(readFileSync(labelsPath, "utf8")) as {
      fixtures: Fixture[];
    };
    cache = parsed.fixtures;
  }
  return cache;
}

export function getFixture(id: string): { fixture: Fixture; html: string; meta: AuditMeta } | null {
  const fixture = listFixtures().find((f) => f.id === id);
  if (!fixture) return null;
  const html = readFileSync(path.join(process.cwd(), "fixtures", fixture.file), "utf8");
  return {
    fixture,
    html,
    meta: {
      url: fixture.url,
      status: fixture.status,
      responseTimeMs: fixture.responseTimeMs,
      byteLength: fixture.byteLength,
    },
  };
}
