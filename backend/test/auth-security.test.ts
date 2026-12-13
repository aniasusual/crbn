import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import type { Server, Subprocess } from "bun";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { AuthService } from "../src/auth-service";
import {
  agentaProvisioner,
  resolveEffectiveAgentaAdminKey,
} from "../src/company/agenta-provisioner";
import { TelemetryService } from "../src/telemetry-service";

function findFreePort(): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const srv = net.createServer();
  srv.once("error", reject);
  srv.once("listening", () => {
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    srv.close(() => resolve(port));
  });
  srv.listen(0, "127.0.0.1");
  return promise;
}

function parseSetCookies(res: Response): Record<string, string> {
  const map: Record<string, string> = {};
  const headers = res.headers.getSetCookie?.() || [];
  for (const h of headers) {
    const first = h.split(";")[0] || "";
    const eq = first.indexOf("=");
    if (eq > 0) {
      map[first.slice(0, eq).trim()] = decodeURIComponent(first.slice(eq + 1).trim());
    }
  }
  return map;
}

describe("Adversarial Auth & OAuth 2.0 PKCE Security Suite", () => {
  let tempDir = "";
  let dbPath = "";
  let backendPort = 0;
  let backendOrigin = "";
  let serverProc: Subprocess | null = null;
  let mockIdpServer: Server | null = null;
  let idpOrigin = "";

  const recordedPkceChallenges = new Map<string, string>();
  let nextGoogleProfile: {
    sub: string;
    email: string;
    email_verified: boolean;
    name?: string;
    picture?: string;
  } = {
    sub: "google-uid-1001",
    email: "oauth-google@example.com",
    email_verified: true,
    name: "Google Verified User",
    picture: "https://lh3.googleusercontent.com/a/default-user",
  };

  let nextGithubEmails: Array<{ email: string; primary: boolean; verified: boolean }> = [
    { email: "unverified-decoy@example.com", primary: false, verified: false },
    { email: "oauth-github@example.com", primary: true, verified: true },
  ];
  let nextGithubUser = {
    id: 998877,
    login: "octosecure",
    name: "Octo Secure",
    avatar_url: "https://avatars.githubusercontent.com/u/998877",
  };

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "crbn-auth-sec-"));
    dbPath = path.join(tempDir, "auth.sqlite");
    backendPort = await findFreePort();
    backendOrigin = `http://127.0.0.1:${backendPort}`;

    mockIdpServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);

        // Mock Google Token Exchange (strictly verifies PKCE S256!)
        if (u.pathname === "/google/token" && req.method === "POST") {
          const params = new URLSearchParams(await req.text());
          const code = params.get("code") || "";
          const verifier = params.get("code_verifier") || "";
          const expectedChallenge = recordedPkceChallenges.get(code);
          const actualChallenge = crypto
            .createHash("sha256")
            .update(verifier, "utf8")
            .digest("base64url");
          if (!expectedChallenge || actualChallenge !== expectedChallenge) {
            return Response.json(
              { error: "invalid_grant", error_description: "PKCE mismatch" },
              { status: 400 }
            );
          }
          if (
            params.get("client_id") !== "mock-google-client-id" ||
            params.get("client_secret") !== "mock-google-client-secret"
          ) {
            return Response.json({ error: "invalid_client" }, { status: 401 });
          }
          return Response.json({ access_token: `google-at-${code}`, token_type: "Bearer" });
        }

        if (u.pathname === "/google/userinfo" && req.method === "GET") {
          const auth = req.headers.get("authorization") || "";
          if (!auth.startsWith("Bearer google-at-")) {
            return new Response("Unauthorized", { status: 401 });
          }
          return Response.json(nextGoogleProfile);
        }

        // Mock GitHub Token Exchange (strictly verifies PKCE S256!)
        if (u.pathname === "/github/token" && req.method === "POST") {
          const params = new URLSearchParams(await req.text());
          const code = params.get("code") || "";
          const verifier = params.get("code_verifier") || "";
          const expectedChallenge = recordedPkceChallenges.get(code);
          const actualChallenge = crypto
            .createHash("sha256")
            .update(verifier, "utf8")
            .digest("base64url");
          if (!expectedChallenge || actualChallenge !== expectedChallenge) {
            return Response.json({ error: "bad_verification_code" }, { status: 400 });
          }
          return Response.json({ access_token: `gho_${code}`, token_type: "bearer" });
        }

        if (u.pathname === "/github/api/user" && req.method === "GET") {
          return Response.json(nextGithubUser);
        }

        if (u.pathname === "/github/api/user/emails" && req.method === "GET") {
          return Response.json(nextGithubEmails);
        }

        // Mock Agenta SuperTokens EmailPassword Signin
        if (u.pathname === "/agenta/api/auth/signin" && req.method === "POST") {
          const body = (await req.json()) as { formFields?: Array<{ id: string; value: string }> };
          const email = body.formFields?.find((f) => f.id === "email")?.value;
          const password = body.formFields?.find((f) => f.id === "password")?.value;
          if (email === "agenta-existing@example.com" && password === "AgentaPass#2026") {
            return Response.json(
              { status: "OK", user: { id: "agenta-st-uid-777", emails: [email] } },
              { headers: { "st-access-token": "st_jwt_agenta_777" } }
            );
          }
          return Response.json({ status: "WRONG_CREDENTIALS_ERROR" });
        }

        if (u.pathname === "/agenta/api/auth/signup" && req.method === "POST") {
          const body = (await req.json()) as { formFields?: Array<{ id: string; value: string }> };
          const email = body.formFields?.find((f) => f.id === "email")?.value || "";
          return Response.json(
            { status: "OK", user: { id: `agenta-uid-${email}`, emails: [email] } },
            { headers: { "st-access-token": `st_jwt_${email}` } }
          );
        }

        // Mock Agenta SuperTokens ThirdParty OAuth Delegation (`/auth/authorisationurl` + `/auth/signinup`)
        if (u.pathname === "/agenta/api/auth/authorisationurl" && req.method === "GET") {
          const tpId = u.searchParams.get("thirdPartyId") || "github";
          const cb = u.searchParams.get("redirectURIOnProviderDashboard") || "";
          return Response.json({
            status: "OK",
            urlWithQueryParams: `https://${tpId}.example.com/authorize?client_id=cloud_server_managed&redirect_uri=${encodeURIComponent(cb)}`,
            pkceCodeVerifier: "agenta_cloud_pkce_verifier_secret_1234567890",
          });
        }

        if (u.pathname === "/agenta/api/auth/signinup" && req.method === "POST") {
          const body = (await req.json()) as {
            thirdPartyId?: string;
            redirectURIInfo?: {
              redirectURIQueryParams?: { code?: string };
              pkceCodeVerifier?: string;
            };
          };
          if (
            body.redirectURIInfo?.redirectURIQueryParams?.code === "cloud-oauth-code-99" &&
            body.redirectURIInfo?.pkceCodeVerifier === "agenta_cloud_pkce_verifier_secret_1234567890"
          ) {
            return Response.json(
              {
                status: "OK",
                createdNewRecipeUser: true,
                user: { id: "agenta-cloud-gh-uid-99", emails: ["cloud-founder@80degreeslabs.com"] },
              },
              { headers: { "st-access-token": "st_cloud_jwt_99" } }
            );
          }
          return Response.json({ status: "SIGN_IN_UP_NOT_ALLOWED", reason: "Invalid OAuth code" });
        }

        return new Response("Not Found", { status: 404 });
      },
    });

    idpOrigin = `http://127.0.0.1:${mockIdpServer.port}`;

    const backendDir = path.resolve(__dirname, "..");
    serverProc = Bun.spawn(["bun", "run", path.join(backendDir, "src/index.ts")], {
      cwd: backendDir,
      env: {
        ...(process.env as Record<string, string>),
        NODE_ENV: "production",
        CRBN_AUTH_REQUIRED: "1",
        CRBN_AUTH_DB_PATH: dbPath,
        PORT: String(backendPort),
        BACKEND_PORT: String(backendPort),
        BACKEND_HOST: "127.0.0.1",
        GOOGLE_OAUTH_CLIENT_ID: "mock-google-client-id",
        GOOGLE_OAUTH_CLIENT_SECRET: "mock-google-client-secret",
        GOOGLE_OAUTH_AUTHORIZE_URL: `${idpOrigin}/google/authorize`,
        GOOGLE_OAUTH_TOKEN_URL: `${idpOrigin}/google/token`,
        GOOGLE_OAUTH_USERINFO_URL: `${idpOrigin}/google/userinfo`,
        GITHUB_OAUTH_CLIENT_ID: "mock-github-client-id",
        GITHUB_OAUTH_CLIENT_SECRET: "mock-github-client-secret",
        GITHUB_OAUTH_AUTHORIZE_URL: `${idpOrigin}/github/authorize`,
        GITHUB_OAUTH_TOKEN_URL: `${idpOrigin}/github/token`,
        GITHUB_OAUTH_API_URL: `${idpOrigin}/github/api`,
        AGENTA_API_URL: `${idpOrigin}/agenta/api`,
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    const stdoutStream = serverProc.stdout;
    if (!stdoutStream || typeof stdoutStream === "number") {
      throw new Error("Expected piped stdout from backend server");
    }
    const reader = stdoutStream.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffered += decoder.decode(chunk.value, { stream: true });
      if (buffered.includes("80DEGREES_BACKEND_READY")) {
        break;
      }
    }
    reader.releaseLock();
    if (!buffered.includes("80DEGREES_BACKEND_READY")) {
      throw new Error("Auth-hardened test server failed to announce readiness");
    }
  }, 30_000);

  afterAll(() => {
    try {
      serverProc?.kill();
    } catch {}
    try {
      mockIdpServer?.stop(true);
    } catch {}
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  it("1. blocks all unauthenticated /api/* routes with 401 while keeping /healthz minimal", async () => {
    const health = await fetch(`${backendOrigin}/healthz`);
    expect(health.status).toBe(200);
    const healthBody = await health.json();
    expect(healthBody.status).toBe("ok");

    for (const protectedPath of [
      "/api/projects",
      "/api/system/models-and-hardware",
      "/api/system/selected-model",
      "/api/oauth/providers",
      "/api/llm-proxy/v1/models",
    ]) {
      const res = await fetch(`${backendOrigin}${protectedPath}`);
      expect(res.status).toBe(401);
    }

    const forgedRes = await fetch(`${backendOrigin}/api/projects`, {
      headers: {
        Authorization: "Bearer forged_jwt_or_random_token_1234567890abcdef1234567890",
        Cookie: "crbn_session=forged_cookie_value_1234567890abcdef1234567890",
      },
    });
    expect(forgedRes.status).toBe(401);

    // Unauthenticated / dummy-token bypass attempt on /api/llm-proxy/v1/* (no Origin header) MUST return 401
    const llmProxyBypassAttempt = await fetch(`${backendOrigin}/api/llm-proxy/v1/models`, {
      headers: {
        Authorization: "Bearer arbitrary_dummy_non_empty_token",
      },
    });
    expect(llmProxyBypassAttempt.status).toBe(401);
  });

  it("2. enforces Argon2id hashing, 0600 DB permissions, and SHA-256 hashed session tokens at rest", async () => {
    const signupRes = await fetch(`${backendOrigin}/api/auth/signup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:5173",
      },
      body: JSON.stringify({
        email: "Alice@Example.com ",
        password: "StrongPassword!2026",
        name: "Alice Builder",
      }),
    });
    expect(signupRes.status).toBe(200);
    const data = await signupRes.json();
    expect(data.status).toBe("OK");
    expect(data.user.email).toBe("alice@example.com");
    expect(typeof data.sessionToken).toBe("string");
    expect(data.sessionToken.length).toBeGreaterThanOrEqual(40);

    const rawSetCookie = signupRes.headers.get("set-cookie") || "";
    expect(rawSetCookie).toContain("HttpOnly");
    expect(rawSetCookie).toContain("SameSite=Lax");

    const stat = fs.statSync(dbPath);
    expect(stat.mode & 0o777).toBe(0o600);

    const roDb = new Database(dbPath, { readonly: true });
    const userRow = roDb
      .query("SELECT email, password_hash FROM auth_users WHERE email = 'alice@example.com'")
      .get() as { email: string; password_hash: string };
    expect(userRow.password_hash.startsWith("$argon2id$")).toBe(true);
    expect(userRow.password_hash).not.toContain("StrongPassword!2026");

    const leakedSession = roDb
      .query("SELECT id FROM auth_sessions WHERE token_hash = ?")
      .get(data.sessionToken);
    expect(leakedSession).toBeNull();

    const hashedMatch = roDb
      .query("SELECT id FROM auth_sessions WHERE token_hash = ?")
      .get(crypto.createHash("sha256").update(data.sessionToken, "utf8").digest("hex"));
    expect(hashedMatch).not.toBeNull();
    roDb.close();
  });

  it("3. rejects SQL injection, null-byte injection, weak passwords, and oversized DoS passwords", async () => {
    for (const sqli of [
      "' OR 1=1 --",
      "alice@example.com' OR '1'='1",
      "\" UNION SELECT * FROM auth_users --@evil.com",
    ]) {
      const r = await fetch(`${backendOrigin}/api/auth/signin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: sqli, password: "' OR '1'='1" }),
      });
      expect([400, 401]).toContain(r.status);
    }

    const nullByteRes = await fetch(`${backendOrigin}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "bob\0@example.com", password: "ValidPassword123" }),
    });
    expect(nullByteRes.status).toBe(400);

    const shortRes = await fetch(`${backendOrigin}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "short@example.com", password: "1234567" }),
    });
    expect(shortRes.status).toBe(400);

    const start = performance.now();
    const hugeRes = await fetch(`${backendOrigin}/api/auth/signin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "alice@example.com", password: "A".repeat(25_000) }),
    });
    const elapsed = performance.now() - start;
    expect(hugeRes.status).toBe(400);
    expect(elapsed).toBeLessThan(200);
  });

  it("4. blocks untrusted CORS Origins, CSRF cookie mutations without X-CSRF-Token, and sandboxed null-origin CSRF", async () => {
    const loginRes = await fetch(`${backendOrigin}/api/auth/signin`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:5173",
      },
      body: JSON.stringify({
        email: "alice@example.com",
        password: "StrongPassword!2026",
      }),
    });
    expect(loginRes.status).toBe(200);
    const loginData = await loginRes.json();
    const cookies = parseSetCookies(loginRes);
    const sessionCookie = `crbn_session=${encodeURIComponent(cookies.crbn_session)}`;

    const evilOriginRes = await fetch(`${backendOrigin}/api/system/selected-model`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.attacker.com",
        Cookie: sessionCookie,
        "X-CSRF-Token": loginData.csrfToken,
      },
      body: JSON.stringify({ reasoning_effort: "high" }),
    });
    expect(evilOriginRes.status).toBe(403);
    expect(evilOriginRes.headers.get("access-control-allow-origin")).toBeNull();

    const missingCsrfRes = await fetch(`${backendOrigin}/api/system/selected-model`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:5173",
        Cookie: sessionCookie,
      },
      body: JSON.stringify({ reasoning_effort: "high" }),
    });
    expect(missingCsrfRes.status).toBe(403);

    const nullOriginRes = await fetch(`${backendOrigin}/api/system/selected-model`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "null",
        Cookie: sessionCookie,
        "X-CSRF-Token": loginData.csrfToken,
      },
      body: JSON.stringify({ reasoning_effort: "high" }),
    });
    expect(nullOriginRes.status).toBe(403);

    // Cross-port untrusted preview app on localhost:3000 MUST NOT get CORS credentials or mutate state
    const untrustedPortRes = await fetch(`${backendOrigin}/api/system/selected-model`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
        Cookie: sessionCookie,
        "X-CSRF-Token": loginData.csrfToken,
      },
      body: JSON.stringify({ reasoning_effort: "high" }),
    });
    expect(untrustedPortRes.status).toBe(403);
    expect(untrustedPortRes.headers.get("access-control-allow-origin")).toBeNull();

    const validCookieMutRes = await fetch(`${backendOrigin}/api/system/selected-model`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:5173",
        Cookie: sessionCookie,
        "X-CSRF-Token": loginData.csrfToken,
      },
      body: JSON.stringify({ reasoning_effort: "high" }),
    });
    expect(validCookieMutRes.status).toBe(200);
    expect(validCookieMutRes.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:5173"
    );
  });

  it("5. prevents session fixation on login and immediately revokes sessions on signout", async () => {
    const firstLogin = await (
      await fetch(`${backendOrigin}/api/auth/signin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "alice@example.com",
          password: "StrongPassword!2026",
        }),
      })
    ).json();

    const secondLogin = await (
      await fetch(`${backendOrigin}/api/auth/signin`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `crbn_session=${encodeURIComponent(firstLogin.sessionToken)}`,
        },
        body: JSON.stringify({
          email: "alice@example.com",
          password: "StrongPassword!2026",
        }),
      })
    ).json();

    expect(secondLogin.sessionToken).not.toBe(firstLogin.sessionToken);

    const oldTokenCheck = await fetch(`${backendOrigin}/api/projects`, {
      headers: { Authorization: `Bearer ${firstLogin.sessionToken}` },
    });
    expect(oldTokenCheck.status).toBe(401);

    const signoutRes = await fetch(`${backendOrigin}/api/auth/signout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secondLogin.sessionToken}` },
    });
    expect(signoutRes.status).toBe(200);

    const afterSignoutCheck = await fetch(`${backendOrigin}/api/projects`, {
      headers: { Authorization: `Bearer ${secondLogin.sessionToken}` },
    });
    expect(afterSignoutCheck.status).toBe(401);
  });

  it("6. enforces WebSocket auth and single-use ws_ticket consumption", async () => {
    const unauthWsGate = Promise.withResolvers<boolean>();
    const unauthWs = new WebSocket(`ws://127.0.0.1:${backendPort}/ws`);
    unauthWs.onopen = () => {
      unauthWs.close();
      unauthWsGate.resolve(false);
    };
    unauthWs.onerror = () => unauthWsGate.resolve(true);
    unauthWs.onclose = () => unauthWsGate.resolve(true);
    expect(await unauthWsGate.promise).toBe(true);

    const login = await (
      await fetch(`${backendOrigin}/api/auth/signin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "alice@example.com",
          password: "StrongPassword!2026",
        }),
      })
    ).json();

    const ticketRes = await (
      await fetch(`${backendOrigin}/api/auth/ws-ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${login.sessionToken}` },
      })
    ).json();
    expect(typeof ticketRes.ticket).toBe("string");

    const firstWsGate = Promise.withResolvers<boolean>();
    const firstWs = new WebSocket(
      `ws://127.0.0.1:${backendPort}/ws?ws_ticket=${encodeURIComponent(ticketRes.ticket)}`
    );
    firstWs.onopen = () => {
      firstWs.close();
      firstWsGate.resolve(true);
    };
    firstWs.onerror = () => firstWsGate.resolve(false);
    expect(await firstWsGate.promise).toBe(true);

    // Replaying the exact same ws_ticket a second time MUST fail!
    const replayWsGate = Promise.withResolvers<boolean>();
    const replayWs = new WebSocket(
      `ws://127.0.0.1:${backendPort}/ws?ws_ticket=${encodeURIComponent(ticketRes.ticket)}`
    );
    replayWs.onopen = () => {
      replayWs.close();
      replayWsGate.resolve(false);
    };
    replayWs.onerror = () => replayWsGate.resolve(true);
    replayWs.onclose = () => replayWsGate.resolve(true);
    expect(await replayWsGate.promise).toBe(true);

    // Live WebSocket connection MUST be closed immediately when its session signs out
    const ticket2Res = await (
      await fetch(`${backendOrigin}/api/auth/ws-ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${login.sessionToken}` },
      })
    ).json();
    const liveOpenGate = Promise.withResolvers<void>();
    const liveCloseGate = Promise.withResolvers<boolean>();
    const liveWs = new WebSocket(
      `ws://127.0.0.1:${backendPort}/ws?ws_ticket=${encodeURIComponent(ticket2Res.ticket)}`
    );
    liveWs.onopen = () => liveOpenGate.resolve();
    liveWs.onclose = () => liveCloseGate.resolve(true);
    await liveOpenGate.promise;

    await fetch(`${backendOrigin}/api/auth/signout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${login.sessionToken}` },
    });
    expect(await liveCloseGate.promise).toBe(true);
  });

  it("7. executes Google & GitHub OAuth 2.0 + PKCE (S256) and blocks open redirects, state replay, CSRF binding mismatch, and unverified-email takeover", async () => {
    const openRedirectRes = await fetch(
      `${backendOrigin}/api/auth/oauth/google/start?redirect_origin=${encodeURIComponent("https://evil.phishing.com")}`,
      { redirect: "manual" }
    );
    expect(openRedirectRes.status).toBe(400);

    const clientNonce = "browser_client_nonce_abcdef0123456789abcdef0123456789";
    const startRes = await fetch(
      `${backendOrigin}/api/auth/oauth/google/start?redirect_origin=${encodeURIComponent("http://localhost:5173")}&client_nonce=${encodeURIComponent(clientNonce)}`,
      { redirect: "manual" }
    );
    expect(startRes.status).toBe(302);
    const authUrl = new URL(startRes.headers.get("location") || "");
    const state = authUrl.searchParams.get("state") || "";
    const codeChallenge = authUrl.searchParams.get("code_challenge") || "";
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    const bindCookies = parseSetCookies(startRes);
    expect(Boolean(bindCookies.crbn_oauth_bind)).toBe(true);

    // Login CSRF Attack: callback with valid state & code, but WRONG browser binding cookie
    const csrfStartRes = await fetch(
      `${backendOrigin}/api/auth/oauth/google/start?redirect_origin=${encodeURIComponent("http://localhost:5173")}`,
      { redirect: "manual" }
    );
    const csrfAuthUrl = new URL(csrfStartRes.headers.get("location") || "");
    const csrfState = csrfAuthUrl.searchParams.get("state") || "";
    recordedPkceChallenges.set("csrf-code", csrfAuthUrl.searchParams.get("code_challenge") || "");

    const csrfCallbackRes = await fetch(
      `${backendOrigin}/api/auth/oauth/google/callback?code=csrf-code&state=${encodeURIComponent(csrfState)}`,
      {
        headers: { Cookie: "crbn_oauth_bind=wrong_attacker_cookie_value" },
        redirect: "manual",
      }
    );
    expect(csrfCallbackRes.status).toBe(302);
    const csrfLoc = new URL(csrfCallbackRes.headers.get("location") || "");
    expect(csrfLoc.searchParams.get("auth_code")).toBeNull();
    expect(csrfLoc.searchParams.get("auth_error")).toBe("mismatched_oauth_binding");

    // Legitimate Google PKCE callback -> exchange single-use auth_code with clientNonce
    recordedPkceChallenges.set("valid-google-code-1", codeChallenge);
    const cbRes = await fetch(
      `${backendOrigin}/api/auth/oauth/google/callback?code=valid-google-code-1&state=${encodeURIComponent(state)}`,
      {
        headers: { Cookie: `crbn_oauth_bind=${encodeURIComponent(bindCookies.crbn_oauth_bind)}` },
        redirect: "manual",
      }
    );
    expect(cbRes.status).toBe(302);
    const cbRedirect = new URL(cbRes.headers.get("location") || "");
    expect(cbRedirect.origin).toBe("http://localhost:5173");
    const authCode = cbRedirect.searchParams.get("auth_code");
    expect(Boolean(authCode)).toBe(true);

    // Replay of OAuth state must fail
    const replayStateRes = await fetch(
      `${backendOrigin}/api/auth/oauth/google/callback?code=valid-google-code-1&state=${encodeURIComponent(state)}`,
      {
        headers: { Cookie: `crbn_oauth_bind=${encodeURIComponent(bindCookies.crbn_oauth_bind)}` },
        redirect: "manual",
      }
    );
    const replayLoc = new URL(replayStateRes.headers.get("location") || "");
    expect(replayLoc.searchParams.get("auth_code")).toBeNull();
    expect(replayLoc.searchParams.get("auth_error")).toBe("invalid_oauth_state");

    // Exchange one-time auth_code with matching clientNonce -> succeeds once, fails on replay
    const ex1 = await fetch(`${backendOrigin}/api/auth/oauth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: authCode, clientNonce }),
    });
    expect(ex1.status).toBe(200);
    const ex1Data = await ex1.json();
    expect(ex1Data.user.email).toBe("oauth-google@example.com");
    expect(ex1Data.user.providers).toContain("google");

    const exReplay = await fetch(`${backendOrigin}/api/auth/oauth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: authCode, clientNonce }),
    });
    expect(exReplay.status).toBe(401);

    // Login CSRF via ?auth_code= interception: victim browser without matching clientNonce MUST fail (403)!
    const stolenStart = await fetch(
      `${backendOrigin}/api/auth/oauth/google/start?redirect_origin=${encodeURIComponent("http://localhost:5173")}&client_nonce=${encodeURIComponent("attacker_secret_nonce_1234567890")}`,
      { redirect: "manual" }
    );
    const stolenUrl = new URL(stolenStart.headers.get("location") || "");
    const stolenCookies = parseSetCookies(stolenStart);
    recordedPkceChallenges.set("stolen-code-1", stolenUrl.searchParams.get("code_challenge") || "");
    const stolenCb = await fetch(
      `${backendOrigin}/api/auth/oauth/google/callback?code=stolen-code-1&state=${encodeURIComponent(stolenUrl.searchParams.get("state") || "")}`,
      {
        headers: { Cookie: `crbn_oauth_bind=${encodeURIComponent(stolenCookies.crbn_oauth_bind)}` },
        redirect: "manual",
      }
    );
    const stolenAuthCode = new URL(stolenCb.headers.get("location") || "").searchParams.get("auth_code");
    const victimExchange = await fetch(`${backendOrigin}/api/auth/oauth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: stolenAuthCode, clientNonce: "victim_wrong_or_missing_nonce_0000" }),
    });
    expect(victimExchange.status).toBe(403);
    // Unverified Email Account-Takeover Attack against existing `alice@example.com`
    nextGoogleProfile = {
      sub: "attacker-google-sub-999",
      email: "alice@example.com",
      email_verified: false,
      name: "Attacker",
    };
    const takeoverStart = await fetch(
      `${backendOrigin}/api/auth/oauth/google/start?redirect_origin=${encodeURIComponent("http://localhost:5173")}`,
      { redirect: "manual" }
    );
    const takeoverUrl = new URL(takeoverStart.headers.get("location") || "");
    const takeoverCookies = parseSetCookies(takeoverStart);
    recordedPkceChallenges.set("takeover-code", takeoverUrl.searchParams.get("code_challenge") || "");

    const takeoverCb = await fetch(
      `${backendOrigin}/api/auth/oauth/google/callback?code=takeover-code&state=${encodeURIComponent(takeoverUrl.searchParams.get("state") || "")}`,
      {
        headers: { Cookie: `crbn_oauth_bind=${encodeURIComponent(takeoverCookies.crbn_oauth_bind)}` },
        redirect: "manual",
      }
    );
    const takeoverLoc = new URL(takeoverCb.headers.get("location") || "");
    expect(takeoverLoc.searchParams.get("auth_code")).toBeNull();
    expect(takeoverLoc.searchParams.get("auth_error")).toBe("unverified_oauth_email");

    // Full GitHub OAuth 2.0 + PKCE (S256) with verified primary email selection
    const ghStart = await fetch(
      `${backendOrigin}/api/auth/oauth/github/start?redirect_origin=${encodeURIComponent("http://localhost:5173")}`,
      { redirect: "manual" }
    );
    expect(ghStart.status).toBe(302);
    const ghUrl = new URL(ghStart.headers.get("location") || "");
    const ghCookies = parseSetCookies(ghStart);
    recordedPkceChallenges.set("valid-gh-code-1", ghUrl.searchParams.get("code_challenge") || "");

    const ghCb = await fetch(
      `${backendOrigin}/api/auth/oauth/github/callback?code=valid-gh-code-1&state=${encodeURIComponent(ghUrl.searchParams.get("state") || "")}`,
      {
        headers: { Cookie: `crbn_oauth_bind=${encodeURIComponent(ghCookies.crbn_oauth_bind)}` },
        redirect: "manual",
      }
    );
    const ghRedirect = new URL(ghCb.headers.get("location") || "");
    const ghAuthCode = ghRedirect.searchParams.get("auth_code");
    expect(Boolean(ghAuthCode)).toBe(true);

    const ghEx = await (
      await fetch(`${backendOrigin}/api/auth/oauth/exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: ghAuthCode }),
      })
    ).json();
    expect(ghEx.user.email).toBe("oauth-github@example.com");
    expect(ghEx.user.providers).toContain("github");
  });

  it("8. bridges seamlessly with pre-existing Agenta SuperTokens accounts when Agenta is reachable", async () => {
    const res = await fetch(`${backendOrigin}/api/auth/signin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "agenta-existing@example.com",
        password: "AgentaPass#2026",
      }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.user.email).toBe("agenta-existing@example.com");
    expect(data.user.agentaUid).toBe("agenta-st-uid-777");
  });

  it("9. enforces TOCTOU-proof sliding-window brute-force rate limiting even under concurrent bursts", async () => {
    const targetEmail = "bruteforce-victim@example.com";
    await fetch(`${backendOrigin}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: targetEmail, password: "CorrectHorseBattery!9" }),
    });

    // Fire 12 concurrent wrong-password attempts simultaneously to test TOCTOU race defense & Argon2 semaphore
    const burstResponses = await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        fetch(`${backendOrigin}/api/auth/signin`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: targetEmail, password: `WrongBurst#${idx}` }),
        })
      )
    );
    const statuses = burstResponses.map((r) => r.status);
    const count401 = statuses.filter((s) => s === 401).length;
    const count429 = statuses.filter((s) => s === 429).length;
    expect(count401).toBe(8);
    expect(count429).toBe(4);

    // Subsequent attempt with the RIGHT password must still be blocked during lockout window
    const blocked = await fetch(`${backendOrigin}/api/auth/signin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: targetEmail, password: "CorrectHorseBattery!9" }),
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  }, 25_000);

  it("10. executes native Electron Desktop System-Browser Loopback OAuth (RFC 8252) without any web domain", async () => {
    nextGoogleProfile = {
      sub: "desktop-google-uid-42",
      email: "desktop-user@example.com",
      email_verified: true,
      name: "Desktop Mac User",
    };
    const desktopNonce = "electron_desktop_client_nonce_9988776655443322";

    // 1. Packaged Electron (`Origin: null`, no cookies) starts Desktop OAuth
    const startRes = await fetch(`${backendOrigin}/api/auth/oauth/google/desktop-start`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "null",
      },
      body: JSON.stringify({ clientNonce: desktopNonce }),
    });
    expect(startRes.status).toBe(200);
    const { authorizeUrl, pollToken } = (await startRes.json()) as {
      authorizeUrl: string;
      pollToken: string;
    };
    expect(typeof pollToken).toBe("string");

    // Poll before browser callback finishes -> pending
    const pendingPoll = await (
      await fetch(`${backendOrigin}/api/auth/oauth/desktop-poll`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "null" },
        body: JSON.stringify({ pollToken, clientNonce: desktopNonce }),
      })
    ).json();
    expect(pendingPoll.status).toBe("pending");

    // 2. System browser (Safari/Chrome) completes Google consent and hits loopback 127.0.0.1 callback (no Electron cookies!)
    const parsedAuth = new URL(authorizeUrl);
    recordedPkceChallenges.set("desktop-code-42", parsedAuth.searchParams.get("code_challenge") || "");
    const browserCbRes = await fetch(
      `${backendOrigin}/api/auth/oauth/google/callback?code=desktop-code-42&state=${encodeURIComponent(parsedAuth.searchParams.get("state") || "")}`
    );
    expect(browserCbRes.status).toBe(200);
    const cbHtml = await browserCbRes.text();
    expect(cbHtml).toContain("Signed in to 80degrees");

    // 3. Attacker without matching clientNonce trying to steal pollToken -> 403 & session revoked!
    // First test valid Electron poll -> receives session once, and second poll returns expired!
    const readyPoll = await fetch(`${backendOrigin}/api/auth/oauth/desktop-poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "null" },
      body: JSON.stringify({ pollToken, clientNonce: desktopNonce }),
    });
    expect(readyPoll.status).toBe(200);
    const readyData = await readyPoll.json();
    expect(readyData.status).toBe("OK");
    expect(readyData.user.email).toBe("desktop-user@example.com");

    const replayPoll = await (
      await fetch(`${backendOrigin}/api/auth/oauth/desktop-poll`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "null" },
        body: JSON.stringify({ pollToken, clientNonce: desktopNonce }),
      })
    ).json();
    expect(replayPoll.status).toBe("expired");
  });

  it("11. supports zero-secret Cloud Distribution Mode (CRBN_AUTH_MODE=agenta) storing Email & OAuth users centrally in Agenta", async () => {
    const savedMode = process.env.CRBN_AUTH_MODE;
    const savedAgentaUrl = process.env.AGENTA_API_URL;
    const savedGhId = process.env.GITHUB_OAUTH_CLIENT_ID;
    const savedGhSecret = process.env.GITHUB_OAUTH_CLIENT_SECRET;

    process.env.CRBN_AUTH_MODE = "agenta";
    process.env.AGENTA_API_URL = `${idpOrigin}/agenta/api`;
    // Zero OAuth secrets shipped on the user's desktop!
    delete process.env.GITHUB_OAUTH_CLIENT_ID;
    delete process.env.GITHUB_OAUTH_CLIENT_SECRET;

    const cloudSvc = new AuthService(path.join(tempDir, "cloud-mode.sqlite"));
    try {
      const pubCfg = cloudSvc.getPublicAuthConfig("http://127.0.0.1:8000");
      expect(pubCfg.github.configured).toBe(true);

      // 1. Desktop GitHub OAuth delegates URL & secret exchange to remote Agenta SuperTokens
      const nonce = "cloud_desktop_nonce_1234567890abcdef";
      const started = await cloudSvc.startDesktopOAuthFlow({
        provider: "github",
        backendOrigin: "http://127.0.0.1:8000",
        clientNonce: nonce,
      });
      const authUrl = new URL(started.authorizeUrl);
      expect(authUrl.searchParams.get("client_id")).toBe("cloud_server_managed");

      const completed = await cloudSvc.completeOAuthCallback({
        provider: "github",
        code: "cloud-oauth-code-99",
        state: authUrl.searchParams.get("state"),
        browserBindingCookie: undefined,
        backendOrigin: "http://127.0.0.1:8000",
      });
      expect(completed.isDesktopFlow).toBe(true);
      expect(completed.session.user.email).toBe("cloud-founder@80degreeslabs.com");
      expect(completed.session.user.agentaUid).toBe("agenta-cloud-gh-uid-99");
      expect(completed.session.agentaAccessToken).toBe("st_cloud_jwt_99");

      // 2. Email signup writes authoritatively to remote Agenta SuperTokens
      const cloudSignup = await cloudSvc.signUpWithPassword({
        email: "newcustomer@80degreeslabs.com",
        password: "CloudPassword#2026",
      });
      expect(cloudSignup.session.user.agentaUid).toBe("agenta-uid-newcustomer@80degreeslabs.com");
    } finally {
      cloudSvc.close();
      if (savedMode === undefined) delete process.env.CRBN_AUTH_MODE;
      else process.env.CRBN_AUTH_MODE = savedMode;
      if (savedAgentaUrl === undefined) delete process.env.AGENTA_API_URL;
      else process.env.AGENTA_API_URL = savedAgentaUrl;
      if (savedGhId === undefined) delete process.env.GITHUB_OAUTH_CLIENT_ID;
      else process.env.GITHUB_OAUTH_CLIENT_ID = savedGhId;
      if (savedGhSecret === undefined) delete process.env.GITHUB_OAUTH_CLIENT_SECRET;
      else process.env.GITHUB_OAUTH_CLIENT_SECRET = savedGhSecret;
    }
  });

  it("12. keeps desktop-poll in 'pending' (never false 'expired') while GitHub token exchange is in-flight", async () => {
    // Hold the mock GitHub token exchange open on a gate while desktop-poll fires mid-flight!
    const tokenHoldGate = Promise.withResolvers<void>();
    const tokenReachedGate = Promise.withResolvers<void>();
    const slowIdp = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/token") {
          tokenReachedGate.resolve();
          await tokenHoldGate.promise;
          return Response.json({ access_token: "gho_slow_valid_token" });
        }
        if (u.pathname === "/api/user") {
          return Response.json({ id: 554433, login: "slowgh", name: "Slow GitHub" });
        }
        if (u.pathname === "/api/user/emails") {
          return Response.json([{ email: "slowgh@example.com", primary: true, verified: true }]);
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const savedGhToken = process.env.GITHUB_OAUTH_TOKEN_URL;
    const savedGhApi = process.env.GITHUB_OAUTH_API_URL;
    const savedGhId = process.env.GITHUB_OAUTH_CLIENT_ID;
    const savedGhSec = process.env.GITHUB_OAUTH_CLIENT_SECRET;
    process.env.GITHUB_OAUTH_CLIENT_ID = "race-test-id";
    process.env.GITHUB_OAUTH_CLIENT_SECRET = "race-test-secret";
    process.env.GITHUB_OAUTH_TOKEN_URL = `http://127.0.0.1:${slowIdp.port}/token`;
    process.env.GITHUB_OAUTH_API_URL = `http://127.0.0.1:${slowIdp.port}/api`;

    const raceSvc = new AuthService(path.join(tempDir, "race-mode.sqlite"));
    try {
      const nonce = "race_desktop_nonce_1234567890abcdef";
      const { authorizeUrl, pollToken } = await raceSvc.startDesktopOAuthFlow({
        provider: "github",
        backendOrigin: "http://127.0.0.1:8000",
        clientNonce: nonce,
      });
      const state = new URL(authorizeUrl).searchParams.get("state");

      // Start callback in background — it deletes stateRow immediately, then awaits slow /token
      const callbackPromise = raceSvc.completeOAuthCallback({
        provider: "github",
        code: "race-code-1",
        state,
        browserBindingCookie: undefined,
        backendOrigin: "http://127.0.0.1:8000",
      });

      await tokenReachedGate.promise;
      // Poll RIGHT WHILE callback is mid-flight awaiting GitHub /token! Must be "pending", NOT "expired"!
      const midFlightPoll = raceSvc.pollDesktopOAuthResult(pollToken, nonce);
      expect(midFlightPoll.status).toBe("pending");

      // Release GitHub /token and await callback completion -> next poll returns "OK"!
      tokenHoldGate.resolve();
      await callbackPromise;

      const donePoll = raceSvc.pollDesktopOAuthResult(pollToken, nonce);
      expect(donePoll.status).toBe("OK");
    } finally {
      raceSvc.close();
      slowIdp.stop(true);
      if (savedGhToken === undefined) delete process.env.GITHUB_OAUTH_TOKEN_URL;
      else process.env.GITHUB_OAUTH_TOKEN_URL = savedGhToken;
      if (savedGhApi === undefined) delete process.env.GITHUB_OAUTH_API_URL;
      else process.env.GITHUB_OAUTH_API_URL = savedGhApi;
      if (savedGhId === undefined) delete process.env.GITHUB_OAUTH_CLIENT_ID;
      else process.env.GITHUB_OAUTH_CLIENT_ID = savedGhId;
      if (savedGhSec === undefined) delete process.env.GITHUB_OAUTH_CLIENT_SECRET;
      else process.env.GITHUB_OAUTH_CLIENT_SECRET = savedGhSec;
    }
  });

  it("13. completes Cloud-Brokered Desktop OAuth Relay on arbitrary local ports (both cloud_ticket redirect & cloud-poll fallback)", async () => {
    const cloudStates = new Map<
      string,
      {
        provider: string;
        clientNonceHash: string;
        localCallbackUrl?: string;
        localState?: string;
        pollId: string;
      }
    >();
    const cloudTickets = new Map<
      string,
      { clientNonceHash: string; pollId: string; email: string; uid: string; username: string }
    >();
    const cloudPolls = new Map<
      string,
      {
        status: "pending" | "OK";
        clientNonceHash: string;
        email?: string;
        uid?: string;
        username?: string;
      }
    >();
    const syncedProfiles: Array<Record<string, unknown>> = [];
    let observedProviderRedirectUri = "";

    const cloudServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/api/auth/desktop/start" && req.method === "POST") {
          const body = (await req.json()) as {
            provider: string;
            client_nonce_hash: string;
            local_callback_url?: string;
            local_state?: string;
          };
          const relayState = `relay_state_${crypto.randomUUID()}`;
          const pollId = `cloud_poll_${crypto.randomUUID()}`;
          const fixedCloudCallback = `https://api.80degreeslabs.com/api/auth/desktop/callback/${body.provider}`;
          observedProviderRedirectUri = fixedCloudCallback;
          cloudStates.set(relayState, {
            provider: body.provider,
            clientNonceHash: body.client_nonce_hash,
            localCallbackUrl: body.local_callback_url,
            localState: body.local_state,
            pollId,
          });
          cloudPolls.set(pollId, {
            status: "pending",
            clientNonceHash: body.client_nonce_hash,
          });
          const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
          authUrl.searchParams.set("redirect_uri", fixedCloudCallback);
          authUrl.searchParams.set("state", relayState);
          return Response.json({
            status: "OK",
            authorize_url: authUrl.toString(),
            poll_id: pollId,
            cloud_callback_url: fixedCloudCallback,
          });
        }

        if (u.pathname === "/api/auth/desktop/exchange" && req.method === "POST") {
          const body = (await req.json()) as {
            client_nonce: string;
            ticket?: string;
            poll_id?: string;
          };
          const actualHash = crypto.createHash("sha256").update(body.client_nonce, "utf8").digest("hex");
          if (body.ticket) {
            const rec = cloudTickets.get(body.ticket);
            if (!rec) return Response.json({ detail: "Invalid ticket" }, { status: 401 });
            cloudTickets.delete(body.ticket);
            cloudPolls.delete(rec.pollId);
            if (rec.clientNonceHash !== actualHash) {
              return Response.json({ detail: "Nonce mismatch" }, { status: 403 });
            }
            return Response.json({
              status: "OK",
              provider: "google",
              access_token: "st_relay_access_jwt_1",
              refresh_token: "st_relay_refresh_tok_1",
              user: { id: "pg-user-1", uid: rec.uid, email: rec.email, username: rec.username },
            });
          }
          if (body.poll_id) {
            const pollRec = cloudPolls.get(body.poll_id);
            if (!pollRec) return Response.json({ status: "expired" });
            if (pollRec.clientNonceHash !== actualHash) {
              cloudPolls.delete(body.poll_id);
              return Response.json({ detail: "Nonce mismatch" }, { status: 403 });
            }
            if (pollRec.status === "pending") return Response.json({ status: "pending" });
            cloudPolls.delete(body.poll_id);
            return Response.json({
              status: "OK",
              provider: "google",
              access_token: "st_relay_access_jwt_2",
              refresh_token: "st_relay_refresh_tok_2",
              user: {
                id: "pg-user-2",
                uid: pollRec.uid,
                email: pollRec.email,
                username: pollRec.username,
              },
            });
          }
          return new Response("Bad Request", { status: 400 });
        }

        if (u.pathname === "/api/profile/client-sync" && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>;
          syncedProfiles.push({
            auth: req.headers.get("authorization"),
            ...body,
          });
          return Response.json({ ok: true, uid: "st-synced-uid" });
        }

        return new Response("Not Found", { status: 404 });
      },
    });

    const savedMode = process.env.CRBN_AUTH_MODE;
    const savedApi = process.env.AGENTA_API_URL;
    const savedGoogleId = process.env.GOOGLE_OAUTH_CLIENT_ID;
    const savedGoogleSec = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    process.env.CRBN_AUTH_MODE = "agenta";
    process.env.AGENTA_API_URL = `http://127.0.0.1:${cloudServer.port}/api`;
    delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;

    const relaySvc = new AuthService(path.join(tempDir, "cloud-relay.sqlite"));
    try {
      // Path A: Dynamic random desktop port (54321) -> fixed cloud redirect URI -> instant cloud_ticket callback
      const desktopNonceA = "desktop_nonce_path_a_1234567890abcdef";
      const startedA = await relaySvc.startDesktopOAuthFlow({
        provider: "google",
        backendOrigin: "http://127.0.0.1:54321",
        clientNonce: desktopNonceA,
      });
      expect(observedProviderRedirectUri).toBe(
        "https://api.80degreeslabs.com/api/auth/desktop/callback/google"
      );
      const relayStateA = new URL(startedA.authorizeUrl).searchParams.get("state")!;
      const savedStateA = cloudStates.get(relayStateA)!;
      expect(savedStateA.localCallbackUrl).toBe(
        "http://127.0.0.1:54321/api/auth/oauth/google/callback"
      );

      // Simulate Cloud Agenta finishing IdP exchange and redirecting with single-use cloud_ticket
      const ticketA = `cloud_ticket_${crypto.randomUUID()}`;
      cloudTickets.set(ticketA, {
        clientNonceHash: savedStateA.clientNonceHash,
        pollId: savedStateA.pollId,
        email: "customer-a@80degreeslabs.com",
        uid: "st-uid-customer-a",
        username: "Customer A",
      });

      await relaySvc.completeOAuthCallback({
        provider: "google",
        code: null,
        cloudTicket: ticketA,
        state: savedStateA.localState || null,
        browserBindingCookie: undefined,
        backendOrigin: "http://127.0.0.1:54321",
      });

      const polledA = await relaySvc.pollDesktopOAuthResultAsync(startedA.pollToken, desktopNonceA);
      expect(polledA.status).toBe("OK");
      if (polledA.status === "OK") {
        expect(polledA.session.user.email).toBe("customer-a@80degreeslabs.com");
        expect(polledA.session.user.name).toBe("Customer A");
        expect(polledA.session.agentaAccessToken).toBe("st_relay_access_jwt_1");
        expect(polledA.session.agentaRefreshToken).toBe("st_relay_refresh_tok_1");
      }

      // Path B: Browser blocks loopback redirect -> desktop-poll seamlessly redeems via cloud poll_id!
      const desktopNonceB = "desktop_nonce_path_b_1234567890abcdef";
      const startedB = await relaySvc.startDesktopOAuthFlow({
        provider: "google",
        backendOrigin: "http://127.0.0.1:59999",
        clientNonce: desktopNonceB,
      });
      const relayStateB = new URL(startedB.authorizeUrl).searchParams.get("state")!;
      const savedStateB = cloudStates.get(relayStateB)!;

      const pendingPollB = await relaySvc.pollDesktopOAuthResultAsync(
        startedB.pollToken,
        desktopNonceB
      );
      expect(pendingPollB.status).toBe("pending");

      // Wrong renderer nonce MUST fail with 403 before touching cloud result
      await expect(
        relaySvc.pollDesktopOAuthResultAsync(startedB.pollToken, "wrong_renderer_nonce_0000000000")
      ).rejects.toMatchObject({ status: 403, code: "mismatched_client_nonce" });

      // Cloud callback finishes without redirecting to loopback
      cloudPolls.set(savedStateB.pollId, {
        status: "OK",
        clientNonceHash: savedStateB.clientNonceHash,
        email: "customer-b@80degreeslabs.com",
        uid: "st-uid-customer-b",
        username: "Customer B",
      });

      const completedPollB = await relaySvc.pollDesktopOAuthResultAsync(
        startedB.pollToken,
        desktopNonceB
      );
      expect(completedPollB.status).toBe("OK");
      if (completedPollB.status === "OK") {
        expect(completedPollB.session.user.email).toBe("customer-b@80degreeslabs.com");
        expect(completedPollB.session.agentaRefreshToken).toBe("st_relay_refresh_tok_2");
      }

      // Wait briefly for fire-and-forget /profile/client-sync
      await Bun.sleep(60);
      expect(syncedProfiles.length).toBeGreaterThanOrEqual(2);
      expect(syncedProfiles[0]?.provider).toBe("google");
      expect(typeof syncedProfiles[0]?.device_id).toBe("string");
      expect(typeof syncedProfiles[0]?.os).toBe("string");
    } finally {
      relaySvc.close();
      cloudServer.stop(true);
      if (savedMode === undefined) delete process.env.CRBN_AUTH_MODE;
      else process.env.CRBN_AUTH_MODE = savedMode;
      if (savedApi === undefined) delete process.env.AGENTA_API_URL;
      else process.env.AGENTA_API_URL = savedApi;
      if (savedGoogleId === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_ID;
      else process.env.GOOGLE_OAUTH_CLIENT_ID = savedGoogleId;
      if (savedGoogleSec === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
      else process.env.GOOGLE_OAUTH_CLIENT_SECRET = savedGoogleSec;
    }
  });

  it("14. persists st-refresh-token, auto-rotates expiring SuperTokens JWTs, and mints user-scoped /keys/ with zero admin key in prod", async () => {
    const makeJwtWithExp = (sub: string, expOffsetSec: number): string => {
      const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
      const payload = Buffer.from(
        JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + expOffsetSec })
      ).toString("base64url");
      return `${header}.${payload}.sig`;
    };

    const soonExpiringJwt = makeJwtWithExp("st-prod-user-77", 90); // <5m left -> triggers refresh
    const freshRotatedJwt = makeJwtWithExp("st-prod-user-77", 3600); // 1h fresh
    let refreshEndpointCalls = 0;
    let userKeyMintAuthHeader = "";

    const prodMockServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/api/auth/signin" && req.method === "POST") {
          return new Response(
            JSON.stringify({ status: "OK", user: { id: "st-prod-user-77" } }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "st-access-token": soonExpiringJwt,
                "st-refresh-token": "st_refresh_initial_77",
              },
            }
          );
        }
        if (u.pathname === "/api/auth/session/refresh" && req.method === "POST") {
          if (req.headers.get("authorization") !== "Bearer st_refresh_initial_77") {
            return new Response("Invalid refresh token", { status: 401 });
          }
          refreshEndpointCalls++;
          return new Response(JSON.stringify({ status: "OK" }), {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "st-access-token": freshRotatedJwt,
              "st-refresh-token": "st_refresh_rotated_78",
            },
          });
        }
        if (u.pathname === "/api/keys/" && req.method === "POST") {
          userKeyMintAuthHeader = req.headers.get("authorization") || "";
          return Response.json("abcd1234.user_minted_project_secret_999");
        }
        if (u.pathname === "/api/profile/client-sync" && req.method === "POST") {
          return Response.json({ ok: true, uid: "st-prod-user-77" });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const savedMode = process.env.CRBN_AUTH_MODE;
    const savedApi = process.env.AGENTA_API_URL;
    const savedAdminKey = process.env.AGENTA_AUTH_KEY;
    process.env.CRBN_AUTH_MODE = "agenta";
    process.env.AGENTA_API_URL = `http://127.0.0.1:${prodMockServer.port}/api`;
    delete process.env.AGENTA_AUTH_KEY;

    const prodSvc = new AuthService(path.join(tempDir, "prod-refresh.sqlite"));
    const testProjId = "019d61d8-b45d-76e3-b97d-777777777777";
    try {
      // 1. In production ("agenta" mode) without AGENTA_AUTH_KEY, admin key MUST be empty (never dev fallback)
      expect(resolveEffectiveAgentaAdminKey("https://api.80degreeslabs.com/api")).toBe("");

      // 2. Sign in captures both st-access-token and st-refresh-token
      const signedIn = await prodSvc.signInWithPassword({
        email: "paid-user@80degreeslabs.com",
        password: "PaidPassword#2026",
      });
      expect(signedIn.session.agentaAccessToken).toBe(soonExpiringJwt);
      expect(signedIn.session.agentaRefreshToken).toBe("st_refresh_initial_77");

      // 3. Auto-refresh rotates the near-expiry JWT and persists rotated tokens in SQLite
      const refreshed = await prodSvc.refreshSessionTokenAsync(signedIn.rawToken);
      expect(refreshEndpointCalls).toBe(1);
      expect(refreshed?.agentaAccessToken).toBe(freshRotatedJwt);
      expect(refreshed?.agentaRefreshToken).toBe("st_refresh_rotated_78");

      const reloaded = prodSvc.verifySessionToken(signedIn.rawToken);
      expect(reloaded?.agentaAccessToken).toBe(freshRotatedJwt);
      expect(reloaded?.agentaRefreshToken).toBe("st_refresh_rotated_78");

      // Second call while token has ~60m remaining makes 0 extra refresh calls
      await prodSvc.ensureFreshAgentaToken(reloaded!);
      expect(refreshEndpointCalls).toBe(1);

      // 4. Provisioner mints project-scoped ApiKey via user-facing POST /keys/ using Bearer JWT (zero admin key!)
      agentaProvisioner.evictProjectCaches(testProjId);
      const projAuthHeader = await agentaProvisioner.resolveProjectAuthHeader(testProjId, {
        accessToken: reloaded!.agentaAccessToken!,
      });
      expect(userKeyMintAuthHeader).toBe(`Bearer ${freshRotatedJwt}`);
      expect(projAuthHeader).toBe("ApiKey abcd1234.user_minted_project_secret_999");
    } finally {
      agentaProvisioner.evictProjectCaches(testProjId);
      prodSvc.close();
      prodMockServer.stop(true);
      if (savedMode === undefined) delete process.env.CRBN_AUTH_MODE;
      else process.env.CRBN_AUTH_MODE = savedMode;
      if (savedApi === undefined) delete process.env.AGENTA_API_URL;
      else process.env.AGENTA_API_URL = savedApi;
      if (savedAdminKey === undefined) delete process.env.AGENTA_AUTH_KEY;
      else process.env.AGENTA_AUTH_KEY = savedAdminKey;
    }
  });

  it("15. recovers orphaned telemetry_queue.jsonl.*.tmp files on startup so sign-in $identify events are never lost", async () => {
    const receivedBatches: Array<{ device_id: string; events: Array<{ event: string }> }> = [];
    const telemetryServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as {
          device_id: string;
          events: Array<{ event: string }>;
        };
        receivedBatches.push(body);
        return Response.json({ ok: true, count: body.events.length });
      },
    });

    const isolatedHome = fs.mkdtempSync(path.join(tempDir, "telemetry-home-"));
    const dotDir = path.join(isolatedHome, ".80degrees");
    fs.mkdirSync(dotDir, { recursive: true });
    const orphanTmp = path.join(dotDir, "telemetry_queue.jsonl.1700000000000.ab12cd.tmp");
    fs.writeFileSync(
      orphanTmp,
      `${JSON.stringify({
        event: "$identify",
        properties: { distinct_id: "recovered@80degreeslabs.com" },
        timestamp: 1700000000000,
      })}\n`,
      "utf8"
    );

    try {
      const svc = new TelemetryService({
        configDir: dotDir,
        endpoint: `http://127.0.0.1:${telemetryServer.port}/api/v1/telemetry`,
        enabled: true,
      });
      expect(fs.existsSync(orphanTmp)).toBe(false);
      await svc.flush();
      expect(receivedBatches.length).toBe(1);
      expect(receivedBatches[0]?.events[0]?.event).toBe("$identify");
    } finally {
      telemetryServer.stop(true);
    }
  });
});
