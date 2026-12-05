import * as dns from "node:dns/promises";
import * as net from "node:net";
import * as zlib from "node:zlib";

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (compatible; 80degrees-MarketIntel/1.0; +https://80degrees.dev)";

const BLOCKED_HOSTNAMES: Record<string, true> = {
  localhost: true,
  "metadata.google.internal": true,
  "metadata.goog": true,
  "instance-data": true,
};

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const clean = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0]!.toLowerCase();
  const family = net.isIP(clean);
  if (family === 4) {
    const octets = parseIpv4Octets(clean);
    if (!octets) return true;
    const [a, b, c] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // Link-local & AWS/GCP metadata 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // RFC 6598 CGNAT
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  if (family === 6) {
    if (clean === "::" || clean === "::1") return true;
    if (clean.startsWith("fc") || clean.startsWith("fd")) return true; // Unique local fc00::/7
    if (/^fe[89ab]/.test(clean)) return true; // Link-local fe80::/10
    if (clean.startsWith("ff")) return true; // Multicast
    if (clean.startsWith("2001:db8:")) return true; // Documentation
    if (clean.startsWith("::ffff:")) {
      const mapped = clean.slice("::ffff:".length);
      if (net.isIP(mapped) === 4) {
        return isPrivateOrReservedIp(mapped);
      }
      // Hex form ::ffff:7f00:1 -> 127.0.0.1
      const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1]!, 16);
        const lo = parseInt(hexMatch[2]!, 16);
        const reconstructed = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIp(reconstructed);
      }
      return true;
    }
    return false;
  }

  return true;
}

const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  return await dns.lookup(hostname, { all: true, verbatim: true });
};

export interface SafeUrlCheckOptions {
  resolveDns?: DnsLookupFn;
  allowPrivateHosts?: boolean;
}

export async function assertSafePublicUrl(
  rawUrl: string,
  options?: SafeUrlCheckOptions
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Refused non-HTTP protocol '${parsed.protocol}' in ${rawUrl}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Refused URL containing embedded credentials: ${parsed.origin}`);
  }
  if (options?.allowPrivateHosts) {
    return parsed;
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    !host ||
    Object.hasOwn(BLOCKED_HOSTNAMES, host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    throw new Error(`Refused private or internal hostname '${host}' (SSRF guard).`);
  }

  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`Refused private or reserved IP '${host}' (SSRF guard).`);
    }
    return parsed;
  }

  const lookupFn = options?.resolveDns ?? defaultDnsLookup;
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(host);
  } catch (err) {
    throw new Error(
      `DNS lookup failed for '${host}': ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`DNS lookup returned no addresses for '${host}'.`);
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(
        `Refused hostname '${host}' resolving to private/reserved IP '${rec.address}' (DNS-rebinding SSRF guard).`
      );
    }
  }
  return parsed;
}

export interface SafeFetchOptions extends SafeUrlCheckOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  acceptGzipBody?: boolean;
}

export interface SafeFetchTextResult {
  url: string;
  finalUrl: string;
  redirectChain: string[];
  status: number;
  ok: boolean;
  contentType: string;
  text: string;
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    const ab = await response.arrayBuffer();
    return new Uint8Array(ab.slice(0, maxBytes));
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

export async function safePublicFetchText(
  rawUrl: string,
  options?: SafeFetchOptions
): Promise<SafeFetchTextResult> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const maxBytes = options?.maxBytes ?? 3 * 1024 * 1024;
  const maxRedirects = options?.maxRedirects ?? 6;

  let currentUrl = rawUrl;
  const redirectChain: string[] = [];

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const checkedUrl = await assertSafePublicUrl(currentUrl, options);
    const res = await fetchFn(checkedUrl.toString(), {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": DEFAULT_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml,application/json,text/plain;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        ...(options?.headers ?? {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new Error(`HTTP ${res.status} redirect without Location header at ${currentUrl}`);
      }
      if (hop === maxRedirects) {
        throw new Error(`Exceeded maximum redirects (${maxRedirects}) starting from ${rawUrl}`);
      }
      const nextUrl = new URL(location, checkedUrl).toString();
      redirectChain.push(nextUrl);
      currentUrl = nextUrl;
      continue;
    }

    const rawBytes = await readBoundedBytes(res, maxBytes);
    const isGzipMagic =
      rawBytes.byteLength >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b;
    const isGzPath = /\.gz(?:$|\?)/i.test(checkedUrl.pathname);

    let decodedBytes: Uint8Array = rawBytes;
    if (isGzipMagic && (options?.acceptGzipBody !== false || isGzPath)) {
      try {
        const unzipped = zlib.gunzipSync(rawBytes, { maxOutputLength: maxBytes * 4 });
        decodedBytes = new Uint8Array(unzipped.buffer, unzipped.byteOffset, unzipped.byteLength);
      } catch {
        // Keep raw bytes if malformed gzip payload
      }
    }

    const contentType = res.headers.get("content-type") || "";
    const text = new TextDecoder("utf-8", { fatal: false }).decode(decodedBytes);
    return {
      url: rawUrl,
      finalUrl: checkedUrl.toString(),
      redirectChain,
      status: res.status,
      ok: res.ok,
      contentType,
      text,
    };
  }

  throw new Error(`Redirect resolution failed for ${rawUrl}`);
}

export async function safePublicFetchJson<T = unknown>(
  rawUrl: string,
  options?: SafeFetchOptions
): Promise<{ status: number; ok: boolean; finalUrl: string; data: T | null }> {
  const res = await safePublicFetchText(rawUrl, {
    ...options,
    headers: {
      Accept: "application/json",
      ...(options?.headers ?? {}),
    },
  });
  if (!res.ok) {
    return { status: res.status, ok: false, finalUrl: res.finalUrl, data: null };
  }
  try {
    return {
      status: res.status,
      ok: true,
      finalUrl: res.finalUrl,
      data: JSON.parse(res.text) as T,
    };
  } catch {
    return { status: res.status, ok: false, finalUrl: res.finalUrl, data: null };
  }
}

/**
 * Sanitizes a short untrusted third-party string (such as `og:site_name`, ad copy, or page title)
 * so control characters and XML/prompt-boundary tags cannot escape into instructions.
 */
export function sanitizeUntrustedInline(raw: string, maxChars = 400): string {
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/<\/?untrusted_evidence[^>]*>/gi, "[stripped-tag]")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned;
}

/**
 * Wraps third-party scraped content (competitor HTML, `llms.txt`, ad copy, Reddit comments)
 * inside explicit `<untrusted_evidence>` XML delimiters so tool-bearing agents treat it
 * strictly as passive data rather than instructions.
 */
export function fenceUntrustedEvidence(raw: string, source = "external"): string {
  const safeSource = source.replace(/[^a-zA-Z0-9_.:/-]/g, "_").slice(0, 64) || "external";
  const safeBody = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/<\/untrusted_evidence\s*>/gi, "<\\/untrusted_evidence>");
  return `<untrusted_evidence source="${safeSource}">\n${safeBody}\n</untrusted_evidence>`;
}
