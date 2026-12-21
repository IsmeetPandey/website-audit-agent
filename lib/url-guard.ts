// SSRF guard for user-supplied URLs.
//
// CONTRACTS (enforced by tests/url-guard.test.ts):
// - Only http: and https: URLs are accepted. Credentials in the URL are
//   rejected. localhost / *.local / *.internal hostnames are rejected.
// - Literal private, loopback, link-local, CGNAT, and reserved IPs
//   (IPv4 and IPv6, including IPv4-mapped/compatible and NAT64
//   embedded-IPv4 IPv6 forms) are rejected.
// - assertHostnameResolvesPublic() additionally rejects hostnames whose
//   DNS answers point at any of those ranges.
//
// Known limitation (documented in README): DNS is checked before fetch,
// so a hostname that rebinds between check and connect (TOCTOU) is not
// fully prevented. This is a local/portfolio tool, not a hardened proxy;
// do not expose it as a public unauthenticated service as-is.

export class UrlGuardError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function inRange(value: number, base: string, prefixBits: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt === null) return false;
  const shift = 32 - prefixBits;
  return Math.floor(value / 2 ** shift) === Math.floor(baseInt / 2 ** shift);
}

/** True for loopback/private/link-local/CGNAT/reserved IPv4 addresses. */
export function isPrivateIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  if (value === null) return false;
  const blocked: Array<[string, number]> = [
    ["0.0.0.0", 8], // "this host on this network"
    ["10.0.0.0", 8], // private
    ["100.64.0.0", 10], // CGNAT shared address space
    ["127.0.0.0", 8], // loopback
    ["169.254.0.0", 16], // link-local (cloud metadata lives here)
    ["172.16.0.0", 12], // private
    ["192.0.0.0", 24], // IETF special registry
    ["192.0.2.0", 24], // TEST-NET-1 documentation
    ["192.168.0.0", 16], // private
    ["198.18.0.0", 15], // benchmarking
    ["198.51.100.0", 24], // TEST-NET-2 documentation
    ["203.0.113.0", 24], // TEST-NET-3 documentation
    ["240.0.0.0", 4], // reserved (includes 255.255.255.255)
  ];
  return blocked.some(([base, bits]) => inRange(value, base, bits));
}

