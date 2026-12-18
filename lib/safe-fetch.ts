// SSRF-safe page fetcher.
//
// To Prevent Server-Side Request Forgery
//
// DEFENSES here:
//  1. only http(s) on ports 80/443
//  2. block private / loopback / link-local / reserved IPs, v4 and v6
//  3. validate at CONNECT time via a custom DNS `lookup` (a check-then-fetch approach is
//     vulnerable to DNS rebinding: the name resolves to a public IP for the check, then a
//     private IP for the real connection)
//  4. follow redirects manually (each hop re-validated: a public URL can 302 to localhost)
//  5. hard caps on time, size, and content type
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 4;

export class FetchBlockedError extends Error {}

function isPrivateIPv4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || // "this" network
    a === 10 || // private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, incl. cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 192 && b === 0) || // protocol assignments
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast + reserved
  );
}

// Expand any IPv6 text form (compressed "::", embedded dotted quad) into 8 16-bit groups.
// We need real numbers, not string matching: the same address has many spellings, and the
// URL parser rewrites "::ffff:127.0.0.1" to "::ffff:7f00:1", which a regex on the dotted
// form would miss.
function ipv6Groups(ip: string): number[] | null {
  let v = ip.toLowerCase().split("%")[0]; // drop zone id
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (dotted) {
    const o = dotted[1].split(".").map(Number);
    if (o.some((n) => n > 255)) return null;
    v = v.slice(0, -dotted[1].length) + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = v.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  const nums = all.map((g) => parseInt(g, 16));
  return nums.length === 8 && nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? nums : null;
}

const v4From = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  if (net.isIPv6(ip)) {
    const g = ipv6Groups(ip);
    if (!g) return true; // can't parse => refuse
    const firstSixZero = g.slice(0, 6).every((n) => n === 0);
    if (g.every((n) => n === 0) || (g.slice(0, 7).every((n) => n === 0) && g[7] === 1)) return true; // :: and ::1
    // ::ffff:a.b.c.d (IPv4-mapped) and ::a.b.c.d (IPv4-compatible): judge the embedded IPv4
    if (g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff) return isPrivateIPv4(v4From(g[6], g[7]));
    if (firstSixZero) return isPrivateIPv4(v4From(g[6], g[7]));
    // 64:ff9b::/96 (NAT64) and 2002::/16 (6to4) also embed an IPv4 address
    if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((n) => n === 0)) return isPrivateIPv4(v4From(g[6], g[7]));
    if (g[0] === 0x2002) return isPrivateIPv4(v4From(g[1], g[2]));
    return (
      (g[0] & 0xfe00) === 0xfc00 || // unique local fc00::/7
      (g[0] & 0xffc0) === 0xfe80 || // link-local fe80::/10
      (g[0] & 0xff00) === 0xff00 // multicast ff00::/8
    );
  }
  return true; // not a valid IP at all: refuse
}

// Runs at connection time, for the address actually about to be connected to.
const guardedLookup: typeof dns.lookup = ((
  hostname: string,
  options: dns.LookupOptions | number,
  callback: (...args: unknown[]) => void,
) => {
  const opts = typeof options === "object" ? options : {};
  dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = addresses as dns.LookupAddress[];
    const bad = list.find((a) => isPrivateAddress(a.address));
    if (bad) return callback(new FetchBlockedError(`Blocked address for host ${hostname}`));
    if (opts.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}) as typeof dns.lookup;

export type FetchedPage = { url: string; contentType: string; body: string };

function fetchOnce(url: URL): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.request(
      url,
      {
        method: "GET",
        lookup: guardedLookup,
        timeout: TIMEOUT_MS,
        headers: {
          "User-Agent": "research-assistant-demo/1.0",
          Accept: "text/html,text/plain,application/xhtml+xml;q=0.9",
          "Accept-Encoding": "identity", // don't decompressing, so ask for plain bytes
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // Redirects: don't read the body, the caller handles the hop.
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, headers: res.headers, body: "" });
        }
        const type = String(res.headers["content-type"] ?? "");
        if (!/^(text\/|application\/xhtml)/i.test(type)) {
          res.destroy();
          return reject(new FetchBlockedError(`Unsupported content type: ${type || "unknown"}`));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) {
            res.destroy();
            return reject(new FetchBlockedError("Page too large"));
          }
          chunks.push(c);
        });
        res.on("end", () =>
          resolve({ status, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }),
        );
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("Request timed out")));
    req.on("error", reject);
    req.end();
  });
}

export async function safeFetch(rawUrl: string): Promise<FetchedPage> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new FetchBlockedError("Invalid URL");
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new FetchBlockedError("Only http(s) URLs are allowed");
    }
    if (url.username || url.password) throw new FetchBlockedError("Credentials in URL are not allowed");
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    if (port !== "80" && port !== "443") throw new FetchBlockedError("Only ports 80 and 443 are allowed");
    // A literal-IP host skips DNS (so `lookup` never runs): check it directly.
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host) && isPrivateAddress(host)) throw new FetchBlockedError("Blocked address");

    const res = await fetchOnce(url);
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.location;
      if (!location) throw new Error(`Redirect (${res.status}) without Location`);
      url = new URL(location, url); // resolve relative redirects; re-validated next loop
      continue;
    }
    if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
    return { url: url.toString(), contentType: String(res.headers["content-type"] ?? ""), body: res.body };
  }
  throw new Error("Too many redirects");
}
