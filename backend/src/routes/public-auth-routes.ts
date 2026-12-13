import {
  AuthHttpError,
  enforceOriginSafety,
  OAUTH_BIND_COOKIE_NAME,
  parseCookies,
  timingSafeStringEqual,
  validateOAuthRedirectOrigin,
} from "../auth-service";
import type { BackendRouteContext, ServerRequestIpSource } from "./types";

export async function handlePublicAndAuthRoutes(params: {
  req: Request;
  url: URL;
  srv: ServerRequestIpSource;
  isSecure: boolean;
  backendOrigin: string;
  ctx: BackendRouteContext;
}): Promise<Response | null> {
  const { req, url, srv, isSecure, backendOrigin, ctx } = params;
  const { authService, authSessionSockets, isAuthEnforced, resolveClientIp } = ctx;

  if (url.pathname === "/healthz" || url.pathname === "/api/healthz") {
    return Response.json({
      status: "ok",
      port: srv.port,
    });
  }

  if (url.pathname === "/api/auth/config" && req.method === "GET") {
    return Response.json({
      authRequired: isAuthEnforced(),
      providers: authService.getPublicAuthConfig(backendOrigin),
    });
  }

  if (url.pathname === "/api/auth/session" && req.method === "GET") {
    const { token, via } = authService.extractRawTokenFromRequest(req);
    const verified = token ? authService.verifySessionToken(token) : null;
    if (!verified) {
      return Response.json(
        {
          authenticated: false,
          authRequired: isAuthEnforced(),
        },
        {
          headers:
            via === "cookie"
              ? {
                  "Set-Cookie": authService.buildClearSessionCookieHeader(isSecure),
                  "Cache-Control": "no-store",
                }
              : { "Cache-Control": "no-store" },
        }
      );
    }
    return Response.json(
      {
        authenticated: true,
        authRequired: isAuthEnforced(),
        user: verified.user,
        sessionToken: token,
        csrfToken: verified.csrfToken,
        expiresAt: verified.expiresAt,
      },
      {
        headers: token
          ? {
              "Set-Cookie": authService.buildSessionCookieHeader(token, isSecure),
              "Cache-Control": "no-store",
            }
          : { "Cache-Control": "no-store" },
      }
    );
  }

  if (url.pathname === "/api/auth/refresh" && req.method === "POST") {
    enforceOriginSafety(req, false);
    const { token, via } = authService.extractRawTokenFromRequest(req);
    if (!token) {
      throw new AuthHttpError(401, "Authentication required.", "unauthenticated");
    }
    const refreshed = await authService.refreshSessionTokenAsync(token);
    if (!refreshed) {
      throw new AuthHttpError(
        401,
        "Session expired or invalid. Please sign in again.",
        "invalid_session"
      );
    }
    if (via === "cookie") {
      const csrfHeader = req.headers.get("x-csrf-token") || "";
      if (!timingSafeStringEqual(csrfHeader, refreshed.csrfToken)) {
        throw new AuthHttpError(403, "Invalid CSRF token.", "csrf_invalid");
      }
    }
    return Response.json(
      {
        authenticated: true,
        user: refreshed.user,
        sessionToken: token,
        csrfToken: refreshed.csrfToken,
        expiresAt: refreshed.expiresAt,
      },
      {
        headers: {
          "Set-Cookie": authService.buildSessionCookieHeader(token, isSecure),
          "Cache-Control": "no-store",
        },
      }
    );
  }

  if (url.pathname === "/api/auth/signup" && req.method === "POST") {
    enforceOriginSafety(req, false);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      throw new AuthHttpError(400, "Invalid JSON request body.", "invalid_body");
    }
    const { token: priorToken } = authService.extractRawTokenFromRequest(req);
    const created = await authService.signUpWithPassword({
      email: body.email,
      password: body.password,
      name: body.name,
      ip: resolveClientIp(req, srv),
      userAgent: req.headers.get("user-agent") || undefined,
      priorSessionToken: priorToken,
    });
    return Response.json(
      {
        status: "OK",
        user: created.session.user,
        sessionToken: created.rawToken,
        csrfToken: created.csrfToken,
        expiresAt: created.session.expiresAt,
      },
      {
        headers: {
          "Set-Cookie": authService.buildSessionCookieHeader(created.rawToken, isSecure),
          "Cache-Control": "no-store",
        },
      }
    );
  }

  if (url.pathname === "/api/auth/signin" && req.method === "POST") {
    enforceOriginSafety(req, false);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      throw new AuthHttpError(400, "Invalid JSON request body.", "invalid_body");
    }
    const { token: priorToken } = authService.extractRawTokenFromRequest(req);
    const signedIn = await authService.signInWithPassword({
      email: body.email,
      password: body.password,
      ip: resolveClientIp(req, srv),
      userAgent: req.headers.get("user-agent") || undefined,
      priorSessionToken: priorToken,
    });
    return Response.json(
      {
        status: "OK",
        user: signedIn.session.user,
        sessionToken: signedIn.rawToken,
        csrfToken: signedIn.csrfToken,
        expiresAt: signedIn.session.expiresAt,
      },
      {
        headers: {
          "Set-Cookie": authService.buildSessionCookieHeader(signedIn.rawToken, isSecure),
          "Cache-Control": "no-store",
        },
      }
    );
  }

  if (url.pathname === "/api/auth/signout" && req.method === "POST") {
    enforceOriginSafety(req, false);
    const { token, via } = authService.extractRawTokenFromRequest(req);
    if (token && via === "cookie") {
      const verified = authService.verifySessionToken(token);
      const csrfHeader = req.headers.get("x-csrf-token") || "";
      if (verified && !timingSafeStringEqual(csrfHeader, verified.csrfToken)) {
        throw new AuthHttpError(403, "Invalid CSRF token.", "csrf_invalid");
      }
    }
    const revokedSessionId = authService.revokeSessionToken(token);
    if (revokedSessionId) {
      const liveWsSet = authSessionSockets.get(revokedSessionId);
      if (liveWsSet) {
        for (const sock of liveWsSet) {
          try {
            sock.close();
          } catch {}
        }
        authSessionSockets.delete(revokedSessionId);
      }
    }
    return Response.json(
      { status: "OK" },
      {
        headers: {
          "Set-Cookie": authService.buildClearSessionCookieHeader(isSecure),
          "Cache-Control": "no-store",
        },
      }
    );
  }

  if (url.pathname === "/api/auth/ws-ticket" && req.method === "POST") {
    const verified = authService.authenticateHttpRequest(req);
    const ticket = authService.issueWebSocketTicket(verified.sessionId);
    return Response.json({ ticket }, { headers: { "Cache-Control": "no-store" } });
  }

  if (url.pathname === "/api/auth/oauth/exchange" && req.method === "POST") {
    enforceOriginSafety(req, false);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const exchanged = authService.exchangeOAuthCode(body?.code, body?.clientNonce);
    return Response.json(
      {
        status: "OK",
        user: exchanged.session.user,
        sessionToken: exchanged.rawToken,
        csrfToken: exchanged.csrfToken,
        expiresAt: exchanged.session.expiresAt,
      },
      {
        headers: {
          "Set-Cookie": authService.buildSessionCookieHeader(exchanged.rawToken, isSecure),
          "Cache-Control": "no-store",
        },
      }
    );
  }

  const desktopStartMatch = url.pathname.match(
    /^\/api\/auth\/oauth\/(google|github)\/desktop-start$/
  );
  if (desktopStartMatch && req.method === "POST") {
    enforceOriginSafety(req, false);
    const provider = desktopStartMatch[1] as "google" | "github";
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const started = await authService.startDesktopOAuthFlow({
      provider,
      backendOrigin,
      clientNonce: typeof body?.clientNonce === "string" ? body.clientNonce : "",
    });
    return Response.json(started, { headers: { "Cache-Control": "no-store" } });
  }

  if (url.pathname === "/api/auth/oauth/desktop-poll" && req.method === "POST") {
    enforceOriginSafety(req, false);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const polled = await authService.pollDesktopOAuthResultAsync(body?.pollToken, body?.clientNonce);
    if (polled.status !== "OK") {
      return Response.json({ status: polled.status }, { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(
      {
        status: "OK",
        user: polled.session.user,
        sessionToken: polled.rawToken,
        csrfToken: polled.csrfToken,
        expiresAt: polled.session.expiresAt,
      },
      {
        headers: {
          "Set-Cookie": authService.buildSessionCookieHeader(polled.rawToken, isSecure),
          "Cache-Control": "no-store",
        },
      }
    );
  }

  const oauthStartMatch = url.pathname.match(/^\/api\/auth\/oauth\/(google|github)\/start$/);
  if (oauthStartMatch && req.method === "GET") {
    const provider = oauthStartMatch[1] as "google" | "github";
    const redirectOrigin = validateOAuthRedirectOrigin(
      url.searchParams.get("redirect_origin"),
      url
    );
    const started = await authService.startOAuthFlow({
      provider,
      backendOrigin,
      redirectOrigin,
      clientNonce: url.searchParams.get("client_nonce"),
    });
    const bindCookie = authService.buildOAuthBindCookieHeader(
      started.browserBindingCookieValue,
      isSecure
    );
    if (url.searchParams.get("format") === "json") {
      return Response.json(
        { authorizeUrl: started.authorizeUrl },
        {
          headers: {
            "Set-Cookie": bindCookie,
            "Cache-Control": "no-store",
          },
        }
      );
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: started.authorizeUrl,
        "Set-Cookie": bindCookie,
        "Cache-Control": "no-store",
      },
    });
  }

  const oauthCallbackMatch = url.pathname.match(
    /^\/api\/auth\/oauth\/(google|github)\/callback$/
  );
  if (oauthCallbackMatch && req.method === "GET") {
    const provider = oauthCallbackMatch[1] as "google" | "github";
    const cookies = parseCookies(req.headers.get("cookie"));
    const { token: priorToken } = authService.extractRawTokenFromRequest(req);
    try {
      const completed = await authService.completeOAuthCallback({
        provider,
        code: url.searchParams.get("code"),
        cloudTicket: url.searchParams.get("cloud_ticket"),
        state: url.searchParams.get("state"),
        providerError: url.searchParams.get("error"),
        browserBindingCookie: cookies[OAUTH_BIND_COOKIE_NAME],
        backendOrigin,
        ip: resolveClientIp(req, srv),
        userAgent: req.headers.get("user-agent") || undefined,
        priorSessionToken: priorToken,
      });
      if (completed.isDesktopFlow) {
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>80degrees — Signed In</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf8f2;color:#22251e;font-family:-apple-system,BlinkMacSystemFont,sans-serif}.card{max-width:380px;padding:32px;border-radius:20px;background:#eae6dc;text-align:center}h1{margin:0 0 8px;font-size:22px;font-weight:600}p{margin:0;font-size:14px;color:#4c5243;line-height:1.5}</style></head><body><div class="card"><h1>Signed in to 80degrees</h1><p>Authentication succeeded. You can close this browser tab and return to the 80degrees desktop app.</p></div></body></html>`;
        return new Response(html, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
          },
        });
      }
      const redirectTarget = new URL(completed.redirectOrigin);
      redirectTarget.searchParams.set("auth_code", completed.oneTimeExchangeCode);
      const resHeaders = new Headers();
      resHeaders.set("Location", redirectTarget.toString());
      resHeaders.set("Cache-Control", "no-store");
      resHeaders.append(
        "Set-Cookie",
        authService.buildSessionCookieHeader(completed.rawSessionToken, isSecure)
      );
      resHeaders.append("Set-Cookie", authService.buildClearOAuthBindCookieHeader(isSecure));
      return new Response(null, { status: 302, headers: resHeaders });
    } catch (err) {
      if (!cookies[OAUTH_BIND_COOKIE_NAME]) {
        const msg = err instanceof Error ? err.message : "OAuth sign-in failed.";
        const safeMsg = msg.replace(
          /[&<>"']/g,
          (c) =>
            ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] || c
        );
        const errHtml = `<!doctype html><html><head><meta charset="utf-8"><title>80degrees — Sign-In Failed</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf8f2;color:#22251e;font-family:-apple-system,BlinkMacSystemFont,sans-serif}.card{max-width:400px;padding:32px;border-radius:20px;background:#eae6dc;text-align:center}h1{margin:0 0 8px;font-size:20px;color:#b91c1c}p{margin:0;font-size:14px;color:#4c5243;line-height:1.5}</style></head><body><div class="card"><h1>Sign-in could not be completed</h1><p>${safeMsg}</p></div></body></html>`;
        return new Response(errHtml, {
          status: 400,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
          },
        });
      }
      const fallbackOrigin = validateOAuthRedirectOrigin(null, url);
      const redirectErrTarget = new URL(fallbackOrigin);
      const errCode = err instanceof AuthHttpError ? err.code : "oauth_failed";
      redirectErrTarget.searchParams.set("auth_error", errCode);
      const resHeaders = new Headers();
      resHeaders.set("Location", redirectErrTarget.toString());
      resHeaders.set("Cache-Control", "no-store");
      resHeaders.append("Set-Cookie", authService.buildClearOAuthBindCookieHeader(isSecure));
      return new Response(null, { status: 302, headers: resHeaders });
    }
  }

  return null;
}