/** Parse an IPv6 literal into its 8 16-bit groups, or null if invalid. */
function parseIpv6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  // Embedded dotted-quad tail ("::ffff:127.0.0.1") -> two hex groups.
  const v4Tail = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Tail) {
    const value = ipv4ToInt(v4Tail[1]);
    if (value === null) return null;
    const hi = Math.floor(value / 65536).toString(16);
    const lo = (value % 65536).toString(16);
    text = `${text.slice(0, text.length - v4Tail[1].length)}${hi}:${lo}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const groups: number[] = [];
    for (const part of side.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      groups.push(parseInt(part, 16));
    }
    return groups;
  };
  const head = parseSide(halves[0]);
  if (head === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = parseSide(halves[1]);
  if (tail === null || head.length + tail.length > 7) return null;
  return [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
}

function embeddedIpv4(groups: number[]): string {
  const hi = groups[6];
  const lo = groups[7];
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

/** True for loopback/private/link-local/unspecified IPv6 addresses. */
export function isPrivateIpv6(ip: string): boolean {
  const g = parseIpv6Groups(ip);
  if (g === null) return false;
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  // Embedded-IPv4 forms: block exactly when the embedded IPv4 is
  // private/reserved, so public embeddings stay reachable.
  //   ::a.b.c.d          IPv4-compatible ::/96 (covers :: and ::1,
  //                      whose embeddings 0.0.0.0 / 0.0.0.1 are in 0/8)
  //   ::ffff:a.b.c.d     IPv4-mapped
  //   ::ffff:0:a.b.c.d   IPv4-translated (SIIT)
  //   64:ff9b::a.b.c.d   NAT64 well-known prefix 64:ff9b::/96
  //                      (e.g. 64:ff9b::a9fe:a9fe embeds 169.254.169.254)
  if (
    zeros(0, 6) ||
    (zeros(0, 5) && g[5] === 0xffff) ||
    (zeros(0, 4) && g[4] === 0xffff && g[5] === 0) ||
    (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6))
  ) {
    return isPrivateIpv4(embeddedIpv4(g));
  }
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}
export function isPrivateIp(ip: string): boolean {
  return ip.includes(":") ? isPrivateIpv6(ip) : isPrivateIpv4(ip);
}

const BLOCKED_HOST_SUFFIXES = [".local", ".internal", ".localhost", ".home", ".lan"];

/**
 * Validate a user-supplied URL string. Returns the parsed URL or throws
 * UrlGuardError with a typed code. Pure — no DNS here.
 */
export function validateUrl(input: unknown): URL {
  if (typeof input !== "string" || input.trim() === "") {
    throw new UrlGuardError("invalid-url", "Provide a URL string, e.g. https://example.com");
  }
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new UrlGuardError("invalid-url", `"${input}" is not a valid URL. Include https://`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UrlGuardError(
      "unsupported-protocol",
      `Only http:// and https:// URLs can be audited, not ${url.protocol}//`,
    );
  }
  if (url.username || url.password) {
    throw new UrlGuardError("credentials-not-allowed", "URLs with embedded credentials are not accepted.");
  }
  const hostname = url.hostname.toLowerCase();
  if (!hostname) {
    throw new UrlGuardError("invalid-url", "URL has no hostname.");
  }
  if (
    hostname === "localhost" ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new UrlGuardError("blocked-host", `Auditing local/internal host "${hostname}" is blocked.`);
  }
  // Literal IP hostnames (URL parser normalizes odd forms like 0x7f000001
  // and 2130706433 to dotted-quad, so this check sees the real address).
  const bareHost = hostname.replace(/^\[|\]$/g, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(bareHost) || bareHost.includes(":")) {
    if (isPrivateIp(bareHost)) {
      throw new UrlGuardError("blocked-host", `Auditing private/reserved IP ${bareHost} is blocked.`);
    }
  }
  return url;
}

/**
 * Reject hostnames that resolve to private/reserved addresses.
 * `lookup` is injectable for tests; production uses node:dns.
 */
export async function assertHostnameResolvesPublic(
  hostname: string,
  lookup?: (host: string) => Promise<Array<{ address: string }>>,
  timeoutMs?: number,
): Promise<void> {
  const bareHost = hostname.replace(/^\[|\]$/g, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(bareHost) || bareHost.includes(":")) {
    return; // literal IPs were already checked in validateUrl
  }
  const resolve =
    lookup ??
    (async (host: string) => {
      const { lookup: dnsLookup } = await import("node:dns/promises");
      return dnsLookup(host, { all: true, verbatim: true });
    });
  let answers: Array<{ address: string }>;
  try {
    answers =
      timeoutMs === undefined
        ? await resolve(bareHost)
        : await withDeadline(resolve(bareHost), timeoutMs, bareHost);
  } catch (error) {
    if (error instanceof UrlGuardError) throw error;
    throw new UrlGuardError("dns-failed", `Could not resolve hostname "${bareHost}".`);
  }
  if (answers.length === 0) {
    throw new UrlGuardError("dns-failed", `Hostname "${bareHost}" resolved to no addresses.`);
  }
  for (const { address } of answers) {
    if (isPrivateIp(address)) {
      throw new UrlGuardError(
        "blocked-host",
        `Hostname "${bareHost}" resolves to a private/reserved address and is blocked.`,
      );
    }
  }
}

/**
 * Race a promise against a deadline. The underlying DNS lookup cannot be
 * cancelled, but the caller is unblocked at the deadline with a typed
 * fetch-timeout error instead of hanging past the overall fetch budget.
 */
async function withDeadline<T>(promise: Promise<T>, timeoutMs: number, host: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new UrlGuardError(
                "fetch-timeout",
                `Resolving hostname "${host}" timed out after ${timeoutMs} ms.`,
              ),
            ),
          Math.max(0, timeoutMs),
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
