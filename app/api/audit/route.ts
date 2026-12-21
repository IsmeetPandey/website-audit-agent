// POST /api/audit { url } -> { audit, draft, draftStatus, source }
// Fetches one user-supplied URL (SSRF-guarded) and audits it.
// There is deliberately NO send endpoint anywhere in this app.

import { NextResponse } from "next/server";
import { auditHtml } from "../../../lib/audit";
import { templateDraftGenerator } from "../../../lib/draft";
import { fetchUrl } from "../../../lib/fetch-url";
import { UrlGuardError } from "../../../lib/url-guard";
import { validateAuditRequest } from "../../../lib/validate";
import type { ApiError, AuditApiResponse } from "../../../lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorResponse(code: string, message: string, status: number) {
  return NextResponse.json<ApiError>({ error: { code, message } }, { status });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("invalid-json", "Request body must be valid JSON.", 400);
  }

  const validation = validateAuditRequest(body);
  if (!validation.ok) {
    return errorResponse(validation.code, validation.message, 400);
  }

  try {
    const page = await fetchUrl(validation.value.url.toString());
    const audit = auditHtml(page.html, {
      url: page.finalUrl,
      status: page.status,
      responseTimeMs: page.responseTimeMs,
      byteLength: page.byteLength,
    });
    return NextResponse.json<AuditApiResponse>({
      audit,
      draft: templateDraftGenerator.generate(audit),
      draftStatus: "draft",
      source: "live",
    });
  } catch (error) {
    if (error instanceof UrlGuardError) {
      const status = error.code === "fetch-timeout" ? 504 : 400;
      return errorResponse(error.code, error.message, status);
    }
    return errorResponse("internal-error", "Unexpected error while auditing that URL.", 500);
  }
}
