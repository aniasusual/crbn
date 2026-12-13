import { Database } from "bun:sqlite";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { telemetry } from "./telemetry-service";

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  emailVerified: boolean;
  providers: string[];
  agentaUid?: string | null;
  createdAt: string;
}

export interface VerifiedSession {
  sessionId: string;
  csrfToken: string;
  expiresAt: number;
  agentaAccessToken?: string | null;
  agentaRefreshToken?: string | null;
  agentaUid?: string | null;
  user: AuthenticatedUser;
}

export interface AuthProviderStatus {
  google: {
    enabled: boolean;
    configured: boolean;
    callbackUrl: string;
  };
  github: {
    enabled: boolean;
    configured: boolean;
    callbackUrl: string;
  };
  emailPassword: {
    enabled: boolean;
  };
  agentaBridge: {
    apiUrl: string;
  };
}

export class AuthHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string = "auth_error",
    public readonly retryAfterSec?: number
  ) {
    super(message);
    this.name = "AuthHttpError";
  }
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_SLIDING_RENEW_AFTER_MS = 60 * 60 * 1000; // Extend TTL once >1h elapsed
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OAUTH_EXCHANGE_TTL_MS = 60 * 1000; // 60 seconds single-use
const WS_TICKET_TTL_MS = 30 * 1000; // 30 seconds single-use

const RATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_FAILS_PER_ACCOUNT = 8;
const MAX_FAILS_GLOBAL_EMAIL = 15;
const MAX_FAILS_PER_IP = 25;
const MAX_SIGNUPS_PER_IP = 20;
const MAX_RATE_BUCKETS = 10_000;
const MAX_CONCURRENT_ARGON2 = 4;

export const SESSION_COOKIE_NAME = "crbn_session";
export const OAUTH_BIND_COOKIE_NAME = "crbn_oauth_bind";

const STRICT_EMAIL_RE =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

function decodeJwtExpMs(token: string | null | undefined): number | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
      exp?: unknown;
    };
    if (typeof payload?.exp === "number" && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
  } catch {}
  return null;
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  if (typeof aHex !== "string" || typeof bHex !== "string") return false;
  if (aHex.length !== bHex.length || aHex.length === 0 || aHex.length % 2 !== 0) return false;
  try {
    const bufA = Buffer.from(aHex, "hex");
    const bufB = Buffer.from(bHex, "hex");
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const hashA = crypto.createHash("sha256").update(a, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB) && a.length === b.length;
}

export function normalizeAndValidateEmail(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AuthHttpError(400, "Please enter a valid email address.", "invalid_email");
  }
  if (raw.includes("\0")) {
    throw new AuthHttpError(400, "Invalid characters in email address.", "invalid_email");
  }
  const normalized = raw.normalize("NFKC").trim().toLowerCase();
  if (normalized.length < 3 || normalized.length > 254 || !STRICT_EMAIL_RE.test(normalized)) {
    throw new AuthHttpError(400, "Please enter a valid email address.", "invalid_email");
  }
  return normalized;
}

export function normalizeAndValidatePassword(raw: unknown, isSignUp: boolean): string {
  if (typeof raw !== "string" || raw.includes("\0")) {
    throw new AuthHttpError(400, "Please enter a valid password.", "invalid_password");
  }
  const normalized = raw.normalize("NFKC");
  if (normalized.length > 128) {
    throw new AuthHttpError(
      400,
      "Password must be 128 characters or fewer.",
      "password_too_long"
    );
  }
  if (isSignUp && normalized.length < 8) {
    throw new AuthHttpError(
      400,
      "Password must be at least 8 characters long.",
      "password_too_short"
    );
  }
  if (!isSignUp && normalized.length < 1) {
    throw new AuthHttpError(400, "Please enter your password.", "invalid_password");
  }
  return normalized;
}

export function sanitizeDisplayName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .normalize("NFKC")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 100);
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

export function isTrustedFrontendOrigin(origin: string | null | undefined): boolean {
  if (!origin) return false;
  if (origin === "null" || origin === "file://" || origin.startsWith("app://")) {
    return false;
  }
  const extraAllowed = (process.env.CRBN_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (extraAllowed.includes(origin)) return true;
  const webOrigin = process.env.CRBN_WEB_ORIGIN?.trim();
  if (webOrigin && origin === webOrigin) return true;

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.origin !== origin) return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "[::1]") {
    return false;
  }
  // Strictly allow only the Studio's own frontend port (default 5173) and backend port,
  // NEVER untrusted preview ports (e.g. :3000-:3099) running user/generated code.
  const allowedFrontendPort = String(Number(process.env.VITE_PORT) || 5173);
  const allowedBackendPort = String(Number(process.env.BACKEND_PORT || process.env.PORT) || 8000);
  const effectivePort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  return effectivePort === allowedFrontendPort || effectivePort === allowedBackendPort;
}

export function validateOAuthRedirectOrigin(rawOrigin: string | null | undefined, fallbackReqUrl: URL): string {
  if (rawOrigin && isTrustedFrontendOrigin(rawOrigin)) {
    return rawOrigin;
  }
  if (rawOrigin && !isTrustedFrontendOrigin(rawOrigin)) {
    throw new AuthHttpError(400, "Untrusted redirect origin.", "invalid_redirect_origin");
  }
  const envWeb = process.env.CRBN_WEB_ORIGIN?.trim();
  if (envWeb && isTrustedFrontendOrigin(envWeb)) {
    return envWeb;
  }
  return `${fallbackReqUrl.protocol}//localhost:5173`;
}

export function buildCorsHeadersForRequest(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  const baseHeaders: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-CSRF-Token, X-Requested-With, Idempotency-Key, x-ag-messages-format, x-ag-session-response, X-Agenta-Auth-State, X-Agenta-Uid, X-Agenta-Session-Handle, X-Agenta-Access-Token, X-Agenta-Agent-Id, X-Crbn-Project, X-Crbn-Agent, X-Crbn-Override-Budget, Last-Event-ID, Range",
    "Access-Control-Allow-Private-Network": "true",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "no-referrer",
  };

  if (origin && isTrustedFrontendOrigin(origin)) {
    baseHeaders["Access-Control-Allow-Origin"] = origin;
    baseHeaders["Access-Control-Allow-Credentials"] = "true";
    baseHeaders["Vary"] = "Origin";
  } else if (origin?.startsWith("file://") || origin?.startsWith("app://")) {
    baseHeaders["Access-Control-Allow-Origin"] = origin;
    baseHeaders["Vary"] = "Origin";
  } else if (origin === "null") {
    const hasBearer = Boolean(req.headers.get("authorization")?.toLowerCase().startsWith("bearer "));
    const hasSessionCookie = Boolean(parseCookies(req.headers.get("cookie"))[SESSION_COOKIE_NAME]);
    const pathname = new URL(req.url).pathname;
    const isPreAuthPost =
      req.method === "POST" &&
      !hasSessionCookie &&
      (pathname === "/api/auth/signin" ||
        pathname === "/api/auth/signup" ||
        pathname === "/api/auth/oauth/exchange" ||
        pathname === "/api/auth/oauth/desktop-poll" ||
        /^\/api\/auth\/oauth\/(google|github)\/desktop-start$/.test(pathname));
    if (hasBearer || isPreAuthPost || req.method === "OPTIONS") {
      baseHeaders["Access-Control-Allow-Origin"] = "null";
      baseHeaders["Vary"] = "Origin";
    }
  }
  return baseHeaders;
}

/**
 * Reject cross-origin requests originating from untrusted websites (CSRF & CSWSH defense).
 */
export function enforceOriginSafety(req: Request, isWebSocketUpgrade = false): void {
  const origin = req.headers.get("origin");
  const method = req.method.toUpperCase();
  const isStateChanging =
    isWebSocketUpgrade ||
    method === "POST" ||
    method === "PUT" ||
    method === "DELETE" ||
    method === "PATCH";

  if (!isStateChanging) return;

  const isElectronFileOrigin = Boolean(
    origin && (origin === "null" || origin.startsWith("file://") || origin.startsWith("app://"))
  );
  const hasBearer = Boolean(req.headers.get("authorization")?.toLowerCase().startsWith("bearer "));
  const hasSessionCookie = Boolean(parseCookies(req.headers.get("cookie"))[SESSION_COOKIE_NAME]);
  const pathname = new URL(req.url).pathname;
  const isCookieFreeAuthPost =
    !isWebSocketUpgrade &&
    method === "POST" &&
    !hasSessionCookie &&
    (pathname === "/api/auth/signin" ||
      pathname === "/api/auth/signup" ||
      pathname === "/api/auth/oauth/exchange" ||
      pathname === "/api/auth/oauth/desktop-poll" ||
      /^\/api\/auth\/oauth\/(google|github)\/desktop-start$/.test(pathname));
  if (origin) {
    if (!isTrustedFrontendOrigin(origin) && !isElectronFileOrigin) {
      throw new AuthHttpError(403, "Forbidden cross-origin request.", "forbidden_origin");
    }
    if (isElectronFileOrigin && !hasBearer && !isCookieFreeAuthPost) {
      throw new AuthHttpError(
        403,
        "Null/file-origin cookie request blocked (CSRF protection).",
        "forbidden_null_origin"
      );
    }
  }

  const secFetchSite = req.headers.get("sec-fetch-site")?.toLowerCase();
  if (secFetchSite === "cross-site") {
    const allowedElectronCrossSite = isElectronFileOrigin && (hasBearer || isCookieFreeAuthPost);
    if ((!origin || !isTrustedFrontendOrigin(origin)) && !allowedElectronCrossSite) {
      throw new AuthHttpError(403, "Cross-site request blocked.", "forbidden_cross_site");
    }
  }
}

class AsyncSemaphore {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      const gate = Promise.withResolvers<void>();
      this.queue.push(gate.resolve);
      await gate.promise;
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

interface RateBucket {
  timestamps: number[];
}

class SlidingWindowLimiter {
  private buckets = new Map<string, RateBucket>();

  private pruneAndGet(key: string, now: number): number[] {
    if (this.buckets.size >= MAX_RATE_BUCKETS && !this.buckets.has(key)) {
      for (const [k, b] of this.buckets) {
        if (b.timestamps.every((t) => now - t > RATE_WINDOW_MS) || this.buckets.size >= MAX_RATE_BUCKETS) {
          this.buckets.delete(k);
        }
        if (this.buckets.size <= Math.floor(MAX_RATE_BUCKETS * 0.75)) break;
      }
    }
    const existing = this.buckets.get(key);
    if (!existing) return [];
    const active = existing.timestamps.filter((t) => now - t < RATE_WINDOW_MS);
    if (active.length === 0) {
      this.buckets.delete(key);
      return [];
    }
    existing.timestamps = active;
    return active;
  }

