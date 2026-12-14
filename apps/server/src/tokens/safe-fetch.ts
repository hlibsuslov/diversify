import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import pkg from "../../package.json" with { type: "json" };

/**
 * Downloads a third-party image for the icon cache. Logo URLs come from token lists and provider APIs, so every fetch is
 * hardened against SSRF: https only, every resolved IP must be public (checked inside the socket's DNS lookup, which also
 * defeats DNS rebinding), at most 2 redirects (each re-checked), at most 512 KB, 8 s in all, and only PNG, JPEG, WebP or GIF,
 * confirmed by the file's own first bytes. SVG is never accepted from outside: it can carry scripts and external references,
 * and the only SVGs the server serves are the ones it builds itself.
 */
export const MAX_BYTES = 512 * 1024;
/** Socket idle timeout. */
const TIMEOUT_MS = 6000;
/**
 * One deadline for the whole download: DNS, connect, every redirect hop and the body. The idle timeout alone lets a host
 * that sends a byte every few seconds hold a download, and every request waiting for that icon, open for days.
 */
const DEADLINE_MS = 8000;
const MAX_REDIRECTS = 2;

export type ImageType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";
const TYPES: ReadonlySet<string> = new Set<ImageType>(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export interface FetchedImage {
  type: ImageType;
  body: Buffer;
}

/** What the bytes are, going by their signature; the declared content type is not trusted. Null for anything else, SVG included. */
export function sniffImageType(body: Uint8Array): ImageType | null {
  const bytes = Buffer.from(body.buffer, body.byteOffset, Math.min(body.byteLength, 12));
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const head = bytes.subarray(0, 6).toString("latin1");
  if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

const NON_PUBLIC = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  NON_PUBLIC.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 96], // unspecified, loopback and the deprecated IPv4-compatible form
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32], // discard-only, IETF protocol assignments (incl. Teredo), documentation
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8], // unique-local, link-local, site-local, multicast
] as const)
  NON_PUBLIC.addSubnet(net, prefix, "ipv6");

/** The eight 16-bit groups of an IPv6 address (a trailing dotted quad is folded in), or null when it doesn't parse. */
function ipv6Groups(ip: string): number[] | null {
  let text = ip;
  const tail = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (tail) {
    const [a = 0, b = 0, c = 0, d = 0] = tail.slice(2, 6).map(Number);
    if ([a, b, c, d].some((n) => n > 255)) return null;
    text = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  const groups = [...head, ...Array<string>(Math.max(fill, 0)).fill("0"), ...rest];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

/** The IPv4 address an IPv6 one merely carries (IPv4-mapped, SIIT, NAT64 well-known prefix, 6to4), if any. */
function embeddedIpv4(g: number[]): string | null {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const quad = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  const zeros = (...groups: number[]) => groups.every((x) => x === 0);
  if (zeros(g0, g1, g2, g3, g4) && g5 === 0xffff) return quad(g6, g7); // ::ffff:a.b.c.d, also written ::ffff:7f00:1
  if (zeros(g0, g1, g2, g3) && g4 === 0xffff && g5 === 0) return quad(g6, g7); // ::ffff:0:a.b.c.d
  if (g0 === 0x64 && g1 === 0xff9b && zeros(g2, g3, g4, g5)) return quad(g6, g7); // 64:ff9b::a.b.c.d
  if (g0 === 0x2002) return quad(g1, g2); // 2002:ab:cd::/48 relays to a.b.c.d
  return null;
}

/**
 * True for loopback, private, link-local, CGNAT, multicast and other non-public ranges. IPv6 forms that
 * just wrap an IPv4 address are judged by the IPv4 inside; anything that isn't an IP literal counts as non-public.
 */
export function isPrivateIp(ip: string): boolean {
  const addr = (ip.replace(/^\[|\]$/g, "").split("%")[0] ?? "").toLowerCase();
  const family = isIP(addr);
  if (family === 4) return NON_PUBLIC.check(addr, "ipv4");
  if (family !== 6) return true;
  const groups = ipv6Groups(addr);
  if (!groups) return true;
  const inner = embeddedIpv4(groups);
  return inner !== null ? isPrivateIp(inner) : NON_PUBLIC.check(addr, "ipv6");
}

/** DNS lookup that refuses non-public addresses; used by the socket itself, so no TOCTOU gap. */
function publicLookup(
  hostname: string,
  options: object,
  cb: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, "");
    const list = addresses as LookupAddress[];
    const first = list[0];
    if (!first || list.some((a) => isPrivateIp(a.address)))
      return cb(Object.assign(new Error(`Refusing non-public address for ${hostname}`), { code: "EBLOCKED" }), "");
    if ((options as { all?: boolean }).all) return cb(null, list);
    cb(null, first.address, first.family);
  });
}

/**
 * The image at `url`, or null when the answer is not an acceptable image (wrong status, type, size or bytes, a redirect to
 * somewhere not allowed). A host that resolves to a non-public address, a timeout and network errors reject.
 * `deadline` is shared by every hop; when it fires, the request in flight is aborted and its socket destroyed.
 */
export async function safeFetchImage(url: string, deadline = AbortSignal.timeout(DEADLINE_MS), redirects = MAX_REDIRECTS): Promise<FetchedImage | null> {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.username || u.password) return null;
  // URL keeps the brackets of an IPv6 literal ("[::1]"), and Node connects to a literal without ever calling the DNS guard.
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0 && isPrivateIp(host)) return null;
  return new Promise((resolve, reject) => {
    const req = request(
      u,
      {
        method: "GET",
        lookup: publicLookup as never,
        timeout: TIMEOUT_MS,
        signal: deadline,
        headers: { accept: "image/*", "user-agent": `diversify-icons/${pkg.version}` },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
          res.resume();
          // A Location that isn't a URL ends the fetch: thrown here, inside the response callback, it would escape the promise.
          const next = URL.parse(res.headers.location, u);
          return resolve(next ? safeFetchImage(next.toString(), deadline, redirects - 1) : null);
        }
        const type = (res.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
        if (status !== 200 || !TYPES.has(type) || Number(res.headers["content-length"]) > MAX_BYTES) {
          res.resume();
          return resolve(null);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) {
            req.destroy();
            resolve(null);
          } else chunks.push(c);
        });
        res.on("end", () => {
          const body = Buffer.concat(chunks);
          // The declared type must match what the bytes are, and the type served is the one the bytes show.
          const actual = sniffImageType(body);
          resolve(actual !== null && actual === type ? { type: actual, body } : null);
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}
