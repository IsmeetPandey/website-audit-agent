// Pure request-body validators for the API routes, extracted so they can
// be unit-tested without spinning up Next.js.

import { UrlGuardError, validateUrl } from "./url-guard";

export type Validation<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** POST /api/audit body: { url: string } — also runs the SSRF URL guard. */
export function validateAuditRequest(body: unknown): Validation<{ url: URL }> {
  if (!isRecord(body)) {
    return { ok: false, code: "invalid-body", message: "Send a JSON body like { \"url\": \"https://example.com\" }." };
  }
  try {
    return { ok: true, value: { url: validateUrl(body.url) } };
  } catch (error) {
    if (error instanceof UrlGuardError) {
      return { ok: false, code: error.code, message: error.message };
    }
    throw error;
  }
}

/** POST /api/audit/demo body: { fixtureId: string } */
export function validateDemoRequest(body: unknown): Validation<{ fixtureId: string }> {
  if (!isRecord(body) || typeof body.fixtureId !== "string" || body.fixtureId.trim() === "") {
    return {
      ok: false,
      code: "invalid-body",
      message: "Send a JSON body like { \"fixtureId\": \"good-site\" }. GET /api/audit/demo lists fixture ids.",
    };
  }
  return { ok: true, value: { fixtureId: body.fixtureId.trim() } };
}