  reserve(key: string, maxAttempts: number, now = Date.now()): number {
    const active = this.pruneAndGet(key, now);
    if (active.length >= maxAttempts) {
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000));
      throw new AuthHttpError(
        429,
        `Too many attempts. Please try again in ${retryAfterSec} seconds.`,
        "rate_limited",
        retryAfterSec
      );
    }
    active.push(now);
    this.buckets.set(key, { timestamps: active });
    return now;
  }

  refund(key: string, stamp: number): void {
    const existing = this.buckets.get(key);
    if (!existing) return;
    const idx = existing.timestamps.indexOf(stamp);
    if (idx >= 0) existing.timestamps.splice(idx, 1);
    if (existing.timestamps.length === 0) this.buckets.delete(key);
  }

  clear(key: string): void {
    this.buckets.delete(key);
  }
}

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  avatar_url: string | null;
  password_hash: string | null;
  email_verified: number;
  agenta_uid: string | null;
  created_at: number;
  updated_at: number;
}

interface SessionJoinRow {
  session_id: string;
  csrf_token: string;
  expires_at: number;
  agenta_access_token: string | null;
  agenta_refresh_token: string | null;
  session_agenta_uid: string | null;
  user_id: string;
  email: string;
  name: string | null;
  avatar_url: string | null;
  password_hash: string | null;
  email_verified: number;
  user_agenta_uid: string | null;
  user_created_at: number;
}

interface OAuthStateRow {
  state_hash: string;
  provider: string;
  code_verifier: string;
  nonce: string;
  redirect_origin: string;
  browser_binding_hash: string;
  client_nonce_hash: string | null;
  cloud_poll_id: string | null;
  expires_at: number;
  created_at: number;
}

interface TicketRow {
  ticket_hash: string;
  purpose: string;
  session_id: string;
  raw_session_token: string | null;
  client_nonce_hash: string | null;
  expires_at: number;
}

