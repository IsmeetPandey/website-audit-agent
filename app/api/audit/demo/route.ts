// Seeded demo mode — no API key, works offline.
// GET  /api/audit/demo              -> list of demo fixtures
// POST /api/audit/demo { fixtureId } -> audit + draft for that fixture

import { NextResponse } from "next/server";
import { auditHtml } from "../../../../lib/audit";
import { templateDraftGenerator } from "../../../../lib/draft";
import { getFixture, listFixtures } from "../../../../lib/fixtures";
import { validateDemoRequest } from "../../../../lib/validate";
import type { ApiError, AuditApiResponse } from "../../../../lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    fixtures: listFixtures().map(({ id, name, description }) => ({ id, name, description })),
  });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json<ApiError>(
      { error: { code: "invalid-json", message: "Request body must be valid JSON." } },
      { status: 400 },
    );
  }

  const validation = validateDemoRequest(body);
  if (!validation.ok) {
    return NextResponse.json<ApiError>(
      { error: { code: validation.code, message: validation.message } },
      { status: 400 },
    );
  }

  const found = getFixture(validation.value.fixtureId);
  if (!found) {
    return NextResponse.json<ApiError>(
      {
        error: {
          code: "unknown-fixture",
          message: `No demo fixture "${validation.value.fixtureId}". GET /api/audit/demo lists valid ids.`,
        },
      },
      { status: 404 },
    );
  }

  const audit = auditHtml(found.html, found.meta);
  return NextResponse.json<AuditApiResponse>({
    audit,
    draft: templateDraftGenerator.generate(audit),
    draftStatus: "draft",
    source: "demo",
  });
}
