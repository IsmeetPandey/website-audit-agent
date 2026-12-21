import { describe, expect, it } from "vitest";
import {
  UrlGuardError,
  assertHostnameResolvesPublic,
  isPrivateIp,
  validateUrl,
} from "../lib/url-guard";

describe("validateUrl accepts normal public URLs", () => {
  it.each([
    "https://example.com",
    "http://example.com/path?q=1",
    "https://sub.domain.example.co.in:8443/x",
    "https://8.8.8.8/",
  ])("accepts %s", (input) => {
    expect(validateUrl(input).hostname.length).toBeGreaterThan(0);
  });
});

describe("validateUrl blocks hostile input", () => {
  it.each([
    ["file:///etc/passwd", "unsupported-protocol"],
    ["ftp://example.com", "unsupported-protocol"],
    ["javascript:alert(1)", "unsupported-protocol"],
    ["gopher://example.com", "unsupported-protocol"],
    ["https://user:pass@example.com", "credentials-not-allowed"],
    ["http://localhost/admin", "blocked-host"],
    ["http://localhost:3000", "blocked-host"],
    ["http://foo.localhost", "blocked-host"],
    ["http://printer.local", "blocked-host"],
    ["http://db.internal", "blocked-host"],
    ["http://127.0.0.1", "blocked-host"],
    ["http://127.1.2.3:8080", "blocked-host"],
    ["http://10.0.0.5", "blocked-host"],
    ["http://172.16.0.1", "blocked-host"],
    ["http://172.31.255.255", "blocked-host"],
    ["http://192.168.1.1", "blocked-host"],
    ["http://169.254.169.254/latest/meta-data/", "blocked-host"], // cloud metadata
    ["http://0.0.0.0", "blocked-host"],
    ["http://[::1]", "blocked-host"],
    ["http://[fe80::1]", "blocked-host"],
    ["http://[fd00::1]", "blocked-host"],
    ["http://[::ffff:127.0.0.1]", "blocked-host"],
    ["not a url", "invalid-url"],
    ["", "invalid-url"],
    ["example.com", "invalid-url"], // scheme required
  ])("blocks %s with %s", (input, code) => {
    try {
      validateUrl(input);
      expect.unreachable(`expected ${input} to be blocked`);
    } catch (error) {
      expect(error).toBeInstanceOf(UrlGuardError);
      expect((error as UrlGuardError).code).toBe(code);
    }
  });

  it("blocks obfuscated loopback forms the URL parser normalizes", () => {
    // 0x7f000001 and 2130706433 both mean 127.0.0.1.
    for (const input of ["http://0x7f000001", "http://2130706433", "http://0177.0.0.1"]) {
      expect(() => validateUrl(input), input).toThrowError(UrlGuardError);
    }
  });

  it("rejects non-string input", () => {
    for (const input of [undefined, null, 42, {}, []]) {
      expect(() => validateUrl(input)).toThrowError(UrlGuardError);
    }
  });
});

describe("isPrivateIp", () => {
  it.each([
    ["8.8.8.8", false],
    ["1.1.1.1", false],
    ["172.15.0.1", false], // just outside 172.16/12
    ["172.32.0.1", false],
    ["100.63.0.1", false], // just outside CGNAT 100.64/10
    ["100.64.0.1", true],
    ["192.0.2.10", true], // documentation range
    ["255.255.255.255", true],
    ["::1", true],
    ["fe80::abcd", true],
    ["fc00::1", true],
    ["::ffff:7f00:1", true], // hex form of ::ffff:127.0.0.1
    ["2606:4700:4700::1111", false],
  ])("%s -> private=%s", (ip, expected) => {
    expect(isPrivateIp(ip)).toBe(expected);
  });
});

describe("assertHostnameResolvesPublic", () => {
  it("allows hostnames resolving only to public addresses", async () => {
    await expect(
      assertHostnameResolvesPublic("example.com", async () => [{ address: "93.184.216.34" }]),
    ).resolves.toBeUndefined();
  });

  it("blocks hostnames resolving to a private address (DNS rebinding shape)", async () => {
    await expect(
      assertHostnameResolvesPublic("evil.example.com", async () => [
        { address: "93.184.216.34" },
        { address: "127.0.0.1" },
      ]),
    ).rejects.toMatchObject({ code: "blocked-host" });
  });

  it("reports DNS failure as a typed error", async () => {
    await expect(
      assertHostnameResolvesPublic("nope.example.com", async () => {
        throw new Error("ENOTFOUND");
      }),
    ).rejects.toMatchObject({ code: "dns-failed" });
  });
});

describe("regression: embedded-IPv4 IPv6 SSRF forms (QA defect 2)", () => {
  it.each([
    "http://[::127.0.0.1]/", // IPv4-compatible, normalizes to ::7f00:1
    "http://[::7f00:1]/",
    "http://[64:ff9b::a9fe:a9fe]/", // NAT64 embedding 169.254.169.254
    "http://[64:ff9b::169.254.169.254]/",
    "http://[::ffff:0:127.0.0.1]/", // IPv4-translated
  ])("blocks %s", (input) => {
    expect(() => validateUrl(input), input).toThrowError(UrlGuardError);
  });

  it.each([
    ["::7f00:1", true],
    ["::127.0.0.1", true],
    ["::a00:1", true], // ::10.0.0.1
    ["64:ff9b::a9fe:a9fe", true],
    ["64:ff9b::7f00:1", true],
    ["::808:808", false], // ::8.8.8.8 public embedding
    ["64:ff9b::808:808", false], // NAT64 embedding public 8.8.8.8
    ["2606:4700:4700::1111", false], // ordinary public IPv6
  ])("isPrivateIp(%s) -> %s", (ip, expected) => {
    expect(isPrivateIp(ip)).toBe(expected);
  });

  it("still accepts public IPv6 URLs", () => {
    expect(validateUrl("https://[2606:4700:4700::1111]/").hostname).toContain("2606");
    expect(validateUrl("http://[64:ff9b::808:808]/").hostname).toContain("64:ff9b");
  });
});

describe("regression: DNS lookup deadline (QA defect 4)", () => {
  it("times out a hung DNS lookup with a typed fetch-timeout error", async () => {
    const started = Date.now();
    await expect(
      assertHostnameResolvesPublic(
        "slow.example.com",
        () => new Promise<Array<{ address: string }>>(() => undefined), // never resolves
        25,
      ),
    ).rejects.toMatchObject({ code: "fetch-timeout" });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("still resolves normally when DNS answers within the deadline", async () => {
    await expect(
      assertHostnameResolvesPublic(
        "example.com",
        async () => [{ address: "93.184.216.34" }],
        1000,
      ),
    ).resolves.toBeUndefined();
  });
});