export class AuthService {
  private readonly db: Database;
  private readonly limiter = new SlidingWindowLimiter();
  private readonly argon2Semaphore = new AsyncSemaphore(MAX_CONCURRENT_ARGON2);
  private dummyPasswordHashPromise: Promise<string>;
  private readonly inFlightDesktopPolls = new Set<string>();
  private readonly desktopPollErrors = new Map<string, { message: string; expiresAt: number }>();
  private readonly inFlightAgentaRefreshes = new Map<string, Promise<VerifiedSession>>();
  private isClosed = false;
  constructor(dbPath?: string) {
    const resolvedPath =
      dbPath ||
      process.env.CRBN_AUTH_DB_PATH?.trim() ||
      path.join(os.homedir(), ".80degrees", "auth.sqlite");

    const dir = path.dirname(resolvedPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new Database(resolvedPath, { create: true });
    try {
      if (resolvedPath !== ":memory:" && fs.existsSync(resolvedPath)) {
        fs.chmodSync(resolvedPath, 0o600);
      }
    } catch {}

    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.initSchema();

    // Precompute Argon2id dummy hash so unknown-email sign-in takes identical CPU/memory work
    this.dummyPasswordHashPromise = Bun.password.hash(
      "crbn-dummy-timing-equalizer-password-!@#987",
      {
        algorithm: "argon2id",
        memoryCost: 65536,
        timeCost: 2,
      }
    );
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS auth_users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT,
        avatar_url TEXT,
        password_hash TEXT,
        email_verified INTEGER NOT NULL DEFAULT 0,
        agenta_uid TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS auth_identities (
        provider TEXT NOT NULL,
        provider_user_id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        email TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (provider, provider_user_id)
      );

      CREATE INDEX IF NOT EXISTS idx_auth_identities_user ON auth_identities(user_id);

      CREATE TABLE IF NOT EXISTS auth_sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        csrf_token TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        agenta_access_token TEXT,
        agenta_refresh_token TEXT,
        agenta_uid TEXT,
        ip_address TEXT,
        user_agent TEXT,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);

      CREATE TABLE IF NOT EXISTS auth_oauth_states (
        state_hash TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        code_verifier TEXT NOT NULL,
        nonce TEXT NOT NULL,
        redirect_origin TEXT NOT NULL,
        browser_binding_hash TEXT NOT NULL,
        client_nonce_hash TEXT,
        cloud_poll_id TEXT,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS auth_one_time_tickets (
        ticket_hash TEXT PRIMARY KEY,
        purpose TEXT NOT NULL,
        session_id TEXT NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
        raw_session_token TEXT,
        client_nonce_hash TEXT,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    try {
      this.db.exec("ALTER TABLE auth_oauth_states ADD COLUMN client_nonce_hash TEXT;");
    } catch {}
    try {
      this.db.exec("ALTER TABLE auth_one_time_tickets ADD COLUMN client_nonce_hash TEXT;");
    } catch {}
    try {
      this.db.exec("ALTER TABLE auth_sessions ADD COLUMN agenta_refresh_token TEXT;");
    } catch {}
    try {
      this.db.exec("ALTER TABLE auth_oauth_states ADD COLUMN cloud_poll_id TEXT;");
    } catch {}
  }

  private pruneExpiredRecords(now = Date.now()): void {
    try {
      this.db.query("DELETE FROM auth_sessions WHERE expires_at <= ?").run(now);
      this.db.query("DELETE FROM auth_oauth_states WHERE expires_at <= ?").run(now);
      this.db.query("DELETE FROM auth_one_time_tickets WHERE expires_at <= ?").run(now);
    } catch {}
  }

  /**
   * Determine whether authentication runs in standalone local SQLite mode ("local")
   * or authoritative cloud Agenta SuperTokens mode ("agenta").
   * - `CRBN_AUTH_MODE=agenta`: authoritative cloud Agenta mode (all signups/logins/OAuth go to AGENTA_API_URL).
   * - `CRBN_AUTH_MODE=local`: local SQLite mode with optional best-effort Agenta sync.
   * - `CRBN_AUTH_MODE=auto` (default): automatically switches to "agenta" whenever `AGENTA_API_URL`
   *   points to a remote cloud domain (not localhost / 127.0.0.1 / host.docker.internal).
   */
  private resolveEffectiveAuthMode(): "local" | "agenta" {
    const rawMode = (process.env.CRBN_AUTH_MODE || "auto").trim().toLowerCase();
    if (rawMode === "agenta") return "agenta";
    if (rawMode === "local") return "local";
    const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").trim();
    try {
      const host = new URL(apiUrl).hostname.toLowerCase();
      if (
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "[::1]" ||
        host === "host.docker.internal"
      ) {
        return "local";
      }
      return "agenta";
    } catch {
      return "local";
    }
  }

  private getGoogleConfig(backendOrigin: string) {
    const clientId = (
      process.env.GOOGLE_OAUTH_CLIENT_ID ||
      process.env.GOOGLE_CLIENT_ID ||
      ""
    ).trim();
    const clientSecret = (
      process.env.GOOGLE_OAUTH_CLIENT_SECRET ||
      process.env.GOOGLE_CLIENT_SECRET ||
      ""
    ).trim();
    const callbackUrl =
      process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim() ||
      `${backendOrigin}/api/auth/oauth/google/callback`;
    const isAgentaAuthoritative = this.resolveEffectiveAuthMode() === "agenta";
    return {
      clientId,
      clientSecret,
      delegatedToAgenta: !clientId && isAgentaAuthoritative,
      configured: Boolean(clientId) || isAgentaAuthoritative,
      callbackUrl,
      authorizeUrl:
        process.env.GOOGLE_OAUTH_AUTHORIZE_URL?.trim() ||
        "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl:
        process.env.GOOGLE_OAUTH_TOKEN_URL?.trim() ||
        "https://oauth2.googleapis.com/token",
      userInfoUrl:
        process.env.GOOGLE_OAUTH_USERINFO_URL?.trim() ||
        "https://openidconnect.googleapis.com/v1/userinfo",
    };
  }

  private getGithubConfig(backendOrigin: string) {
    const clientId = (
      process.env.GITHUB_OAUTH_CLIENT_ID ||
      process.env.GITHUB_CLIENT_ID ||
      ""
    ).trim();
    const clientSecret = (
      process.env.GITHUB_OAUTH_CLIENT_SECRET ||
      process.env.GITHUB_CLIENT_SECRET ||
      ""
    ).trim();
    const callbackUrl =
      process.env.GITHUB_OAUTH_REDIRECT_URI?.trim() ||
      `${backendOrigin}/api/auth/oauth/github/callback`;
    const isAgentaAuthoritative = this.resolveEffectiveAuthMode() === "agenta";
    return {
      clientId,
      clientSecret,
      delegatedToAgenta: !(clientId && clientSecret) && isAgentaAuthoritative,
      configured: Boolean(clientId && clientSecret) || isAgentaAuthoritative,
      callbackUrl,
      authorizeUrl:
        process.env.GITHUB_OAUTH_AUTHORIZE_URL?.trim() ||
        "https://github.com/login/oauth/authorize",
      tokenUrl:
        process.env.GITHUB_OAUTH_TOKEN_URL?.trim() ||
        "https://github.com/login/oauth/access_token",
      apiBaseUrl: (
        process.env.GITHUB_OAUTH_API_URL?.trim() || "https://api.github.com"
      ).replace(/\/$/, ""),
    };
  }

  getPublicAuthConfig(backendOrigin: string): AuthProviderStatus {
    const google = this.getGoogleConfig(backendOrigin);
    const github = this.getGithubConfig(backendOrigin);
    const agentaApiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
    return {
      google: {
        enabled: true,
        configured: google.configured,
        callbackUrl: google.callbackUrl,
      },
      github: {
        enabled: true,
        configured: github.configured,
        callbackUrl: github.callbackUrl,
      },
      emailPassword: {
        enabled: true,
      },
      agentaBridge: {
        apiUrl: agentaApiUrl,
      },
    };
  }

  private getUserProviders(userId: string, hasPassword: boolean): string[] {
    const rows = this.db
      .query("SELECT provider FROM auth_identities WHERE user_id = ? ORDER BY created_at ASC")
      .all(userId) as Array<{ provider: string }>;
    const providers: string[] = [];
    if (hasPassword) providers.push("email");
    for (const r of rows) {
      if (!providers.includes(r.provider)) providers.push(r.provider);
    }
    return providers;
  }

  private formatUser(row: UserRow): AuthenticatedUser {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      avatarUrl: row.avatar_url,
      emailVerified: Boolean(row.email_verified),
      providers: this.getUserProviders(row.id, Boolean(row.password_hash)),
      agentaUid: row.agenta_uid,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  /**
   * Best-effort bridge to Agenta's SuperTokens EmailPassword recipe when Agenta is running.
   * Never blocks standalone sign-in when Agenta Docker is offline.
   */
  private async tryBridgeAgentaEmailPassword(
    mode: "signin" | "signup",
    email: string,
    password: string,
    timeoutMs = 1800
  ): Promise<{
    ok: boolean;
    reachable: boolean;
    status?: string;
    errorMessage?: string;
    uid?: string;
    accessToken?: string;
    refreshToken?: string;
  }> {
    const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
    const endpoint = mode === "signup" ? `${apiUrl}/auth/signup` : `${apiUrl}/auth/signin`;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          rid: "emailpassword",
          "st-auth-mode": "header",
        },
        body: JSON.stringify({
          formFields: [
            { id: "email", value: email },
            { id: "password", value: password },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return { ok: false, reachable: true, status: `HTTP_${res.status}` };
      const data = (await res.json()) as {
        status?: string;
        user?: { id?: string };
        formFields?: Array<{ id?: string; error?: string }>;
      };
      if (data?.status !== "OK") {
        const fieldErr = data?.formFields?.find((f) => f.error)?.error;
        return {
          ok: false,
          reachable: true,
          status: data?.status || "ERROR",
          errorMessage: fieldErr,
        };
      }
      const stAccessToken = res.headers.get("st-access-token") || undefined;
      const stRefreshToken = res.headers.get("st-refresh-token") || undefined;
      return {
        ok: true,
        reachable: true,
        status: "OK",
        uid: data.user?.id,
        accessToken: stAccessToken,
        refreshToken: stRefreshToken,
      };
    } catch {
      return { ok: false, reachable: false };
    }
  }

  private syncAgentaClientProfile(params: {
    userId: string;
    email: string;
    name?: string | null;
    provider?: string | null;
    accessToken?: string | null;
  }): void {
    const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
    const cleanToken = params.accessToken?.trim();
    const primaryProvider =
      params.provider ||
      (this.getUserProviders(params.userId, false)[0] ?? "email");

    if (cleanToken) {
      void fetch(`${apiUrl}/profile/client-sync`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...(params.name ? { name: params.name } : {}),
          provider: primaryProvider,
          device_id: telemetry.getDeviceId(),
          app_version: telemetry.getAppVersion(),
          os: process.platform,
          arch: process.arch,
        }),
        signal: AbortSignal.timeout(4000),
      })
        .then(async (res) => {
          if (!res.ok || this.isClosed) return;
          const data = (await res.json().catch(() => null)) as { uid?: string } | null;
          const syncedUid = typeof data?.uid === "string" && data.uid !== "0" ? data.uid.trim() : "";
          if (syncedUid && !this.isClosed) {
            try {
              this.db
                .query(
                  "UPDATE auth_users SET agenta_uid = COALESCE(agenta_uid, ?), updated_at = ? WHERE id = ?"
                )
                .run(syncedUid, Date.now(), params.userId);
            } catch {}
          }
        })
        .catch(() => {});
      return;
    }

    // In local dev mode with Docker running, link local OAuth accounts into local Agenta Postgres
    const localAdminKey = process.env.AGENTA_AUTH_KEY?.trim();
    if (this.resolveEffectiveAuthMode() === "local" && localAdminKey) {
      void fetch(`${apiUrl}/admin/simple/accounts/resolve/`, {
        method: "POST",
        headers: {
          Authorization: `Access ${localAdminKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: params.email,
          ...(params.name ? { name: params.name } : {}),
          fallback_local_owner: false,
        }),
        signal: AbortSignal.timeout(2500),
      })
        .then(async (res) => {
          if (!res.ok || this.isClosed) return;
          const data = (await res.json().catch(() => null)) as { user_id?: string } | null;
          if (typeof data?.user_id === "string" && data.user_id && !this.isClosed) {
            try {
              this.db
                .query(
                  "UPDATE auth_users SET agenta_uid = COALESCE(agenta_uid, ?), updated_at = ? WHERE id = ?"
                )
                .run(data.user_id, Date.now(), params.userId);
            } catch {}
          }
        })
        .catch(() => {});
    }
  }

  private createSessionForUser(
    user: UserRow,
    meta: {
      ip?: string;
      userAgent?: string;
      agentaAccessToken?: string | null;
      agentaRefreshToken?: string | null;
      agentaUid?: string | null;
      authProvider?: string | null;
      priorSessionToken?: string | null;
    }
  ): {
    rawToken: string;
    csrfToken: string;
    session: VerifiedSession;
  } {
    this.pruneExpiredRecords();

    // Session fixation defense: immediately destroy any prior session presented on login
    if (meta.priorSessionToken) {
      this.revokeSessionToken(meta.priorSessionToken);
    }

    const now = Date.now();
    const sessionId = crypto.randomUUID();
    const rawToken = randomToken(32); // 256 bits of entropy
    const tokenHash = sha256Hex(rawToken);
    const csrfToken = randomToken(24);
    const expiresAt = now + SESSION_TTL_MS;
    const effectiveAgentaUid = meta.agentaUid || user.agenta_uid || null;

    this.db
      .query(
        `INSERT INTO auth_sessions (
          id, token_hash, csrf_token, user_id, agenta_access_token, agenta_refresh_token, agenta_uid,
          ip_address, user_agent, expires_at, created_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sessionId,
        tokenHash,
        csrfToken,
        user.id,
        meta.agentaAccessToken || null,
        meta.agentaRefreshToken || null,
        effectiveAgentaUid,
        (meta.ip || "").slice(0, 64) || null,
        (meta.userAgent || "").slice(0, 256) || null,
        expiresAt,
        now,
        now
      );

    const formattedUser = this.formatUser(user);
    try {
      telemetry.identifyUser(formattedUser.email, {
        user_id: formattedUser.id,
        name: formattedUser.name,
        providers: formattedUser.providers,
        agenta_uid: effectiveAgentaUid,
      });
      telemetry.track("user_authenticated", {
        email: formattedUser.email,
        providers: formattedUser.providers,
      });
      telemetry.flush().catch(() => {});
    } catch {}
    this.syncAgentaClientProfile({
      userId: formattedUser.id,
      email: formattedUser.email,
      name: formattedUser.name,
      provider: meta.authProvider || formattedUser.providers[0] || "email",
      accessToken: meta.agentaAccessToken,
    });

    return {
      rawToken,
      csrfToken,
      session: {
        sessionId,
        csrfToken,
        expiresAt,
        agentaAccessToken: meta.agentaAccessToken || null,
        agentaRefreshToken: meta.agentaRefreshToken || null,
        agentaUid: effectiveAgentaUid,
        user: formattedUser,
      },
    };
  }

  async signUpWithPassword(params: {
    email: unknown;
    password: unknown;
    name?: unknown;
    ip?: string;
    userAgent?: string;
    priorSessionToken?: string | null;
  }): Promise<{ rawToken: string; csrfToken: string; session: VerifiedSession }> {
    if (process.env.CRBN_SINGLE_USER_LOCK === "1") {
      const countRow = this.db.query("SELECT COUNT(*) AS cnt FROM auth_users").get() as { cnt: number };
      if (countRow.cnt > 0) {
        throw new AuthHttpError(403, "Public registration is disabled on this instance.", "signup_disabled");
      }
    }

    const email = normalizeAndValidateEmail(params.email);
    const password = normalizeAndValidatePassword(params.password, true);
    const displayName =
      sanitizeDisplayName(params.name) || email.split("@")[0].slice(0, 60);

    const ipKey = `signup:ip:${params.ip || "local"}`;
    this.limiter.reserve(ipKey, MAX_SIGNUPS_PER_IP);

    const existing = this.db
      .query("SELECT * FROM auth_users WHERE email = ? LIMIT 1")
      .get(email) as UserRow | null;
    if (existing) {
      await this.argon2Semaphore.run(() =>
        Bun.password.hash(password, {
          algorithm: "argon2id",
          memoryCost: 65536,
          timeCost: 2,
        })
      );
      throw new AuthHttpError(
        409,
        "An account with this email already exists. Please sign in instead.",
        "email_exists"
      );
    }

    const passwordHash = await this.argon2Semaphore.run(() =>
      Bun.password.hash(password, {
        algorithm: "argon2id",
        memoryCost: 65536,
        timeCost: 2,
      })
    );
    const isAgentaAuthoritative = this.resolveEffectiveAuthMode() === "agenta";
    let agentaBridge = await this.tryBridgeAgentaEmailPassword(
      "signup",
      email,
      password,
      isAgentaAuthoritative ? 10_000 : 1800
    );
    if (isAgentaAuthoritative && !agentaBridge.ok) {
      if (!agentaBridge.reachable) {
        throw new AuthHttpError(
          503,
          "Could not reach 80degrees cloud authentication server. Check your internet connection.",
          "auth_upstream_unavailable"
        );
      }
      if (
        agentaBridge.errorMessage?.toLowerCase().includes("already exists") ||
        agentaBridge.status === "EMAIL_ALREADY_EXISTS_ERROR"
      ) {
        throw new AuthHttpError(
          409,
          "An account with this email already exists. Please sign in instead.",
          "email_exists"
        );
      }
      throw new AuthHttpError(
        400,
        agentaBridge.errorMessage || "Could not create account on authentication server.",
        "signup_rejected"
      );
    }
    if (!agentaBridge.ok) {
      agentaBridge = await this.tryBridgeAgentaEmailPassword("signin", email, password);
    }
    const now = Date.now();
    const userId = crypto.randomUUID();
    try {
      this.db
        .query(
          `INSERT INTO auth_users (
            id, email, name, avatar_url, password_hash, email_verified, agenta_uid, created_at, updated_at
          ) VALUES (?, ?, ?, NULL, ?, 1, ?, ?, ?)`
        )
        .run(
          userId,
          email,
          displayName,
          passwordHash,
          agentaBridge.uid || null,
          now,
          now
        );
    } catch {
      throw new AuthHttpError(
        409,
        "An account with this email already exists. Please sign in instead.",
        "email_exists"
      );
    }

    const created = this.db
      .query("SELECT * FROM auth_users WHERE id = ? LIMIT 1")
      .get(userId) as UserRow;

    return this.createSessionForUser(created, {
      ip: params.ip,
      userAgent: params.userAgent,
      agentaAccessToken: agentaBridge.accessToken,
      agentaRefreshToken: agentaBridge.refreshToken,
      agentaUid: agentaBridge.uid,
      authProvider: "email",
      priorSessionToken: params.priorSessionToken,
    });
  }

  async signInWithPassword(params: {
    email: unknown;
    password: unknown;
    ip?: string;
    userAgent?: string;
    priorSessionToken?: string | null;
  }): Promise<{ rawToken: string; csrfToken: string; session: VerifiedSession }> {
    const ip = params.ip || "local";
    const email = normalizeAndValidateEmail(params.email);
    const password = normalizeAndValidatePassword(params.password, false);

    const ipLimitKey = `signin:ip:${ip}`;
    const emailGlobalKey = `signin:email:${email}`;
    const acctLimitKey = `signin:acct:${ip}:${email}`;
    const ipStamp = this.limiter.reserve(ipLimitKey, MAX_FAILS_PER_IP);
    let emailStamp: number | null = null;
    let acctStamp: number | null = null;
    try {
      emailStamp = this.limiter.reserve(emailGlobalKey, MAX_FAILS_GLOBAL_EMAIL);
      acctStamp = this.limiter.reserve(acctLimitKey, MAX_FAILS_PER_ACCOUNT);
    } catch (err) {
      this.limiter.refund(ipLimitKey, ipStamp);
      if (emailStamp !== null) this.limiter.refund(emailGlobalKey, emailStamp);
      throw err;
    }

    const refundReservations = () => {
      this.limiter.refund(ipLimitKey, ipStamp);
      if (emailStamp !== null) this.limiter.refund(emailGlobalKey, emailStamp);
      if (acctStamp !== null) this.limiter.refund(acctLimitKey, acctStamp);
      this.limiter.clear(acctLimitKey);
    };

    const isAgentaAuthoritative = this.resolveEffectiveAuthMode() === "agenta";
    let user = this.db
      .query("SELECT * FROM auth_users WHERE email = ? LIMIT 1")
      .get(email) as UserRow | null;

    if (isAgentaAuthoritative) {
      const agentaSignIn = await this.tryBridgeAgentaEmailPassword("signin", email, password, 10_000);
      if (!agentaSignIn.reachable) {
        this.limiter.refund(ipLimitKey, ipStamp);
        if (emailStamp !== null) this.limiter.refund(emailGlobalKey, emailStamp);
        if (acctStamp !== null) this.limiter.refund(acctLimitKey, acctStamp);
        throw new AuthHttpError(
          503,
          "Could not reach 80degrees cloud authentication server. Check your internet connection.",
          "auth_upstream_unavailable"
        );
      }
      if (!agentaSignIn.ok) {
        throw new AuthHttpError(401, "Invalid email or password.", "invalid_credentials");
      }
      const syncedHash = await this.argon2Semaphore.run(() =>
        Bun.password.hash(password, {
          algorithm: "argon2id",
          memoryCost: 65536,
          timeCost: 2,
        })
      );
      const now = Date.now();
      if (user) {
        this.db
          .query(
            "UPDATE auth_users SET password_hash = ?, agenta_uid = COALESCE(?, agenta_uid), updated_at = ? WHERE id = ?"
          )
          .run(syncedHash, agentaSignIn.uid || null, now, user.id);
        user = this.db.query("SELECT * FROM auth_users WHERE id = ? LIMIT 1").get(user.id) as UserRow;
      } else {
        const newId = crypto.randomUUID();
        this.db
          .query(
            `INSERT INTO auth_users (
              id, email, name, avatar_url, password_hash, email_verified, agenta_uid, created_at, updated_at
            ) VALUES (?, ?, ?, NULL, ?, 1, ?, ?, ?)`
          )
          .run(newId, email, email.split("@")[0].slice(0, 60), syncedHash, agentaSignIn.uid || null, now, now);
        user = this.db.query("SELECT * FROM auth_users WHERE id = ? LIMIT 1").get(newId) as UserRow;
      }
      refundReservations();
      return this.createSessionForUser(user, {
        ip,
        userAgent: params.userAgent,
        agentaAccessToken: agentaSignIn.accessToken,
        agentaRefreshToken: agentaSignIn.refreshToken,
        agentaUid: agentaSignIn.uid,
        authProvider: "email",
        priorSessionToken: params.priorSessionToken,
      });
    }

    if (!user || !user.password_hash) {
      const dummyHash = await this.dummyPasswordHashPromise;
      await this.argon2Semaphore.run(() => Bun.password.verify(password, dummyHash));

      const agentaSignIn = await this.tryBridgeAgentaEmailPassword("signin", email, password);
      if (agentaSignIn.ok) {
        const importedHash = await this.argon2Semaphore.run(() =>
          Bun.password.hash(password, {
            algorithm: "argon2id",
            memoryCost: 65536,
            timeCost: 2,
          })
        );
        const now = Date.now();
        if (user) {
          this.db
            .query(
              "UPDATE auth_users SET password_hash = ?, agenta_uid = COALESCE(?, agenta_uid), updated_at = ? WHERE id = ?"
            )
            .run(importedHash, agentaSignIn.uid || null, now, user.id);
          user = this.db
            .query("SELECT * FROM auth_users WHERE id = ? LIMIT 1")
            .get(user.id) as UserRow;
        } else {
          const newId = crypto.randomUUID();
          this.db
            .query(
              `INSERT INTO auth_users (
                id, email, name, avatar_url, password_hash, email_verified, agenta_uid, created_at, updated_at
              ) VALUES (?, ?, ?, NULL, ?, 1, ?, ?, ?)`
            )
            .run(
              newId,
              email,
              email.split("@")[0].slice(0, 60),
              importedHash,
              agentaSignIn.uid || null,
              now,
              now
            );
          user = this.db
            .query("SELECT * FROM auth_users WHERE id = ? LIMIT 1")
            .get(newId) as UserRow;
        }
        refundReservations();
        return this.createSessionForUser(user, {
          ip,
          userAgent: params.userAgent,
          agentaAccessToken: agentaSignIn.accessToken,
          agentaRefreshToken: agentaSignIn.refreshToken,
          agentaUid: agentaSignIn.uid,
          authProvider: "email",
          priorSessionToken: params.priorSessionToken,
        });
      }

      throw new AuthHttpError(401, "Invalid email or password.", "invalid_credentials");
    }

    const valid = await this.argon2Semaphore.run(() =>
      Bun.password.verify(password, user!.password_hash!)
    );
    if (!valid) {
      throw new AuthHttpError(401, "Invalid email or password.", "invalid_credentials");
    }

    refundReservations();
    // Best-effort refresh Agenta SuperTokens token if Agenta is live
    const agentaBridge = await this.tryBridgeAgentaEmailPassword("signin", email, password);
    if (agentaBridge.uid && agentaBridge.uid !== user.agenta_uid) {
      this.db
        .query("UPDATE auth_users SET agenta_uid = ?, updated_at = ? WHERE id = ?")
        .run(agentaBridge.uid, Date.now(), user.id);
      user.agenta_uid = agentaBridge.uid;
    }

    return this.createSessionForUser(user, {
      ip,
      userAgent: params.userAgent,
      agentaAccessToken: agentaBridge.accessToken,
      agentaRefreshToken: agentaBridge.refreshToken,
      agentaUid: agentaBridge.uid,
      authProvider: "email",
      priorSessionToken: params.priorSessionToken,
    });
  }

  /**
   * Begin OAuth 2.0 Authorization Code + PKCE (S256) + Browser-Bound State flow for Google or GitHub.
   */
  async startOAuthFlow(params: {
    provider: "google" | "github";
    backendOrigin: string;
    redirectOrigin: string;
    clientNonce?: string | null;
  }): Promise<{ authorizeUrl: string; browserBindingCookieValue: string }> {
    this.pruneExpiredRecords();

    const state = randomToken(32);
    let codeVerifier = randomToken(32);
    const codeChallenge = crypto.createHash("sha256").update(codeVerifier, "utf8").digest("base64url");
    let nonce = randomToken(24);
    const browserBinding = randomToken(32);
    const clientNonceHash =
      params.clientNonce && typeof params.clientNonce === "string" && params.clientNonce.length >= 16
        ? sha256Hex(params.clientNonce)
        : null;
    const now = Date.now();

    const cfg =
      params.provider === "google"
        ? this.getGoogleConfig(params.backendOrigin)
        : this.getGithubConfig(params.backendOrigin);

    let authorizeUrl: URL;
    let cloudPollId: string | null = null;
    if (cfg.delegatedToAgenta) {
      // Cloud Distribution Mode: prefer cloud-brokered OAuth relay (`/auth/desktop/start`)
      // so Google & GitHub redirect to one fixed HTTPS callback on the cloud server
      // regardless of what dynamic loopback port the desktop app bound locally.
      const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
      const relaySecret = randomToken(32);
      const relayRes = await fetch(`${apiUrl}/auth/desktop/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: params.provider,
          client_nonce_hash: sha256Hex(relaySecret),
          local_callback_url: cfg.callbackUrl,
          local_state: state,
        }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null);

      if (relayRes && relayRes.ok) {
        const relayData = (await relayRes.json().catch(() => null)) as {
          status?: string;
          authorize_url?: string;
          poll_id?: string;
        } | null;
        if (relayData?.status === "OK" && relayData.authorize_url) {
          authorizeUrl = new URL(relayData.authorize_url);
          codeVerifier = relaySecret;
          nonce = "agenta_cloud_relay";
          cloudPollId = typeof relayData.poll_id === "string" ? relayData.poll_id : null;
        } else {
          throw new AuthHttpError(
            503,
            `${params.provider} OAuth is not enabled on the 80degrees authentication server.`,
            "oauth_not_configured"
          );
        }
      } else if (relayRes && relayRes.status === 503) {
        throw new AuthHttpError(
          503,
          `${params.provider} OAuth is not enabled on the 80degrees authentication server.`,
          "oauth_not_configured"
        );
      } else {
        // Backward-compatible fallback for older Agenta servers without `/auth/desktop/start`
        const stUrl = new URL(`${apiUrl}/auth/authorisationurl`);
        stUrl.searchParams.set("thirdPartyId", params.provider);
        stUrl.searchParams.set("redirectURIOnProviderDashboard", cfg.callbackUrl);
        const stRes = await fetch(stUrl.toString(), {
          headers: { rid: "thirdparty" },
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null);
        if (!stRes || !stRes.ok) {
          throw new AuthHttpError(
            503,
            `Could not start ${params.provider} OAuth via 80degrees authentication server.`,
            "auth_upstream_unavailable"
          );
        }
        const stData = (await stRes.json()) as {
          status?: string;
          urlWithQueryParams?: string;
          pkceCodeVerifier?: string;
        };
        if (stData?.status !== "OK" || !stData.urlWithQueryParams) {
          throw new AuthHttpError(
            503,
            `${params.provider} OAuth is not enabled on the 80degrees authentication server.`,
            "oauth_not_configured"
          );
        }
        authorizeUrl = new URL(stData.urlWithQueryParams);
        authorizeUrl.searchParams.set("state", state);
        codeVerifier = stData.pkceCodeVerifier || "";
        nonce = "agenta_delegated";
      }
    } else if (params.provider === "google") {
      const gCfg = this.getGoogleConfig(params.backendOrigin);
      if (!gCfg.configured) {
        throw new AuthHttpError(
          503,
          `Google OAuth is not configured on the server. Set GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET in .env (Callback URL: ${gCfg.callbackUrl}).`,
          "oauth_not_configured"
        );
      }
      authorizeUrl = new URL(gCfg.authorizeUrl);
      authorizeUrl.searchParams.set("client_id", gCfg.clientId);
      authorizeUrl.searchParams.set("redirect_uri", gCfg.callbackUrl);
      authorizeUrl.searchParams.set("response_type", "code");
      authorizeUrl.searchParams.set("scope", "openid email profile");
      authorizeUrl.searchParams.set("state", state);
      authorizeUrl.searchParams.set("nonce", nonce);
      authorizeUrl.searchParams.set("code_challenge", codeChallenge);
      authorizeUrl.searchParams.set("code_challenge_method", "S256");
      authorizeUrl.searchParams.set("prompt", "select_account");
    } else {
      const ghCfg = this.getGithubConfig(params.backendOrigin);
      if (!ghCfg.configured) {
        throw new AuthHttpError(
          503,
          `GitHub OAuth is not configured on the server. Set GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET in .env (Callback URL: ${ghCfg.callbackUrl}).`,
          "oauth_not_configured"
        );
      }
      authorizeUrl = new URL(ghCfg.authorizeUrl);
      authorizeUrl.searchParams.set("client_id", ghCfg.clientId);
      authorizeUrl.searchParams.set("redirect_uri", ghCfg.callbackUrl);
      authorizeUrl.searchParams.set("scope", "read:user user:email");
      authorizeUrl.searchParams.set("state", state);
      authorizeUrl.searchParams.set("code_challenge", codeChallenge);
      authorizeUrl.searchParams.set("code_challenge_method", "S256");
    }

    this.db
      .query(
        `INSERT INTO auth_oauth_states (
          state_hash, provider, code_verifier, nonce, redirect_origin, browser_binding_hash, client_nonce_hash, cloud_poll_id, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sha256Hex(state),
        params.provider,
        codeVerifier,
        nonce,
        params.redirectOrigin,
        sha256Hex(browserBinding),
        clientNonceHash,
        cloudPollId,
        now + OAUTH_STATE_TTL_MS,
        now
      );
    return {
      authorizeUrl: authorizeUrl.toString(),
      browserBindingCookieValue: browserBinding,
    };
  }

  /**
   * RFC 8252 Loopback OAuth start for the Electron Desktop App:
   * Opens the user's system browser (`shell.openExternal`) and returns a secret 256-bit `pollToken`
   * bound to `clientNonce` so the desktop window receives the session without needing a public domain.
   */
  async startDesktopOAuthFlow(params: {
    provider: "google" | "github";
    backendOrigin: string;
    clientNonce: string;
  }): Promise<{ authorizeUrl: string; pollToken: string }> {
    if (typeof params.clientNonce !== "string" || params.clientNonce.length < 16) {
      throw new AuthHttpError(400, "Missing desktop OAuth client nonce.", "missing_client_nonce");
    }
    const pollToken = randomToken(32);
    const pollTokenHash = sha256Hex(pollToken);
    const started = await this.startOAuthFlow({
      provider: params.provider,
      backendOrigin: params.backendOrigin,
      redirectOrigin: `desktop:${pollTokenHash}`,
      clientNonce: params.clientNonce,
    });
    return {
      authorizeUrl: started.authorizeUrl,
      pollToken,
    };
  }

  pollDesktopOAuthResult(rawPollToken: unknown, clientNonce: unknown):
    | { status: "pending" }
    | { status: "expired" }
    | { status: "OK"; rawToken: string; csrfToken: string; session: VerifiedSession } {
    if (typeof rawPollToken !== "string" || rawPollToken.length < 16) {
      throw new AuthHttpError(400, "Invalid desktop OAuth poll token.", "invalid_poll_token");
    }
    const pollHash = sha256Hex(rawPollToken);
    const completedRow = this.db
      .query(
        `DELETE FROM auth_one_time_tickets
         WHERE ticket_hash = ? AND purpose = 'desktop_oauth'
         RETURNING *`
      )
      .get(pollHash) as TicketRow | null;

    if (completedRow) {
      if (completedRow.expires_at <= Date.now() || !completedRow.raw_session_token) {
        return { status: "expired" };
      }
      if (
        !completedRow.client_nonce_hash ||
        typeof clientNonce !== "string" ||
        !timingSafeHexEqual(sha256Hex(clientNonce), completedRow.client_nonce_hash)
      ) {
        this.revokeSessionToken(completedRow.raw_session_token);
        throw new AuthHttpError(403, "Desktop OAuth client nonce mismatch.", "mismatched_client_nonce");
      }
      const session = this.verifySessionToken(completedRow.raw_session_token);
      if (!session) return { status: "expired" };
      return {
        status: "OK",
        rawToken: completedRow.raw_session_token,
        csrfToken: session.csrfToken,
        session,
      };
    }

    if (this.inFlightDesktopPolls.has(pollHash)) {
      return { status: "pending" };
    }

    const recordedError = this.desktopPollErrors.get(pollHash);
    if (recordedError) {
      this.desktopPollErrors.delete(pollHash);
      if (recordedError.expiresAt > Date.now()) {
        throw new AuthHttpError(400, recordedError.message, "desktop_oauth_failed");
      }
    }

    const pendingState = this.db
      .query(
        "SELECT expires_at FROM auth_oauth_states WHERE redirect_origin = ? LIMIT 1"
      )
      .get(`desktop:${pollHash}`) as { expires_at: number } | null;

    if (!pendingState || pendingState.expires_at <= Date.now()) {
      return { status: "expired" };
    }
    return { status: "pending" };
  }

  async pollDesktopOAuthResultAsync(
    rawPollToken: unknown,
    clientNonce: unknown
  ): Promise<
    | { status: "pending" }
    | { status: "expired" }
    | { status: "OK"; rawToken: string; csrfToken: string; session: VerifiedSession }
  > {
    const localResult = this.pollDesktopOAuthResult(rawPollToken, clientNonce);
    if (localResult.status !== "pending") {
      return localResult;
    }

    if (typeof rawPollToken !== "string" || typeof clientNonce !== "string" || clientNonce.length < 16) {
      return localResult;
    }

    const pollHash = sha256Hex(rawPollToken);
    if (this.inFlightDesktopPolls.has(pollHash)) {
      return { status: "pending" };
    }

    const pendingState = this.db
      .query("SELECT * FROM auth_oauth_states WHERE redirect_origin = ? LIMIT 1")
      .get(`desktop:${pollHash}`) as OAuthStateRow | null;

    if (
      !pendingState ||
      pendingState.nonce !== "agenta_cloud_relay" ||
      !pendingState.cloud_poll_id ||
      pendingState.expires_at <= Date.now()
    ) {
      return localResult;
    }

    if (
      !pendingState.client_nonce_hash ||
      !timingSafeHexEqual(sha256Hex(clientNonce), pendingState.client_nonce_hash)
    ) {
      throw new AuthHttpError(403, "Desktop OAuth client nonce mismatch.", "mismatched_client_nonce");
    }

    const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
    this.inFlightDesktopPolls.add(pollHash);
    try {
      const exRes = await fetch(`${apiUrl}/auth/desktop/exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          poll_id: pendingState.cloud_poll_id,
          client_nonce: pendingState.code_verifier,
        }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => null);

      if (!exRes) return { status: "pending" };
      if (exRes.status === 400) {
        this.db.query("DELETE FROM auth_oauth_states WHERE state_hash = ?").run(pendingState.state_hash);
        const errBody = (await exRes.json().catch(() => null)) as { detail?: string } | null;
        throw new AuthHttpError(
          400,
          errBody?.detail || "Desktop OAuth sign-in failed.",
          "desktop_oauth_failed"
        );
      }
      if (!exRes.ok) return { status: "pending" };

      const exData = (await exRes.json().catch(() => null)) as {
        status?: string;
        access_token?: string;
        refresh_token?: string;
        user?: { id?: string; uid?: string; email?: string; username?: string };
      } | null;

      if (exData?.status === "pending") return { status: "pending" };
      if (exData?.status === "expired") {
        this.db.query("DELETE FROM auth_oauth_states WHERE state_hash = ?").run(pendingState.state_hash);
        return { status: "expired" };
      }
      if (exData?.status !== "OK" || !exData.user?.email || !exData.user?.uid) {
        return { status: "pending" };
      }

      const consumed = this.db
        .query("DELETE FROM auth_oauth_states WHERE state_hash = ? RETURNING *")
        .get(pendingState.state_hash) as OAuthStateRow | null;
      if (!consumed) {
        return this.pollDesktopOAuthResult(rawPollToken, clientNonce);
      }

      const verifiedEmail = normalizeAndValidateEmail(exData.user.email);
      const provider = consumed.provider as "google" | "github";
      const userRow = this.upsertOAuthUser({
        provider,
        providerUserId: String(exData.user.uid),
        verifiedEmail,
        displayName:
          sanitizeDisplayName(exData.user.username) || verifiedEmail.split("@")[0].slice(0, 60),
        avatarUrl: null,
      });
      if (exData.user.uid !== userRow.agenta_uid) {
        this.db
          .query("UPDATE auth_users SET agenta_uid = ?, updated_at = ? WHERE id = ?")
          .run(exData.user.uid, Date.now(), userRow.id);
        userRow.agenta_uid = exData.user.uid;
      }

      const created = this.createSessionForUser(userRow, {
        agentaAccessToken: exData.access_token || null,
        agentaRefreshToken: exData.refresh_token || null,
        agentaUid: exData.user.uid,
        authProvider: provider,
      });
      return {
        status: "OK",
        rawToken: created.rawToken,
        csrfToken: created.csrfToken,
        session: created.session,
      };
    } finally {
      this.inFlightDesktopPolls.delete(pollHash);
    }
  }

  /**
   * Complete OAuth 2.0 callback with atomic state consumption, browser-binding verification,
   * PKCE code_verifier exchange, and strict verified-email enforcement.
   */
  async completeOAuthCallback(params: {
    provider: "google" | "github";
    code: string | null;
    cloudTicket?: string | null;
    state: string | null;
    providerError?: string | null;
    browserBindingCookie: string | undefined;
    backendOrigin: string;
    ip?: string;
    userAgent?: string;
    priorSessionToken?: string | null;
  }): Promise<{
    isDesktopFlow: boolean;
    redirectOrigin: string;
    rawSessionToken: string;
    oneTimeExchangeCode: string;
    session: VerifiedSession;
  }> {
    if (!params.state || typeof params.state !== "string" || params.state.length < 16) {
      if (params.providerError) {
        throw new AuthHttpError(
          400,
          `OAuth sign-in was cancelled or denied (${params.providerError}).`,
          "oauth_denied"
        );
      }
      throw new AuthHttpError(400, "Missing or invalid OAuth state parameter.", "invalid_oauth_state");
    }

    const stateHash = sha256Hex(params.state);
    // Atomic single-use deletion prevents replay and TOCTOU race attacks
    const stateRow = this.db
      .query(
        "DELETE FROM auth_oauth_states WHERE state_hash = ? AND provider = ? RETURNING *"
      )
      .get(stateHash, params.provider) as OAuthStateRow | null;

    if (!stateRow) {
      throw new AuthHttpError(
        400,
        "Invalid, expired, or already-used OAuth state.",
        "invalid_oauth_state"
      );
    }

    const isDesktopFlow = stateRow.redirect_origin.startsWith("desktop:");
    const desktopPollHash = isDesktopFlow
      ? stateRow.redirect_origin.slice("desktop:".length)
      : null;

    if (desktopPollHash) {
      this.inFlightDesktopPolls.add(desktopPollHash);
    }

    try {
    if (params.providerError) {
      throw new AuthHttpError(
        400,
        `OAuth sign-in was cancelled or denied (${params.providerError}).`,
        "oauth_denied"
      );
    }
    const isCloudRelay = stateRow.nonce === "agenta_cloud_relay";
    const oauthCode = typeof params.code === "string" ? params.code : "";
    if (isCloudRelay) {
      if (!params.cloudTicket || typeof params.cloudTicket !== "string") {
        throw new AuthHttpError(400, "Missing cloud OAuth exchange ticket.", "missing_oauth_code");
      }
    } else if (!oauthCode) {
      throw new AuthHttpError(400, "Missing OAuth authorization code.", "missing_oauth_code");
    }

    if (stateRow.expires_at <= Date.now()) {
      throw new AuthHttpError(400, "OAuth sign-in session expired. Please try again.", "expired_oauth_state");
    }

    if (!isDesktopFlow) {
      if (!params.browserBindingCookie) {
        throw new AuthHttpError(
          400,
          "OAuth browser session binding cookie missing (CSRF protection).",
          "missing_oauth_binding"
        );
      }

      const actualBindHash = sha256Hex(params.browserBindingCookie);
      if (!timingSafeHexEqual(actualBindHash, stateRow.browser_binding_hash)) {
        throw new AuthHttpError(
          400,
          "OAuth browser session binding mismatch (CSRF protection).",
          "mismatched_oauth_binding"
        );
      }
    }

    let providerUserId = "";
    let verifiedEmail = "";
    let displayName: string | null = null;
    let avatarUrl: string | null = null;
    let delegatedAgentaToken: string | undefined;
    let delegatedAgentaRefreshToken: string | undefined;
    let delegatedAgentaUid: string | undefined;

    if (stateRow.nonce === "agenta_cloud_relay") {
      const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
      const exRes = await fetch(`${apiUrl}/auth/desktop/exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ticket: params.cloudTicket,
          client_nonce: stateRow.code_verifier,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!exRes.ok) {
        throw new AuthHttpError(401, "Cloud OAuth ticket exchange failed.", "oauth_exchange_failed");
      }
      const exJson = (await exRes.json()) as {
        status?: string;
        access_token?: string;
        refresh_token?: string;
        user?: { id?: string; uid?: string; email?: string; username?: string };
      };
      if (exJson?.status !== "OK" || !exJson.user?.uid || !exJson.user?.email) {
        throw new AuthHttpError(
          401,
          "OAuth sign-in rejected by authentication server.",
          "oauth_exchange_failed"
        );
      }
      delegatedAgentaUid = String(exJson.user.uid);
      delegatedAgentaToken = exJson.access_token || undefined;
      delegatedAgentaRefreshToken = exJson.refresh_token || undefined;
      providerUserId = delegatedAgentaUid;
      verifiedEmail = normalizeAndValidateEmail(exJson.user.email);
      displayName =
        sanitizeDisplayName(exJson.user.username) || verifiedEmail.split("@")[0].slice(0, 60);
    } else if (stateRow.nonce === "agenta_delegated") {
      // Cloud Distribution Mode: exchange authorization code via remote Agenta SuperTokens `/auth/signinup`
      const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
      const cfg =
        params.provider === "google"
          ? this.getGoogleConfig(params.backendOrigin)
          : this.getGithubConfig(params.backendOrigin);
      const stRes = await fetch(`${apiUrl}/auth/signinup`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          rid: "thirdparty",
          "st-auth-mode": "header",
        },
        body: JSON.stringify({
          thirdPartyId: params.provider,
          redirectURIInfo: {
            redirectURIOnProviderDashboard: cfg.callbackUrl,
            redirectURIQueryParams: { code: params.code },
            ...(stateRow.code_verifier ? { pkceCodeVerifier: stateRow.code_verifier } : {}),
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!stRes.ok) {
        throw new AuthHttpError(401, "Cloud OAuth code exchange failed.", "oauth_exchange_failed");
      }
      const stJson = (await stRes.json()) as {
        status?: string;
        reason?: string;
        user?: { id?: string; emails?: string[] };
      };
      if (stJson?.status !== "OK" || !stJson.user?.id || !stJson.user?.emails?.[0]) {
        throw new AuthHttpError(
          401,
          stJson?.reason || "OAuth sign-in rejected by authentication server.",
          "oauth_exchange_failed"
        );
      }
      delegatedAgentaUid = stJson.user.id;
      delegatedAgentaToken = stRes.headers.get("st-access-token") || undefined;
      delegatedAgentaRefreshToken = stRes.headers.get("st-refresh-token") || undefined;
      providerUserId = stJson.user.id;
      verifiedEmail = normalizeAndValidateEmail(stJson.user.emails[0]);
      displayName = verifiedEmail.split("@")[0].slice(0, 60);
    } else if (params.provider === "google") {
      const cfg = this.getGoogleConfig(params.backendOrigin);
      const tokenRes = await fetch(cfg.tokenUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: new URLSearchParams({
          client_id: cfg.clientId,
          ...(cfg.clientSecret ? { client_secret: cfg.clientSecret } : {}),
          code: oauthCode,
          code_verifier: stateRow.code_verifier,
          grant_type: "authorization_code",
          redirect_uri: cfg.callbackUrl,
        }).toString(),
        signal: AbortSignal.timeout(15_000),
      });

      if (!tokenRes.ok) {
        throw new AuthHttpError(401, "Failed to exchange Google authorization code.", "oauth_exchange_failed");
      }
      const tokenJson = (await tokenRes.json()) as { access_token?: string };
      if (!tokenJson.access_token) {
        throw new AuthHttpError(401, "Google did not return an access token.", "oauth_exchange_failed");
      }

      const profileRes = await fetch(cfg.userInfoUrl, {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!profileRes.ok) {
        throw new AuthHttpError(401, "Failed to verify Google user profile.", "oauth_userinfo_failed");
      }
      const profile = (await profileRes.json()) as {
        sub?: string;
        email?: string;
        email_verified?: boolean;
        name?: string;
        picture?: string;
      };

      if (!profile.sub || !profile.email) {
        throw new AuthHttpError(401, "Google profile is missing required identity fields.", "oauth_invalid_profile");
      }
      if (profile.email_verified !== true) {
        throw new AuthHttpError(
          403,
          "Your Google email address is not verified.",
          "unverified_oauth_email"
        );
      }

      providerUserId = String(profile.sub);
      verifiedEmail = normalizeAndValidateEmail(profile.email);
      displayName = sanitizeDisplayName(profile.name);
      avatarUrl = typeof profile.picture === "string" && profile.picture.startsWith("https://") ? profile.picture : null;
    } else {
      const cfg = this.getGithubConfig(params.backendOrigin);
      const tokenRes = await fetch(cfg.tokenUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          code: oauthCode,
          code_verifier: stateRow.code_verifier,
          redirect_uri: cfg.callbackUrl,
        }).toString(),
        signal: AbortSignal.timeout(15_000),
      });

      if (!tokenRes.ok) {
        throw new AuthHttpError(401, "Failed to exchange GitHub authorization code.", "oauth_exchange_failed");
      }
      const tokenJson = (await tokenRes.json()) as {
        access_token?: string;
        error?: string;
        error_description?: string;
      };
      if (!tokenJson.access_token || tokenJson.error) {
        const reason = tokenJson.error_description || tokenJson.error || "invalid authorization code";
        throw new AuthHttpError(
          401,
          `GitHub token exchange failed: ${reason}`,
          "oauth_exchange_failed"
        );
      }

      const ghHeaders = {
        Authorization: `Bearer ${tokenJson.access_token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "80degrees-Auth/1.0",
      };
      const [userRes, emailsRes] = await Promise.all([
        fetch(`${cfg.apiBaseUrl}/user`, {
          headers: ghHeaders,
          signal: AbortSignal.timeout(15_000),
        }),
        fetch(`${cfg.apiBaseUrl}/user/emails`, {
          headers: ghHeaders,
          signal: AbortSignal.timeout(15_000),
        }),
      ]);

      if (!userRes.ok) {
        throw new AuthHttpError(401, "Failed to fetch GitHub user profile.", "oauth_userinfo_failed");
      }
      const ghUser = (await userRes.json()) as {
        id?: number | string;
        login?: string;
        name?: string | null;
        avatar_url?: string | null;
      };
      if (ghUser.id === undefined || ghUser.id === null) {
        throw new AuthHttpError(401, "GitHub profile is missing user id.", "oauth_invalid_profile");
      }

      let primaryVerifiedEmail: string | null = null;
      if (emailsRes.ok) {
        const emailsList = (await emailsRes.json()) as Array<{
          email?: string;
          primary?: boolean;
          verified?: boolean;
        }>;
        if (Array.isArray(emailsList)) {
          const primary = emailsList.find((e) => e.verified === true && e.primary === true && e.email);
          const fallbackVerified = emailsList.find((e) => e.verified === true && e.email);
          const chosen = primary || fallbackVerified;
          if (chosen?.email) {
            primaryVerifiedEmail = normalizeAndValidateEmail(chosen.email);
          }
        }
      }

      if (!primaryVerifiedEmail) {
        throw new AuthHttpError(
          403,
          "Your GitHub account must have a verified email address to sign in.",
          "unverified_oauth_email"
        );
      }

      providerUserId = String(ghUser.id);
      verifiedEmail = primaryVerifiedEmail;
      displayName = sanitizeDisplayName(ghUser.name || ghUser.login);
      avatarUrl =
        typeof ghUser.avatar_url === "string" && ghUser.avatar_url.startsWith("https://")
          ? ghUser.avatar_url
          : null;
    }

    const userRow = this.upsertOAuthUser({
      provider: params.provider,
      providerUserId,
      verifiedEmail,
      displayName,
      avatarUrl,
    });

    if (delegatedAgentaUid && delegatedAgentaUid !== userRow.agenta_uid) {
      this.db
        .query("UPDATE auth_users SET agenta_uid = ?, updated_at = ? WHERE id = ?")
        .run(delegatedAgentaUid, Date.now(), userRow.id);
      userRow.agenta_uid = delegatedAgentaUid;
    }

    const createdSession = this.createSessionForUser(userRow, {
      ip: params.ip,
      userAgent: params.userAgent,
      agentaAccessToken: delegatedAgentaToken || null,
      agentaRefreshToken: delegatedAgentaRefreshToken || null,
      agentaUid: delegatedAgentaUid || null,
      authProvider: params.provider,
      priorSessionToken: params.priorSessionToken,
    });

    if (isDesktopFlow) {
      const pollTokenHash = stateRow.redirect_origin.slice("desktop:".length);
      const now = Date.now();
      this.db
        .query(
          `INSERT OR REPLACE INTO auth_one_time_tickets (
            ticket_hash, purpose, session_id, raw_session_token, client_nonce_hash, expires_at, created_at
          ) VALUES (?, 'desktop_oauth', ?, ?, ?, ?, ?)`
        )
        .run(
          pollTokenHash,
          createdSession.session.sessionId,
          createdSession.rawToken,
          stateRow.client_nonce_hash,
          now + OAUTH_EXCHANGE_TTL_MS,
          now
        );
      return {
        isDesktopFlow: true,
        redirectOrigin: stateRow.redirect_origin,
        rawSessionToken: createdSession.rawToken,
        oneTimeExchangeCode: "",
        session: createdSession.session,
      };
    }

    const oneTimeExchangeCode = this.issueOneTimeTicket({
      purpose: "oauth_exchange",
      sessionId: createdSession.session.sessionId,
      rawSessionToken: createdSession.rawToken,
      clientNonceHash: stateRow.client_nonce_hash,
      ttlMs: OAUTH_EXCHANGE_TTL_MS,
    });
    return {
      isDesktopFlow: false,
      redirectOrigin: stateRow.redirect_origin,
      rawSessionToken: createdSession.rawToken,
      oneTimeExchangeCode,
      session: createdSession.session,
    };
    } catch (err) {
      if (desktopPollHash) {
        this.desktopPollErrors.set(desktopPollHash, {
          message: err instanceof Error ? err.message : "Desktop sign-in failed.",
          expiresAt: Date.now() + 60_000,
        });
      }
      throw err;
    } finally {
      if (desktopPollHash) {
        this.inFlightDesktopPolls.delete(desktopPollHash);
      }
    }
  }

  private upsertOAuthUser(params: {
    provider: "google" | "github";
    providerUserId: string;
    verifiedEmail: string;
    displayName: string | null;
    avatarUrl: string | null;
  }): UserRow {
    const now = Date.now();
    const tx = this.db.transaction(() => {
      const existingIdentity = this.db
        .query(
          "SELECT user_id FROM auth_identities WHERE provider = ? AND provider_user_id = ? LIMIT 1"
        )
        .get(params.provider, params.providerUserId) as { user_id: string } | null;

      let user: UserRow | null = null;
      if (existingIdentity) {
        user = this.db
          .query("SELECT * FROM auth_users WHERE id = ? LIMIT 1")
          .get(existingIdentity.user_id) as UserRow | null;
      }

      if (!user) {
        // Safe to link by email ONLY because completeOAuthCallback strictly enforced `email_verified === true`
        user = this.db
          .query("SELECT * FROM auth_users WHERE email = ? LIMIT 1")
          .get(params.verifiedEmail) as UserRow | null;
      }

      if (!user) {
        const userId = crypto.randomUUID();
        this.db
          .query(
            `INSERT INTO auth_users (
              id, email, name, avatar_url, password_hash, email_verified, agenta_uid, created_at, updated_at
            ) VALUES (?, ?, ?, ?, NULL, 1, NULL, ?, ?)`
          )
          .run(
            userId,
            params.verifiedEmail,
            params.displayName || params.verifiedEmail.split("@")[0].slice(0, 60),
            params.avatarUrl,
            now,
            now
          );
        user = this.db
          .query("SELECT * FROM auth_users WHERE id = ? LIMIT 1")
          .get(userId) as UserRow;
      } else {
        this.db
          .query(
            `UPDATE auth_users
             SET name = COALESCE(name, ?),
                 avatar_url = COALESCE(?, avatar_url),
                 email_verified = 1,
                 updated_at = ?
             WHERE id = ?`
          )
          .run(params.displayName, params.avatarUrl, now, user.id);
        user = this.db
          .query("SELECT * FROM auth_users WHERE id = ? LIMIT 1")
          .get(user.id) as UserRow;
      }

      this.db
        .query(
          `INSERT INTO auth_identities (provider, provider_user_id, user_id, email, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(provider, provider_user_id) DO UPDATE SET email = excluded.email`
        )
        .run(params.provider, params.providerUserId, user.id, params.verifiedEmail, now);

      return user;
    });

    return tx();
  }

  private issueOneTimeTicket(params: {
    purpose: "oauth_exchange" | "ws_upgrade";
    sessionId: string;
    rawSessionToken?: string;
    clientNonceHash?: string | null;
    ttlMs: number;
  }): string {
    const rawTicket = randomToken(32);
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO auth_one_time_tickets (
          ticket_hash, purpose, session_id, raw_session_token, client_nonce_hash, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sha256Hex(rawTicket),
        params.purpose,
        params.sessionId,
        params.rawSessionToken || null,
        params.clientNonceHash || null,
        now + params.ttlMs,
        now
      );
    return rawTicket;
  }

  exchangeOAuthCode(rawCode: unknown, clientNonce?: unknown): {
    rawToken: string;
    csrfToken: string;
    session: VerifiedSession;
  } {
    if (typeof rawCode !== "string" || rawCode.length < 16) {
      throw new AuthHttpError(401, "Invalid authorization code.", "invalid_exchange_code");
    }
    const row = this.db
      .query(
        `DELETE FROM auth_one_time_tickets
         WHERE ticket_hash = ? AND purpose = 'oauth_exchange'
         RETURNING *`
      )
      .get(sha256Hex(rawCode)) as TicketRow | null;

    if (!row || row.expires_at <= Date.now() || !row.raw_session_token) {
      throw new AuthHttpError(
        401,
        "Expired or already-used authorization code.",
        "expired_exchange_code"
      );
    }

    if (row.client_nonce_hash) {
      if (typeof clientNonce !== "string" || clientNonce.length < 16) {
        this.revokeSessionToken(row.raw_session_token);
        throw new AuthHttpError(
          403,
          "Missing OAuth client nonce binding (Login CSRF blocked).",
          "missing_client_nonce"
        );
      }
      const actualHash = sha256Hex(clientNonce);
      if (!timingSafeHexEqual(actualHash, row.client_nonce_hash)) {
        this.revokeSessionToken(row.raw_session_token);
        throw new AuthHttpError(
          403,
          "OAuth client nonce mismatch (Login CSRF blocked).",
          "mismatched_client_nonce"
        );
      }
    }

    const session = this.verifySessionToken(row.raw_session_token);
    if (!session) {
      throw new AuthHttpError(401, "Session is no longer active.", "session_revoked");
    }

    return {
      rawToken: row.raw_session_token,
      csrfToken: session.csrfToken,
      session,
    };
  }

  /**
   * Issue a single-use 30-second cryptographic ticket for authenticating a WebSocket upgrade.
   */
  issueWebSocketTicket(sessionId: string): string {
    this.pruneExpiredRecords();
    return this.issueOneTimeTicket({
      purpose: "ws_upgrade",
      sessionId,
      ttlMs: WS_TICKET_TTL_MS,
    });
  }

  /**
   * Atomically consume a single-use WebSocket upgrade ticket.
   */
  consumeWebSocketTicket(rawTicket: string | null): VerifiedSession | null {
    if (!rawTicket || typeof rawTicket !== "string" || rawTicket.length < 16) {
      return null;
    }
    const row = this.db
      .query(
        `DELETE FROM auth_one_time_tickets
         WHERE ticket_hash = ? AND purpose = 'ws_upgrade'
         RETURNING *`
      )
      .get(sha256Hex(rawTicket)) as TicketRow | null;

    if (!row || row.expires_at <= Date.now()) {
      return null;
    }
    return this.getSessionById(row.session_id);
  }

  private getSessionById(sessionId: string): VerifiedSession | null {
    const now = Date.now();
    const row = this.db
      .query(
        `SELECT
          s.id AS session_id,
          s.csrf_token,
          s.expires_at,
          s.agenta_access_token,
          s.agenta_refresh_token,
          s.agenta_uid AS session_agenta_uid,
          u.id AS user_id,
          u.email,
          u.name,
          u.avatar_url,
          u.password_hash,
          u.email_verified,
          u.agenta_uid AS user_agenta_uid,
          u.created_at AS user_created_at
         FROM auth_sessions s
         JOIN auth_users u ON u.id = s.user_id
         WHERE s.id = ? AND s.expires_at > ?
         LIMIT 1`
      )
      .get(sessionId, now) as SessionJoinRow | null;

    if (!row) return null;
    return this.hydrateSessionJoinRow(row);
  }

  private hydrateSessionJoinRow(row: SessionJoinRow): VerifiedSession {
    return {
      sessionId: row.session_id,
      csrfToken: row.csrf_token,
      expiresAt: row.expires_at,
      agentaAccessToken: row.agenta_access_token,
      agentaRefreshToken: row.agenta_refresh_token,
      agentaUid: row.session_agenta_uid || row.user_agenta_uid,
      user: {
        id: row.user_id,
        email: row.email,
        name: row.name,
        avatarUrl: row.avatar_url,
        emailVerified: Boolean(row.email_verified),
        providers: this.getUserProviders(row.user_id, Boolean(row.password_hash)),
        agentaUid: row.session_agenta_uid || row.user_agenta_uid,
        createdAt: new Date(row.user_created_at).toISOString(),
      },
    };
  }

  verifySessionToken(rawToken: string | null | undefined): VerifiedSession | null {
    if (!rawToken || typeof rawToken !== "string" || rawToken.length < 20 || rawToken.length > 256) {
      return null;
    }
    const now = Date.now();
    const tokenHash = sha256Hex(rawToken);
    const row = this.db
      .query(
        `SELECT
          s.id AS session_id,
          s.csrf_token,
          s.expires_at,
          s.agenta_access_token,
          s.agenta_refresh_token,
          s.agenta_uid AS session_agenta_uid,
          u.id AS user_id,
          u.email,
          u.name,
          u.avatar_url,
          u.password_hash,
          u.email_verified,
          u.agenta_uid AS user_agenta_uid,
          u.created_at AS user_created_at
         FROM auth_sessions s
         JOIN auth_users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?
         LIMIT 1`
      )
      .get(tokenHash, now) as SessionJoinRow | null;

    if (!row) return null;

    let nextExpiresAt = row.expires_at;
    const renewedTarget = now + SESSION_TTL_MS;
    const shouldSlideExpiry = renewedTarget - row.expires_at >= SESSION_SLIDING_RENEW_AFTER_MS;
    try {
      if (shouldSlideExpiry) {
        this.db
          .query("UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?")
          .run(now, renewedTarget, row.session_id);
        nextExpiresAt = renewedTarget;
      } else {
        this.db
          .query("UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?")
          .run(now, row.session_id);
      }
    } catch {}

    return this.hydrateSessionJoinRow({
      ...row,
      expires_at: nextExpiresAt,
    });
  }

  refreshSessionToken(rawToken: string | null | undefined): VerifiedSession | null {
    const verified = this.verifySessionToken(rawToken);
    if (!verified) return null;
    const renewedExpiresAt = Date.now() + SESSION_TTL_MS;
    try {
      this.db
        .query("UPDATE auth_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?")
        .run(Date.now(), renewedExpiresAt, verified.sessionId);
      return {
        ...verified,
        expiresAt: renewedExpiresAt,
      };
    } catch {
      return verified;
    }
  }

  async ensureFreshAgentaToken(
    session: VerifiedSession,
    force = false
  ): Promise<VerifiedSession> {
    const refreshToken = session.agentaRefreshToken?.trim();
    if (!refreshToken) return session;

    if (!force && session.agentaAccessToken) {
      const expMs = decodeJwtExpMs(session.agentaAccessToken);
      if (expMs === null || expMs - Date.now() > 5 * 60_000) {
        return session;
      }
    }

    const existingFlight = this.inFlightAgentaRefreshes.get(session.sessionId);
    if (existingFlight) return existingFlight;

    const flight = (async (): Promise<VerifiedSession> => {
      const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
      try {
        const res = await fetch(`${apiUrl}/auth/session/refresh`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${refreshToken}`,
            "st-auth-mode": "header",
          },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return session;
        const nextAccess = res.headers.get("st-access-token")?.trim();
        const nextRefresh = res.headers.get("st-refresh-token")?.trim() || refreshToken;
        if (!nextAccess) return session;
        if (!this.isClosed) {
          try {
            this.db
              .query(
                "UPDATE auth_sessions SET agenta_access_token = ?, agenta_refresh_token = ? WHERE id = ?"
              )
              .run(nextAccess, nextRefresh, session.sessionId);
          } catch {}
        }
        return {
          ...session,
          agentaAccessToken: nextAccess,
          agentaRefreshToken: nextRefresh,
        };
      } catch {
        return session;
      } finally {
        this.inFlightAgentaRefreshes.delete(session.sessionId);
      }
    })();

    this.inFlightAgentaRefreshes.set(session.sessionId, flight);
    return flight;
  }

  async refreshSessionTokenAsync(
    rawToken: string | null | undefined
  ): Promise<VerifiedSession | null> {
    const refreshed = this.refreshSessionToken(rawToken);
    if (!refreshed) return null;
    const withFreshAgenta = await this.ensureFreshAgentaToken(refreshed);
    this.syncAgentaClientProfile({
      userId: withFreshAgenta.user.id,
      email: withFreshAgenta.user.email,
      name: withFreshAgenta.user.name,
      provider: withFreshAgenta.user.providers[0] || "email",
      accessToken: withFreshAgenta.agentaAccessToken,
    });
    return withFreshAgenta;
  }

  async resolveActiveAgentaAccessToken(sessionId?: string | null): Promise<string | null> {
    if (this.isClosed) return null;
    try {
      let session: VerifiedSession | null = null;
      if (sessionId && sessionId.trim()) {
        session = this.getSessionById(sessionId.trim());
      }
      if (!session) {
        const now = Date.now();
        const row = this.db
          .query(
            `SELECT
              s.id AS session_id,
              s.csrf_token,
              s.expires_at,
              s.agenta_access_token,
              s.agenta_refresh_token,
              s.agenta_uid AS session_agenta_uid,
              u.id AS user_id,
              u.email,
              u.name,
              u.avatar_url,
              u.password_hash,
              u.email_verified,
              u.agenta_uid AS user_agenta_uid,
              u.created_at AS user_created_at
             FROM auth_sessions s
             JOIN auth_users u ON u.id = s.user_id
             WHERE s.expires_at > ? AND s.agenta_access_token IS NOT NULL AND TRIM(s.agenta_access_token) != ''
             ORDER BY s.expires_at DESC
             LIMIT 1`
          )
          .get(now) as SessionJoinRow | null;
        if (row) {
          session = this.hydrateSessionJoinRow(row);
        }
      }
      if (!session) return null;
      const refreshed = await this.ensureFreshAgentaToken(session);
      return refreshed.agentaAccessToken?.trim() || null;
    } catch {
      return null;
    }
  }

  extractRawTokenFromRequest(req: Request): {
    token: string | null;
    via: "bearer" | "cookie" | null;
  } {
    const authHeader = req.headers.get("authorization");
    if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
      const bearer = authHeader.slice(7).trim();
      if (bearer) return { token: bearer, via: "bearer" };
    }
    const cookies = parseCookies(req.headers.get("cookie"));
    const cookieToken = cookies[SESSION_COOKIE_NAME];
    if (cookieToken) {
      return { token: cookieToken, via: "cookie" };
    }
    return { token: null, via: null };
  }

  /**
   * Authenticate an incoming HTTP Request, enforcing CSRF verification when authenticated via cookie
   * on state-changing HTTP methods.
   */
  authenticateHttpRequest(req: Request): VerifiedSession {
    enforceOriginSafety(req, false);

    const primary = this.extractRawTokenFromRequest(req);
    if (!primary.token) {
      throw new AuthHttpError(401, "Authentication required.", "unauthenticated");
    }

    const method = req.method.toUpperCase();
    const isStateChanging =
      method === "POST" || method === "PUT" || method === "DELETE" || method === "PATCH";

    let via = primary.via;
    let session = this.verifySessionToken(primary.token);
    if (!session && primary.via === "bearer" && !isStateChanging) {
      const fallbackCookie = parseCookies(req.headers.get("cookie"))[SESSION_COOKIE_NAME];
      if (fallbackCookie && fallbackCookie !== primary.token) {
        const cookieSession = this.verifySessionToken(fallbackCookie);
        if (cookieSession) {
          session = cookieSession;
          via = "cookie";
        }
      }
    }

    if (!session) {
      throw new AuthHttpError(401, "Session expired or invalid. Please sign in again.", "invalid_session");
    }

    if (via === "cookie" && isStateChanging) {
      const csrfHeader = req.headers.get("x-csrf-token");
      if (!csrfHeader || !timingSafeStringEqual(csrfHeader, session.csrfToken)) {
        throw new AuthHttpError(
          403,
          "Invalid or missing CSRF token for cookie-authenticated mutation.",
          "csrf_invalid"
        );
      }
    }

    return session;
  }

  /**
   * Authenticate a WebSocket upgrade request using either a single-use `ws_ticket`
   * or a valid same-origin `crbn_session` cookie (with strict Origin check).
   */
  authenticateWebSocketUpgrade(req: Request, url: URL): VerifiedSession {
    enforceOriginSafety(req, true);

    const wsTicket = url.searchParams.get("ws_ticket");
    if (wsTicket) {
      const ticketSession = this.consumeWebSocketTicket(wsTicket);
      if (!ticketSession) {
        throw new AuthHttpError(401, "Invalid or expired WebSocket ticket.", "invalid_ws_ticket");
      }
      return ticketSession;
    }

    const authHeader = req.headers.get("authorization");
    if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
      const bearer = authHeader.slice(7).trim();
      const session = this.verifySessionToken(bearer);
      if (session) return session;
    }

    throw new AuthHttpError(401, "WebSocket ticket authentication required.", "ws_ticket_required");
  }

  revokeSessionToken(rawToken: string | null | undefined): string | null {
    if (!rawToken || typeof rawToken !== "string") return null;
    try {
      const deleted = this.db
        .query("DELETE FROM auth_sessions WHERE token_hash = ? RETURNING id")
        .get(sha256Hex(rawToken)) as { id: string } | null;
      return deleted?.id || null;
    } catch {
      return null;
    }
  }

  buildSessionCookieHeader(rawToken: string, isSecure: boolean): string {
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ];
    if (isSecure) parts.push("Secure");
    return parts.join("; ");
  }

  buildClearSessionCookieHeader(isSecure: boolean): string {
    const parts = [
      `${SESSION_COOKIE_NAME}=`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      "Max-Age=0",
    ];
    if (isSecure) parts.push("Secure");
    return parts.join("; ");
  }

  buildOAuthBindCookieHeader(bindingValue: string, isSecure: boolean): string {
    const parts = [
      `${OAUTH_BIND_COOKIE_NAME}=${encodeURIComponent(bindingValue)}`,
      "Path=/api/auth/oauth",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${Math.floor(OAUTH_STATE_TTL_MS / 1000)}`,
    ];
    if (isSecure) parts.push("Secure");
    return parts.join("; ");
  }

  buildClearOAuthBindCookieHeader(isSecure: boolean): string {
    const parts = [
      `${OAUTH_BIND_COOKIE_NAME}=`,
      "Path=/api/auth/oauth",
      "HttpOnly",
      "SameSite=Lax",
      "Max-Age=0",
    ];
    if (isSecure) parts.push("Secure");
    return parts.join("; ");
  }

  close(): void {
    this.isClosed = true;
    try {
      this.db.close();
    } catch {}
  }
}
