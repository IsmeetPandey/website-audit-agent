import { describe, expect, it } from "vitest";
import { validateAuditRequest, validateDemoRequest } from "../lib/validate";

describe("validateAuditRequest (POST /api/audit)", () => {
  it("accepts a valid public URL", () => {
    const result = validateAuditRequest({ url: "https://example.com" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.url.hostname).toBe("example.com");
  });

  it.each([
    [null, "invalid-body"],
    ["https://example.com", "invalid-body"],
    [[], "invalid-body"],
    [{}, "invalid-url"],
    [{ url: 42 }, "invalid-url"],
    [{ url: "not a url" }, "invalid-url"],
    [{ url: "file:///etc/passwd" }, "unsupported-protocol"],
    [{ url: "http://127.0.0.1/admin" }, "blocked-host"],
  ])("rejects %j with %s and a human message", (body, code) => {
    const result = validateAuditRequest(body);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe(code);
      expect(result.message.length).toBeGreaterThan(0);
    }
  });
});

describe("validateDemoRequest (POST /api/audit/demo)", () => {
  it("accepts a fixture id", () => {
    const result = validateDemoRequest({ fixtureId: "good-site" });
    expect(result).toEqual({ ok: true, value: { fixtureId: "good-site" } });
  });

  it.each([null, {}, { fixtureId: "" }, { fixtureId: 7 }, { fixtureId: "   " }])(
    "rejects %j",
    (body) => {
      const result = validateDemoRequest(body);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe("invalid-body");
    },
  );
});
