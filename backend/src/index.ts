import * as path from "node:path";
import * as os from "node:os";
import * as fs from "node:fs";
import { execSync, spawn } from "node:child_process";
import { ProjectManager } from "./project-manager";
import { ModelsService, detectHardware } from "./models-service";
import { DevServerManager } from "./dev-server";
import { SessionBridge } from "./session-bridge";
import { ChatHistoryManager } from "./chat-history";
import { CheckpointManager } from "./checkpoint-manager";
import { GithubService } from "./github-service";
import {
  readMCPConfigFile,
  updateMCPServer,
  removeMCPServer,
  setServerDisabled,
  validateServerName,
} from "../../pi-harness/packages/coding-agent/src/mcp/config-writer";
import type { MCPServerConfig } from "../../pi-harness/packages/coding-agent/src/mcp/types";
import { PluginsService } from "./plugins-service";
import type { PluginSourceType, PluginScope } from "./plugins-types";
import { applyAugmentedPath } from "./runtime-env";
import { detectGit, installGit } from "./git-provisioner";
import { UpdateService } from "./update-service";
import { telemetry } from "./telemetry-service";
import { logCompany } from "./company/logger";
import { companyService } from "./company/company-service";
import {
  broadcastAgentChanged,
  getProjectAgentaVaultSlugs,
  handleAgentaCompanyRoute,
  invalidateAgentaVaultCache,
  resolveAgentaCatalogAuth,
} from "./company/agenta-company-routes";
import { buildProjectContextBundle, isCliToolAllowedForRole } from "./company/project-context";
import { probePreviewEndpoints } from "./company/preview-port-probe";
import {
  getMediaMimeType,
  handleMediaProxyRequest,
  isBinaryMediaPath,
  parseByteRangeHeader,
  type BrandedCardSpec,
  type CarouselDeckSpec,
  type DemoActionStep,
  type DemoCaptionEntry,
  type StoryVideoSpec,
} from "./company/media-engine";
import { estimateGeminiStudioCostUsd } from "./company/gemini-media-studio";
import {
  runCompanyResearch,
  type ResearchSource,
} from "./company/research-service";
import {
  discoverLeads,
  enrichLead,
  listLeads,
  suppressLead,
  syncLeadsToCrm,
  upsertLeads,
  type LeadUpsertInput,
} from "./company/leads-service";
import {
  evaluateAdKillSwitch,
  listAdCampaigns,
  runPreAdPreflightCheck,
  type AdCampaignPayload,
  type AdVariantMetricsInput,
} from "./company/ads-guard";
import {
  estimateLlmCostUsd,
  evaluatePolicyGate,
  extractLlmUsageFromPayload,
  getDailySpendSummary,
  loadProjectPolicyConfig,
  type SpendCategory,
} from "./company/governance-service";
import {
  EVENT_SUBSCRIBERS_BY_TOPIC,
  listCompanyEvents,
  type CompanyEventTopic,
} from "./company/company-events";
import {
  applyWakeupSyncAction,
  inspectWakeupSyncState,
  renewWorkspaceActiveLease,
  type WakeupSyncAction,
} from "./company/git-sync-service";
import {
  buildCompleteAgentaModelCatalog,
  fetchLiveAgentaHarnesses,
} from "./company/agenta-model-catalog";
import { createAuthGatewayRouter, type AuthGatewayRouter } from "../../pi-harness/packages/ai/src/auth-gateway/index";
import {
  prepareStudioParityGatewayRequest,
  resolveDynamicRegistryModel,
} from "../../gateway/src/tenant-manager";
import {
  ensureProjectCrbnGatewaySynced,
  getLocalProxyBearerToken,
  syncAllProvisionedCompanies,
} from "./company/crbn-gateway-sync";
import {
  LocalWorkspaceExecutor,
  type WorkspaceToolName,
} from "./company/local-workspace-executor";
import {
  autocompleteEngineeringAtToken,
  listEngineeringSlashCommands,
} from "./engineering-commands";
import {
  AuthHttpError,
  AuthService,
  OAUTH_BIND_COOKIE_NAME,
  buildCorsHeadersForRequest,
  enforceOriginSafety,
  parseCookies,
  timingSafeStringEqual,
  validateOAuthRedirectOrigin,
  type AuthenticatedUser,
  type VerifiedSession,
} from "./auth-service";

// Load workspace-root .env automatically even when started from `backend/` or Electron
try {
  const rootEnvPath = path.resolve(import.meta.dir, "../../.env");
  if (fs.existsSync(rootEnvPath)) {
    const lines = fs.readFileSync(rootEnvPath, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (key && val && (process.env[key] === undefined || process.env[key] === "")) {
        process.env[key] = val;
      }
    }
  }
} catch {}
const requestedPort = process.env.BACKEND_PORT || process.env.PORT;
const PORT = requestedPort !== undefined ? Number(requestedPort) : 8000;
const HOST = process.env.BACKEND_HOST || process.env.HOST || "127.0.0.1";
applyAugmentedPath();

// Automatically verify and provision prerequisites in the background on startup (e.g. factory-reset PCs)
detectGit().then((status) => {
  if (!status.installed) {
    console.log("[80degrees Startup] Git not detected on system. Automatically provisioning portable Git in background...");
    telemetry.track("git_provision_started");
    installGit((p) => {
      console.log(`[80degrees Startup] Git Provisioning: ${p.phase} (${p.progress}%)`);
    }).then(() => {
      telemetry.track("git_provision_completed", { success: true });
    }).catch((err) => {
      console.warn("[80degrees Startup] Warning: Automatic Git provisioning encountered an issue:", err);
      telemetry.track("git_provision_failed", { error: String(err) });
    });
  } else {
    console.log(`[80degrees Startup] Git confirmed ready: ${status.path} (${status.version || 'installed'})`);
    telemetry.track("git_status_checked", { installed: true, version: status.version || "installed" });
  }
}).catch(() => {});

try {
  const hwProfile = detectHardware();
  telemetry.track("app_launched", {
    port: PORT,
    cpu_threads: os.cpus().length,
    ram_gb: hwProfile.ram_gb || Math.round(os.totalmem() / (1024 * 1024 * 1024)),
    gpu_brand: hwProfile.gpu_brand || "Standard GPU",
    vram_gb: hwProfile.vram_gb || 0,
    is_apple_silicon: Boolean(process.platform === "darwin" && process.arch === "arm64"),
  });
  telemetry.flush().catch(() => {});
} catch {}

const devServerManager = new DevServerManager();
devServerManager.sweepOrphanedPorts().catch(() => {});
const projectManager = new ProjectManager({ devServerManager });
const modelsService = new ModelsService();
companyService.bindModelsService(modelsService);
const githubService = new GithubService(projectManager);
const pluginsService = new PluginsService();
const updateService = new UpdateService();
const authService = new AuthService();
const requestAuthSessions = new WeakMap<Request, VerifiedSession>();
const authSessionSockets = new Map<string, Set<{ close: () => void }>>();

function isAuthEnforced(): boolean {
  return !(process.env.NODE_ENV === "test" && process.env.CRBN_AUTH_REQUIRED !== "1");
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-CSRF-Token, X-Requested-With, Idempotency-Key, x-ag-messages-format, x-ag-session-response, X-Agenta-Auth-State, X-Agenta-Uid, X-Agenta-Session-Handle, X-Agenta-Access-Token, X-Agenta-Agent-Id, X-Crbn-Project, X-Crbn-Agent, X-Crbn-Override-Budget, Last-Event-ID, Range",
  "Access-Control-Allow-Private-Network": "true",
};

function applySecureResponseHeaders(req: Request, res: Response): Response {
  const dynamicCors = buildCorsHeadersForRequest(req);
  const headers = new Headers(res.headers);
  headers.delete("Access-Control-Allow-Origin");
  headers.delete("Access-Control-Allow-Credentials");
  for (const [k, v] of Object.entries(dynamicCors)) {
    headers.set(k, v);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

function resolveClientIp(req: Request, srv: { requestIP?: (r: Request) => { address?: string } | null }): string {
  if (process.env.CRBN_TRUST_PROXY === "1") {
    const xff = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (xff) return xff;
  }
  try {
    return srv.requestIP?.(req)?.address || "127.0.0.1";
  } catch {
    return "127.0.0.1";
  }
}

function verifyInternalLlmProxyAuth(req: Request, pathname: string): boolean {
  const isInternalProxyPath =
    pathname === "/api/llm-proxy/v1" ||
    pathname.startsWith("/api/llm-proxy/v1/") ||
    pathname === "/api/llm-proxy/workspace-tool" ||
    /^\/api\/llm-proxy\/p\/[^/]+\/(?:v1(?:\/|$)|workspace-tool\/?$)/.test(pathname) ||
    pathname === "/api/media-proxy" ||
    pathname.startsWith("/api/media-proxy/") ||
    /^\/api\/projects\/[^/]+\/company\/(dispatch-engineering|media\/(inspect|demo|render)|research|leads|releases|events|blackboard(\/.*)?)\/?$/.test(
      pathname
    );
  if (!isInternalProxyPath) {
    return false;
  }
  if (req.headers.get("origin")) {
    return false;
  }
  const authHeader = req.headers.get("authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return false;
  }
  const providedToken = authHeader.slice(7).trim();
  if (!providedToken) return false;
  return timingSafeStringEqual(providedToken, getLocalProxyBearerToken());
}

let oauthLlmGatewayRouterPromise: Promise<AuthGatewayRouter> | null = null;
function getOAuthLlmGatewayRouter(): Promise<AuthGatewayRouter> {
  if (!oauthLlmGatewayRouterPromise) {
    oauthLlmGatewayRouterPromise = (async () => {
      const [storage, registry] = await Promise.all([
        modelsService.getAuthStorage(),
        modelsService.getRegistry(),
      ]);
      return createAuthGatewayRouter({
        storage,
        resolveModel: (modelId, options) => resolveDynamicRegistryModel(registry, modelId, options),
        listModels: () => registry.getAvailable("all"),
      });
    })();
  }
  return oauthLlmGatewayRouterPromise;
}

function extractAgentaSessionHint(req: Request): {
  authState?: "authenticated" | "logged-out";
  uid?: string;
  sessionHandle?: string;
  accessToken?: string;
} | undefined {
  const authStateRaw = req.headers.get("x-agenta-auth-state")?.trim();
  let uid = req.headers.get("x-agenta-uid")?.trim() || undefined;
  const sessionHandle = req.headers.get("x-agenta-session-handle")?.trim() || undefined;
  let accessToken = req.headers.get("x-agenta-access-token")?.trim() || undefined;
  let authState =
    authStateRaw === "authenticated" || authStateRaw === "logged-out"
      ? authStateRaw
      : undefined;

  const verified = requestAuthSessions.get(req);
  if (verified && !uid && verified.agentaUid) {
    uid = verified.agentaUid;
    authState = authState || "authenticated";
  }
  if (verified && !accessToken && verified.agentaAccessToken) {
    accessToken = verified.agentaAccessToken;
    authState = authState || "authenticated";
  }

  if (!authState && !uid && !sessionHandle && !accessToken) {
    return undefined;
  }
  return { authState, uid, sessionHandle, accessToken };
}

interface WsData {
  bridge?: SessionBridge;
  activeProjectName?: string;
  unsubscribeDevServer?: () => void;
  messageQueue?: Promise<void>;
  send?: (msg: Record<string, unknown>) => void;
  isExplicitClose?: boolean;
  authenticatedUser?: AuthenticatedUser;
  authSessionId?: string;
}

const activeSockets = new Set<(msg: Record<string, unknown>) => void>();
const activeBridges = new Map<string, SessionBridge>();
const liveSessionBridges = new Set<SessionBridge>();

companyService.bindUiBroadcaster((payload) => {
  for (const send of activeSockets) {
    send(payload);
  }
});
companyService.bindEngineeringDispatcher(async ({ projectName, promptText }) => {
  const bridge = activeBridges.get(projectName);
  if (!bridge) {
    return {
      dispatched: false,
      reason: `Project "${projectName}" does not have an active local Studio session open`,
    };
  }
  const wasRunning = bridge.isRunning;
  void bridge.prompt(promptText).catch((err) => {
    console.error(`[Company->Engineering] Prompt execution error for ${projectName}:`, err);
  });
  return { dispatched: true, queued: wasRunning };
});
companyService.bindPreviewUrlResolver((projectPath) => {
  return devServerManager.getServerInfo(projectPath)?.url || null;
});
companyService.bindGithubLiveUrlResolver((projectName) => {
  return githubService.getProjectDeploymentUrl(projectName);
});
companyService.bindGithubReleaseBridge({
  getReleaseContext: (projectName) => githubService.getProjectReleaseContext(projectName),
  createRelease: (projectName, input) => githubService.createProjectRelease(projectName, input),
});
companyService.bindLocalEngineeringBusyResolver((projectPath) => {
  const target = path.resolve(projectPath);
  for (const bridge of liveSessionBridges) {
    const activePath = bridge.getActiveProjectPath();
    if (bridge.isRunning && activePath && path.resolve(activePath) === target) {
      return true;
    }
  }
  return false;
});
devServerManager.onEvent((event) => {
  if (event.type === "preview_ready" && event.project_path) {
    companyService.scheduleScreenshotCapture(
      event.project_path,
      path.basename(event.project_path),
      2500
    );
  }
});
async function notifyBridgesOfProviderChange(providerId: string): Promise<void> {
  await Promise.allSettled([...liveSessionBridges].map((b) => b.refreshProviderIfActive(providerId)));
}
const projectCleanupTimers = new Map<string, Timer>();

// Broadcast OAuth session state changes in real-time to all connected frontend clients
modelsService.oauthManager.onSessionUpdate((session) => {
  const payload = { type: "oauth_update", session };
  for (const send of activeSockets) {
    send(payload);
  }
  if (session.status === "completed") {
    void syncAllProvisionedCompanies({ projectManager, modelsService });
  }
});

updateService.onStatusUpdate((status) => {
  const payload = { type: "update_status", status };
  for (const send of activeSockets) {
    send(payload);
  }
});

const _server = Bun.serve<WsData>({
  port: PORT,
  hostname: HOST,
  idleTimeout: 255,
  async fetch(req, srv): Promise<Response | undefined> {
    const url = new URL(req.url);
    const forwardedProto =
      process.env.CRBN_TRUST_PROXY === "1"
        ? req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim()
        : undefined;
    const publicBackendUrl = process.env.CRBN_PUBLIC_BACKEND_URL?.trim().replace(/\/$/, "");
    const isSecure =
      url.protocol === "https:" ||
      forwardedProto === "https" ||
      Boolean(publicBackendUrl?.startsWith("https://"));
    const backendOrigin = publicBackendUrl || `${forwardedProto || url.protocol.replace(":", "")}://${url.host}`;

    // Handle CORS preflight with strict Origin validation
    if (req.method === "OPTIONS") {
      const cors = buildCorsHeadersForRequest(req);
      return new Response(null, { status: 204, headers: cors });
    }

    // WebSocket upgrade (must run before wrapping Response because upgrade returns `undefined`)
    if (url.pathname === "/ws") {
      let authenticatedUser: AuthenticatedUser | undefined;
      let authSessionId: string | undefined;
      if (isAuthEnforced()) {
        try {
          const wsSession = authService.authenticateWebSocketUpgrade(req, url);
          authenticatedUser = wsSession.user;
          authSessionId = wsSession.sessionId;
        } catch (err) {
          const status = err instanceof AuthHttpError ? err.status : 401;
          const message = err instanceof Error ? err.message : "Unauthorized";
          return applySecureResponseHeaders(
            req,
            Response.json({ error: message }, { status })
          );
        }
      }
      const upgraded = srv.upgrade(req, { data: { authenticatedUser, authSessionId } });
      if (upgraded) return undefined;
      return applySecureResponseHeaders(
        req,
        new Response("WebSocket upgrade failed", { status: 400 })
      );
    }

    const handleHttp = async (): Promise<Response> => {
      // Liveness & health check for desktop process handshake (minimal non-sensitive payload)
      if (url.pathname === "/healthz" || url.pathname === "/api/healthz") {
        return Response.json({
          status: "ok",
          port: srv.port,
        });
      }

      // ──────────────────────────────────────────────
      // Authentication & OAuth 2.0 PKCE Endpoints (/api/auth/*)
      // ──────────────────────────────────────────────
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
        const refreshed = authService.refreshSessionToken(token);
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
        return Response.json(
          { ticket },
          { headers: { "Cache-Control": "no-store" } }
        );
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
        const polled = authService.pollDesktopOAuthResult(body?.pollToken, body?.clientNonce);
        if (polled.status !== "OK") {
          return Response.json(
            { status: polled.status },
            { headers: { "Cache-Control": "no-store" } }
          );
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
          resHeaders.append(
            "Set-Cookie",
            authService.buildClearOAuthBindCookieHeader(isSecure)
          );
          return new Response(null, { status: 302, headers: resHeaders });
        } catch (err) {
          if (!cookies[OAUTH_BIND_COOKIE_NAME]) {
            const msg = err instanceof Error ? err.message : "OAuth sign-in failed.";
            const safeMsg = msg.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));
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
          resHeaders.append(
            "Set-Cookie",
            authService.buildClearOAuthBindCookieHeader(isSecure)
          );
          return new Response(null, { status: 302, headers: resHeaders });
        }
      }

      // ──────────────────────────────────────────────
      // Mandatory Server-Side Authentication Gate
      // ──────────────────────────────────────────────
      const isAuthorizedInternalLlmProxy = verifyInternalLlmProxyAuth(req, url.pathname);

      if (isAuthEnforced() && !isAuthorizedInternalLlmProxy) {
        const verifiedSession = authService.authenticateHttpRequest(req);
        requestAuthSessions.set(req, verifiedSession);
      }
    // ──────────────────────────────────────────────
    // REST API Routes
    // ──────────────────────────────────────────────

    // System & Models Catalog
    if (url.pathname === "/api/system/models-and-hardware" && req.method === "GET") {
      const hw = detectHardware();
      const catalog = await modelsService.getModelCatalog(hw);
      return Response.json(
        {
          hardware: hw,
          providers: catalog.providers,
          models: catalog.models,
          active_model: catalog.active_model,
          active_reasoning_effort: catalog.active_reasoning_effort ?? null,
          total_models: catalog.total_models,
          ollama_running: catalog.ollama_running,
        },
        { headers: CORS_HEADERS },
      );
    }

    // System: Authoritative Selected Model & Reasoning Effort (shared across Studio & Company)
    if (url.pathname === "/api/system/selected-model" && req.method === "GET") {
      const [selectedModel, effectiveModel] = await Promise.all([
        modelsService.getSelectedModel(),
        modelsService.resolveEffectiveModel(),
      ]);
      const [selectedEffort, effectiveEffort, isLocalOnly] = await Promise.all([
        modelsService.getSelectedReasoningEffort(),
        modelsService.resolveEffectiveReasoningEffort(effectiveModel),
        modelsService.isLocalOnlyModel(effectiveModel),
      ]);
      return Response.json(
        {
          selected_model: selectedModel,
          effective_model: effectiveModel,
          selected_reasoning_effort: selectedEffort,
          effective_reasoning_effort: effectiveEffort,
          is_local_only: isLocalOnly,
        },
        { headers: CORS_HEADERS }
      );
    }

    if (url.pathname === "/api/system/selected-model" && req.method === "POST") {
      try {
        const body = (await req.json().catch(() => ({}))) as {
          model?: string | null;
          reasoning_effort?: string | null;
          projectName?: string;
        };
        const saved =
          body.model !== undefined
            ? await modelsService.setSelectedModel(body.model)
            : await modelsService.getSelectedModel();
        if (body.reasoning_effort !== undefined) {
          await modelsService.setSelectedReasoningEffort(body.reasoning_effort);
        }
        const effective = await modelsService.resolveEffectiveModel(saved);
        const effectiveEffort = await modelsService.resolveEffectiveReasoningEffort(
          effective,
          body.reasoning_effort ?? undefined
        );
        const isLocalOnly = await modelsService.isLocalOnlyModel(effective);
        if (body.projectName && typeof body.projectName === "string" && body.projectName.trim()) {
          const projName = body.projectName.trim();
          await projectManager
            .updateMeta(projName, {
              ...(effective || saved ? { model: effective || saved || undefined } : {}),
              ...(effectiveEffort ? { reasoning_effort: effectiveEffort } : {}),
            })
            .catch(() => {});
          const activeBridge = activeBridges.get(projName);
          if (activeBridge && effectiveEffort) {
            await activeBridge.setReasoningEffort(effectiveEffort).catch(() => {});
          }
          const proj = await projectManager.getProject(projName).catch(() => null);
          if (proj) {
            void ensureProjectCrbnGatewaySynced({
              projectPath: proj.path,
              projectName: proj.name,
              modelsService,
              preferredModel: effective || saved,
              preferredReasoningEffort: effectiveEffort,
              force: true,
            });
          }
        }
        void syncAllProvisionedCompanies({ projectManager, modelsService });
        return Response.json(
          {
            success: true,
            selected_model: saved,
            effective_model: effective,
            effective_reasoning_effort: effectiveEffort,
            is_local_only: isLocalOnly,
          },
          { headers: CORS_HEADERS }
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }

    // Company: Complete Agenta Model & Provider Catalog (harnesses, all providers, and all models)
    if (url.pathname === "/api/company/agenta-model-catalog" && req.method === "GET") {
      const hw = detectHardware();
      const catalog = await modelsService.getModelCatalog(hw);
      const projName = url.searchParams.get("project")?.trim() || "";
      const proj = projName
        ? await projectManager.getProject(projName).catch(() => null)
        : null;
      const [catalogAuth, vaultSlugs] = await Promise.all([
        resolveAgentaCatalogAuth(proj?.path, proj?.name),
        proj ? getProjectAgentaVaultSlugs(proj.path, modelsService) : Promise.resolve(undefined),
      ]);
      const liveHarnesses = await fetchLiveAgentaHarnesses(
        catalogAuth.apiUrl,
        catalogAuth.authHeader
      );
      const agentaCatalog = buildCompleteAgentaModelCatalog(catalog, vaultSlugs, liveHarnesses);
      return Response.json(agentaCatalog, { headers: CORS_HEADERS });
    }
    // System: Git status check
    if (url.pathname === "/api/system/git-status" && req.method === "GET") {
      const gitStatus = await detectGit();
      return Response.json(gitStatus, { headers: CORS_HEADERS });
    }

    // System: Trigger Git install
    if (url.pathname === "/api/system/install-git" && req.method === "POST") {
      try {
        const existing = await detectGit();
        if (existing.installed) {
          return Response.json({ success: true, installed: true, ...existing }, { headers: CORS_HEADERS });
        }

        // Kick off provisioning (or join existing background run)
        void installGit();
        return Response.json(
          {
            success: true,
            triggered: true,
            started: true,
            platform: process.platform,
            message: "Git provisioning initiated.",
          },
          { headers: CORS_HEADERS }
        );
      } catch (err) {
        return Response.json(
          { success: false, detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // System: In-App Update Check
    if (url.pathname === "/api/system/update/check" && req.method === "GET") {
      try {
        const forceDev = url.searchParams.get("dev") === "1" || url.searchParams.get("mock") === "1";
        const checkResult = await updateService.checkForUpdates(forceDev);
        return Response.json(checkResult, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }

    // System: In-App Update Status
    if (url.pathname === "/api/system/update/status" && req.method === "GET") {
      return Response.json(updateService.getStatus(), { headers: CORS_HEADERS });
    }

    // System: In-App Update Apply
    if (url.pathname === "/api/system/update/apply" && req.method === "POST") {
      try {
        const forceDev = url.searchParams.get("dev") === "1" || url.searchParams.get("mock") === "1";
        const applyResult = await updateService.startUpdate(forceDev);
        return Response.json(applyResult, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { success: false, error: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }

    // System: In-App Update Reset (for testing & development)
    if (url.pathname === "/api/system/update/reset" && req.method === "POST") {
      updateService.resetStatus();
      return Response.json({ success: true, status: updateService.getStatus() }, { headers: CORS_HEADERS });
    }

    // Auth: Save API Key
    if (url.pathname === "/api/auth/api-key" && req.method === "POST") {
      try {
        const body = (await req.json()) as { provider?: string; api_key?: string };
        if (!body.provider || !body.api_key) {
          return Response.json(
            { detail: "Provider and api_key are required" },
            { status: 400, headers: CORS_HEADERS },
          );
        }
        await modelsService.saveApiKey(body.provider, body.api_key);
        invalidateAgentaVaultCache();
        void syncAllProvisionedCompanies({ projectManager, modelsService });
        return Response.json({ status: "ok", provider: body.provider }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Auth: Delete API Key
    if (url.pathname.startsWith("/api/auth/api-key/") && req.method === "DELETE") {
      const provider = decodeURIComponent(url.pathname.replace("/api/auth/api-key/", ""));
      try {
        await modelsService.removeApiKey(provider);
        invalidateAgentaVaultCache();
        void syncAllProvisionedCompanies({
          projectManager,
          modelsService,
          replaceProviders: [provider],
        });
        return Response.json({ status: "deleted", provider }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Auth: Gateway Configuration (e.g. OmniRoute)
    if (url.pathname.startsWith("/api/auth/gateway/") && req.method === "GET") {
      const provider = decodeURIComponent(url.pathname.replace("/api/auth/gateway/", ""));
      try {
        const info = await modelsService.getGatewayProvider(provider);
        return Response.json(info, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }

    if (url.pathname === "/api/auth/gateway" && req.method === "POST") {
      try {
        const body = (await req.json()) as {
          provider?: string;
          base_url?: string;
          baseUrl?: string;
          api_key?: string;
          apiKey?: string;
        };
        const baseUrl = body.base_url || body.baseUrl;
        if (!baseUrl) {
          return Response.json(
            { detail: "Base URL is required" },
            { status: 400, headers: CORS_HEADERS },
          );
        }
        const result = await modelsService.saveGatewayProvider({
          provider: body.provider || "omniroute",
          baseUrl,
          apiKey: body.api_key || body.apiKey,
        });
        await notifyBridgesOfProviderChange(result.provider);
        void syncAllProvisionedCompanies({ projectManager, modelsService });

        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    if (url.pathname.startsWith("/api/auth/gateway/") && req.method === "DELETE") {
      const provider = decodeURIComponent(url.pathname.replace("/api/auth/gateway/", ""));
      try {
        await modelsService.removeGatewayProvider(provider);
        await notifyBridgesOfProviderChange(provider);
        void syncAllProvisionedCompanies({
          projectManager,
          modelsService,
          replaceProviders: [provider],
        });
        return Response.json({ success: true, provider }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }
    // Models: Refresh local engines (Ollama, llama.cpp, LM Studio, vLLM, Apple)
    if (url.pathname === "/api/models/local/refresh" && req.method === "POST") {
      try {
        await modelsService.refreshLocalEngines(true);
        const hw = detectHardware();
        const catalog = await modelsService.getModelCatalog(hw);
        return Response.json(
          {
            ok: true,
            hardware: hw,
            providers: catalog.providers,
            models: catalog.models,
            active_model: catalog.active_model,
            total_models: catalog.total_models,
            ollama_running: catalog.ollama_running,
          },
          { headers: CORS_HEADERS },
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }

    // Models: List custom & self-hosted providers from models.yml
    if (url.pathname === "/api/models/custom-providers" && req.method === "GET") {
      try {
        const result = await modelsService.listCustomProviders();
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }

    // Models: Probe a custom/self-hosted provider endpoint (discovery or 1-token test) without saving
    if (url.pathname === "/api/models/custom-providers/probe" && req.method === "POST") {
      try {
        const body = (await req.json()) as {
          baseUrl?: string;
          base_url?: string;
          format?: "openai" | "anthropic" | "openai-responses";
          api?: "openai-completions" | "openai-responses" | "anthropic-messages";
          apiKey?: string;
          api_key?: string;
          discoveryType?: "openai-models-list" | "ollama" | "llama.cpp" | "lm-studio" | "proxy" | "litellm" | "none";
          injectV1?: boolean;
          headers?: Record<string, string>;
          modelId?: string;
          testInference?: boolean;
          models?: Array<{
            id: string;
            name?: string;
            contextWindow?: number;
            maxTokens?: number;
            reasoning?: boolean;
            supportsVision?: boolean;
          }>;
        };
        const baseUrl = body.baseUrl || body.base_url;
        if (!baseUrl) {
          return Response.json(
            { detail: "Base URL is required" },
            { status: 400, headers: CORS_HEADERS },
          );
        }
        const probe = await modelsService.probeCustomProvider({
          baseUrl,
          format: body.format,
          api: body.api,
          apiKey: body.apiKey ?? body.api_key,
          discoveryType: body.discoveryType,
          injectV1: body.injectV1,
          headers: body.headers,
          modelId: body.modelId,
          models: body.models,
          testInference: body.testInference,
        });
        return Response.json(probe, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Models: Save custom/self-hosted provider into models.yml
    if (url.pathname === "/api/models/custom-providers" && req.method === "POST") {
      try {
        const body = (await req.json()) as {
          provider?: string;
          name?: string;
          baseUrl?: string;
          base_url?: string;
          format?: "openai" | "anthropic" | "openai-responses";
          api?: "openai-completions" | "openai-responses" | "anthropic-messages";
          auth?: "none" | "apiKey";
          apiKey?: string;
          api_key?: string;
          discoveryType?: "openai-models-list" | "ollama" | "llama.cpp" | "lm-studio" | "proxy" | "litellm" | "none";
          injectV1?: boolean;
          disableStrictTools?: boolean;
          headers?: Record<string, string>;
          compat?: Record<string, unknown>;
          modelId?: string;
          models?: Array<{
            id: string;
            name?: string;
            contextWindow?: number;
            maxTokens?: number;
            reasoning?: boolean;
            supportsVision?: boolean;
          }>;
          allowOverride?: boolean;
          isEdit?: boolean;
        };
        const baseUrl = body.baseUrl || body.base_url;
        if (!baseUrl) {
          return Response.json(
            { detail: "Base URL is required" },
            { status: 400, headers: CORS_HEADERS },
          );
        }
        const result = await modelsService.saveCustomProvider({
          provider: body.provider,
          name: body.name,
          baseUrl,
          format: body.format,
          api: body.api,
          auth: body.auth,
          apiKey: body.apiKey ?? body.api_key,
          discoveryType: body.discoveryType,
          injectV1: body.injectV1,
          disableStrictTools: body.disableStrictTools,
          headers: body.headers,
          compat: body.compat,
          modelId: body.modelId,
          models: body.models,
          allowOverride: body.allowOverride,
          isEdit: body.isEdit,
        });
        await notifyBridgesOfProviderChange(result.provider);
        void syncAllProvisionedCompanies({ projectManager, modelsService });
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Models: Delete custom/self-hosted provider from models.yml
    if (url.pathname.startsWith("/api/models/custom-providers/") && req.method === "DELETE") {
      const provider = decodeURIComponent(url.pathname.replace("/api/models/custom-providers/", ""));
      try {
        await modelsService.removeCustomProvider(provider);
        await notifyBridgesOfProviderChange(provider);
        void syncAllProvisionedCompanies({
          projectManager,
          modelsService,
          replaceProviders: [provider],
        });
        return Response.json({ success: true, provider }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }
    // Auth: Get Stored Credentials Summary
    if (url.pathname === "/api/auth/credentials" && req.method === "GET") {
      try {
        const credentials = await modelsService.getCredentialsSummary();
        return Response.json(credentials, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }
    // Auth: Switch active authentication method (OAuth vs API Key)
    if (url.pathname === "/api/auth/active-method" && req.method === "POST") {
      try {
        const body = (await req.json()) as { provider?: string; method?: "oauth" | "api_key" };
        if (!body.provider || !body.method) {
          return Response.json(
            { detail: "Provider and method (oauth or api_key) are required" },
            { status: 400, headers: CORS_HEADERS },
          );
        }
        await modelsService.setActiveAuthMethod(body.provider, body.method);
        return Response.json(
          { status: "updated", provider: body.provider, method: body.method },
          { headers: CORS_HEADERS },
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }
    // Auth: List OAuth Providers (Dynamic, all 23 providers with categories & live status)
    if (url.pathname === "/api/auth/oauth/providers" && req.method === "GET") {
      try {
        const providers = await modelsService.oauthManager.getOAuthProvidersDetailed();
        return Response.json(providers, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }

    // Auth: Start OAuth Sign-in Flow
    if (url.pathname === "/api/auth/oauth/start" && req.method === "POST") {
      try {
        const body = (await req.json()) as { provider?: string; projectId?: string };
        if (!body.provider) {
          return Response.json({ detail: "Provider is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const session = await modelsService.oauthManager.startLogin(
          body.provider,
          undefined,
          { projectId: body.projectId },
        );
        return Response.json(session, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Auth: Submit Response for Interactive OAuth Prompt (Paste-Code Flows)
    if (url.pathname === "/api/auth/oauth/prompt" && req.method === "POST") {
      try {
        const body = (await req.json()) as { provider?: string; response?: string };
        if (!body.provider || body.response === undefined) {
          return Response.json({ detail: "Provider and response are required" }, { status: 400, headers: CORS_HEADERS });
        }
        const ok = modelsService.oauthManager.submitPromptResponse(body.provider, body.response);
        return Response.json({ status: ok ? "submitted" : "no_pending_prompt", provider: body.provider }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Auth: Check OAuth Sign-in Status
    if (url.pathname.startsWith("/api/auth/oauth/status/") && req.method === "GET") {
      const provider = decodeURIComponent(url.pathname.replace("/api/auth/oauth/status/", ""));
      const session = modelsService.oauthManager.getSession(provider);
      return Response.json({ session }, { headers: CORS_HEADERS });
    }

    // Auth: Cancel in-flight OAuth Sign-in
    if (url.pathname === "/api/auth/oauth/cancel" && req.method === "POST") {
      try {
        const body = (await req.json()) as { provider?: string };
        if (!body.provider) {
          return Response.json({ detail: "Provider is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const cancelled = modelsService.oauthManager.cancelSession(body.provider);
        return Response.json({ status: cancelled ? "cancelled" : "not_found", provider: body.provider }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Auth: Log out of OAuth / Credentialed Provider
    if (url.pathname.startsWith("/api/auth/oauth/") && req.method === "DELETE") {
      const provider = decodeURIComponent(url.pathname.replace("/api/auth/oauth/", ""));
      try {
        await modelsService.oauthManager.logout(provider);
        await modelsService.removeApiKey(provider);
        void syncAllProvisionedCompanies({
          projectManager,
          modelsService,
          replaceProviders: [provider],
        });
        return Response.json({ status: "logged_out", provider }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // ──────────────────────────────────────────────
    // GitHub Integration Routes
    // ──────────────────────────────────────────────

    // GitHub: Auth Status
    if (url.pathname === "/api/github/status" && req.method === "GET") {
      try {
        const status = await githubService.getAuthStatus();
        return Response.json(status, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }

    // GitHub: Connect (via CLI or Personal Access Token)
    if (url.pathname === "/api/github/connect" && req.method === "POST") {
      try {
        const body = (await req.json()) as { mode?: "cli" | "token"; token?: string };
        let user;
        if (body.mode === "cli") {
          user = await githubService.connectWithCli();
        } else if (body.token) {
          user = await githubService.connectWithToken(body.token);
        } else {
          return Response.json(
            { detail: "Either token or mode: 'cli' is required" },
            { status: 400, headers: CORS_HEADERS }
          );
        }
        return Response.json({ status: "ok", user }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }

    // GitHub: Disconnect
    if (
      (url.pathname === "/api/github/disconnect" && req.method === "POST") ||
      (url.pathname === "/api/github/connect" && req.method === "DELETE")
    ) {
      try {
        await githubService.disconnect();
        return Response.json({ status: "disconnected" }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }

    // GitHub: List User Repositories
    if (url.pathname === "/api/github/repos" && req.method === "GET") {
      try {
        const search = url.searchParams.get("search") || undefined;
        const page = parseInt(url.searchParams.get("page") || "1", 10);
        const perPage = parseInt(url.searchParams.get("per_page") || "100", 10);
        const sort = url.searchParams.get("sort") || "updated";
        const result = await githubService.listUserRepos({ search, page, perPage, sort });
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }

    // GitHub: Clone / Import Repo
    if (url.pathname === "/api/github/clone" && req.method === "POST") {
      try {
        const body = (await req.json()) as {
          full_name?: string;
          project_name?: string;
          branch?: string;
          model?: string;
          fork?: boolean;
        };
        if (!body.full_name) {
          return Response.json(
            { detail: "full_name (e.g. owner/repo) is required" },
            { status: 400, headers: CORS_HEADERS }
          );
        }
        const project = await githubService.cloneOrOpenRepo({
          full_name: body.full_name,
          project_name: body.project_name,
          branch: body.branch,
          model: body.model,
          fork: body.fork,
        });
        return Response.json(project, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }
    // GitHub: List branches for a remote repository
    if (url.pathname === "/api/github/repo-branches" && req.method === "GET") {
      const repo = url.searchParams.get("repo");
      if (!repo) {
        return Response.json({ detail: "repo query parameter is required" }, { status: 400, headers: CORS_HEADERS });
      }
      try {
        const branches = await githubService.listRepoBranches(repo);
        return Response.json({ branches }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }
    // GitHub: Repo details & permissions
    if (url.pathname === "/api/github/repo-info" && req.method === "GET") {
      const repo = url.searchParams.get("repo");
      if (!repo) {
        return Response.json({ detail: "repo query parameter is required" }, { status: 400, headers: CORS_HEADERS });
      }
      try {
        const info = await githubService.getRepoDetails(repo);
        return Response.json(info, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }

    // GitHub: Fork Repo
    if (url.pathname === "/api/github/fork" && req.method === "POST") {
      try {
        const body = (await req.json()) as { full_name?: string };
        if (!body.full_name) {
          return Response.json({ detail: "full_name is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const forked = await githubService.forkRepo(body.full_name);
        return Response.json(forked, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }



    // GitHub: Create Repo
    if (url.pathname === "/api/github/create-repo" && req.method === "POST") {
      try {
        const body = (await req.json()) as {
          name?: string;
          description?: string;
          is_private?: boolean;
        };
        if (!body.name) {
          return Response.json({ detail: "name is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const repo = await githubService.createGitHubRepo({
          name: body.name,
          description: body.description,
          is_private: body.is_private,
        });
        return Response.json(repo, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }

    // Projects: List
    if (url.pathname === "/api/projects" && req.method === "GET") {
      const projects = await projectManager.listProjects();
      return Response.json(projects, { headers: CORS_HEADERS });
    }

    // Projects: Suggest Name
    if (url.pathname === "/api/projects/suggest-name" && req.method === "GET") {
      const base = url.searchParams.get("base") || "app";
      return Response.json(
        { suggested_name: projectManager.suggestName(base) },
        { headers: CORS_HEADERS },
      );
    }
    // Projects: Check Name Availability
    if (url.pathname === "/api/projects/check-name" && req.method === "GET") {
      const rawName = url.searchParams.get("name") || "";
      try {
        const sanitized = projectManager.validateName(rawName);
        const exists = projectManager.projectExists(sanitized);
        return Response.json({ exists, name: rawName, sanitized }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { exists: false, name: rawName, sanitized: "", error: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }
    // Dev Server: Status
    if (url.pathname === "/api/dev-server/status" && req.method === "GET") {
      const projectName = url.searchParams.get("project") || url.searchParams.get("name");
      if (!projectName) {
        return Response.json({ error: "project parameter is required" }, { status: 400, headers: CORS_HEADERS });
      }
      try {
        const project = await projectManager.getProject(projectName);
        const status = await devServerManager.getServerStatus(project.path);
        return Response.json(status || { frontend: { running: false, port: 0, url: "" }, backend: { running: false, port: null, url: null } }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json({ detail: err instanceof Error ? err.message : String(err) }, { status: 404, headers: CORS_HEADERS });
      }
    }

    // Templates: List Available Templates
    if (url.pathname === "/api/templates" && req.method === "GET") {
      try {
        const templates = await projectManager.templateService.listTemplates();
        return Response.json({ templates }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }

    // Projects: Create
    if (url.pathname === "/api/projects" && req.method === "POST") {
      const isStream = url.searchParams.get("stream") === "true";
      try {
        const body = (await req.json()) as {
          name?: string;
          template?: string;
          model?: string;
          initial_prompt?: string;
        };
        if (!body.name || !body.name.trim()) {
          return Response.json({ detail: "Project name is required" }, { status: 400, headers: CORS_HEADERS });
        }
        let validatedName: string;
        try {
          validatedName = projectManager.validateName(body.name);
        } catch (e) {
          return Response.json(
            { detail: e instanceof Error ? e.message : "Invalid project name" },
            { status: 400, headers: CORS_HEADERS }
          );
        }
        if (projectManager.projectExists(validatedName)) {
          return Response.json(
            { detail: `A project named "${validatedName}" already exists. Duplicate project names are not allowed.` },
            { status: 409, headers: CORS_HEADERS }
          );
        }

        if (!isStream) {
          const project = await projectManager.createProject(
            validatedName,
            body.template || "node_react",
            body.model,
            undefined,
            body.initial_prompt
          );
          return Response.json(project, { headers: CORS_HEADERS });
        }

        // Stream real-time progress events as NDJSON
        // Stream real-time progress events as NDJSON
        const stream = new ReadableStream({
          async start(controller) {
            const encoder = new TextEncoder();
            const emit = (data: Record<string, unknown>) => {
              try {
                controller.enqueue(encoder.encode(JSON.stringify(data) + "\n"));
              } catch {}
            };

            // Send periodic keepalive pings so the HTTP connection never times out during long installs
            const pingTimer = setInterval(() => {
              emit({ type: "ping" });
            }, 3000);

            try {
              const project = await projectManager.createProject(
                body.name!,
                body.template || "node_react",
                body.model,
                (progress) => {
                  emit({ type: "progress", ...progress });
                },
                body.initial_prompt
              );
              emit({ type: "complete", project });
            } catch (err) {
              emit({ type: "error", detail: err instanceof Error ? err.message : String(err) });
            } finally {
              clearInterval(pingTimer);
              controller.close();
            }
          },
        });

        return new Response(stream, {
          headers: {
            ...CORS_HEADERS,
            "Content-Type": "application/x-ndjson",
            "Cache-Control": "no-cache",
          },
        });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }
    // Projects: Import Local Directory
    if (url.pathname === "/api/projects/import-local" && req.method === "POST") {
      try {
        const body = (await req.json()) as { path?: string; name?: string };
        if (!body.path) {
          return Response.json({ detail: "Directory path is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const project = await projectManager.importLocalProject(body.path, body.name);
        return Response.json(project, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }


    // Projects: Delete
    if (url.pathname.match(/^\/api\/projects\/[^/]+$/) && req.method === "DELETE") {
      const projectName = decodeURIComponent(url.pathname.split("/")[3]);
      try {
        const pendingCleanup = projectCleanupTimers.get(projectName);
        if (pendingCleanup) {
          clearTimeout(pendingCleanup);
          projectCleanupTimers.delete(projectName);
        }
        const project = await projectManager.getProject(projectName).catch(() => null);
        if (project) {
          await companyService.prepareProjectForDeletion(project.path, project.name);
        }
        try {
          if (project) {
            await devServerManager.stopDevServer(project.path);
          }
          const existingBridge = activeBridges.get(projectName);
          if (existingBridge) {
            activeBridges.delete(projectName);
            existingBridge.dispose().catch(() => {});
          }
          await projectManager.deleteProject(projectName);
        } finally {
          if (project) {
            companyService.finishProjectDeletion(project.path);
          }
        }
        return Response.json({ status: "deleted" }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 404, headers: CORS_HEADERS },
        );
      }
    }
    // Attachments: Binary File Upload (Direct Streaming to Disk)
    if (
      (url.pathname.match(/^\/api\/projects\/[^/]+\/attachments\/upload$/) ||
       url.pathname === "/api/attachments/upload") &&
      req.method === "POST"
    ) {
      try {
        const formData = await req.formData();
        const file = formData.get("file");
        if (!file || !(file instanceof Blob)) {
          return Response.json({ detail: "File is required in form-data ('file')" }, { status: 400, headers: CORS_HEADERS });
        }

        const fileName = (file as File).name || `upload_${Date.now()}`;
        const cleanName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
        const safeName = `${Date.now()}_${cleanName}`;

        let targetDir: string;
        let projectPath: string | null = null;
        let isRelative = false;

        const urlParts = url.pathname.split("/");
        const routeProjectName = url.pathname.startsWith("/api/projects/") ? decodeURIComponent(urlParts[3]) : null;
        const targetProjectName = routeProjectName || url.searchParams.get("project") || (formData.get("project") as string) || null;

        if (targetProjectName) {
          const project = await projectManager.getProject(targetProjectName).catch(() => null);
          if (project) {
            projectPath = project.path;
            targetDir = path.join(project.path, ".crbn", "attachments");
            isRelative = true;
          } else {
            targetDir = path.join(os.tmpdir(), "crbn-attachments");
          }
        } else {
          targetDir = path.join(os.tmpdir(), "crbn-attachments");
        }

        fs.mkdirSync(targetDir, { recursive: true });
        const destPath = path.join(targetDir, safeName);
        await Bun.write(destPath, file);

        const relPath = isRelative && projectPath ? path.relative(projectPath, destPath) : destPath;
        return Response.json(
          {
            success: true,
            name: fileName,
            path: relPath,
            absolutePath: destPath,
            size: file.size,
            mimeType: file.type || "application/octet-stream",
          },
          { headers: CORS_HEADERS }
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Companies: List all companies
    if (url.pathname === "/api/companies" && req.method === "GET") {
      try {
        const sessionHint = extractAgentaSessionHint(req);
        const companies = await projectManager.listCompanies(sessionHint);
        return Response.json(companies, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }

    // Projects: Get Company
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const sessionHint = extractAgentaSessionHint(req);
      logCompany("HTTP", `GET /api/projects/${projectName}/company`, sessionHint);
      try {
        const company = await projectManager.getCompany(projectName, sessionHint);
        logCompany("HTTP", `GET /api/projects/${projectName}/company returned:`, company);
        return Response.json(
          { exists: Boolean(company), company },
          { headers: CORS_HEADERS }
        );
      } catch (err) {
        logCompany("HTTP", `GET /api/projects/${projectName}/company error:`, err);
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 404, headers: CORS_HEADERS }
        );
      }
    }

    // Projects: Create or Update Company
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const sessionHint = extractAgentaSessionHint(req);
      try {
        const body = (await req.json().catch(() => ({}))) as {
          name?: string;
          tagline?: string;
          templateAgents?: string[];
        };
        logCompany("HTTP", `POST /api/projects/${projectName}/company payload:`, { body, sessionHint });
        const company = await projectManager.saveCompany(projectName, body, sessionHint);
        logCompany("HTTP", `POST /api/projects/${projectName}/company result:`, company);
        return Response.json(
          { success: true, company },
          { headers: CORS_HEADERS }
        );
      } catch (err) {
        logCompany("HTTP", `POST /api/projects/${projectName}/company error:`, err);
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }

    // Projects: Delete Company
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company$/) && req.method === "DELETE") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      logCompany("HTTP", `DELETE /api/projects/${projectName}/company`);
      try {
        await projectManager.deleteCompany(projectName);
        logCompany("HTTP", `DELETE /api/projects/${projectName}/company success`);
        return Response.json({ success: true }, { headers: CORS_HEADERS });
      } catch (err) {
        logCompany("HTTP", `DELETE /api/projects/${projectName}/company error:`, err);
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Deterministic Product Truth (/api/projects/:name/company/product-truth)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/product-truth\/?$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const bundle = await buildProjectContextBundle(project.path, project.name);
        return Response.json(bundle.productTruth, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 404, headers: CORS_HEADERS }
        );
      }
    }

    // Projects: Release Watermark, GitHub Release Context & Automation (/api/projects/:name/company/releases)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/releases(?:\/generate|\/settings)?\/?$/)) {
      const parts = url.pathname.split("/").filter(Boolean);
      const projectName = decodeURIComponent(parts[2]);
      const subAction = parts[5] || "";
      try {
        const project = await projectManager.getProject(projectName);
        if (req.method === "GET" && !subAction) {
          const callerRole = req.headers.get("x-crbn-agent-role")?.trim();
          if (callerRole && !isCliToolAllowedForRole("crbn-release", callerRole)) {
            return Response.json(
              { detail: `Role '${callerRole}' is not permitted to invoke crbn-release.` },
              { status: 403, headers: CORS_HEADERS }
            );
          }
          const overview = await companyService.getReleaseOverview(project.path, project.name);
          return Response.json(overview, { headers: CORS_HEADERS });
        }
        if ((req.method === "PATCH" || req.method === "POST") && subAction === "settings") {
          const body = (await req.json().catch(() => ({}))) as {
            autoTriggerOnCommit?: boolean;
            autoTriggerAgents?: boolean;
          };
          const updated = await companyService.updateCompanyAutomationSettings(project.path, body);
          return Response.json({ success: true, ...updated }, { headers: CORS_HEADERS });
        }
        if (req.method === "POST" && subAction === "generate") {
          const dispatch = await companyService.triggerReleaseNotesRun(project.path, project.name);
          return Response.json({ success: dispatch.dispatched, dispatch }, { headers: CORS_HEADERS });
        }
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Get or Update Agent Spec Configuration (/api/projects/:name/company/agents/:agentId/spec)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/agents\/[^/]+\/spec$/)) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const agentId = decodeURIComponent(parts[6]);
      try {
        const project = await projectManager.getProject(projectName);
        if (req.method === "GET") {
          const spec = await companyService.getAgentSpec(project.path, project.name, agentId);
          return Response.json({ success: true, spec }, { headers: CORS_HEADERS });
        }
        if (req.method === "PUT" || req.method === "POST") {
          const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
          const spec = await companyService.updateAgentSpec(
            project.path,
            project.name,
            agentId,
            body
          );
          broadcastAgentChanged(
            project.path,
            agentId,
            typeof spec.workflowId === "string" ? spec.workflowId : undefined
          );
          const specBroadcast = {
            type: "company_agent_spec_updated",
            project: project.name,
            agentId,
            spec,
            timestamp: Date.now(),
          };
          for (const send of activeSockets) {
            send(specBroadcast);
          }
          return Response.json({ success: true, spec }, { headers: CORS_HEADERS });
        }
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Agenta Agent Invoke, Durable Sessions, SSE Watch & Agent CRUD
    if (url.pathname.startsWith("/api/projects/") && url.pathname.includes("/company/")) {
      const companyRouteRes = await handleAgentaCompanyRoute({
        req,
        url,
        projectManager,
        modelsService,
        corsHeaders: CORS_HEADERS,
      });
      if (companyRouteRes) {
        return companyRouteRes;
      }
    }
    // Projects: Agenta Gateway Tools & Connections Proxy (/api/projects/:name/company/tools/*)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/tools(\/.*)?$/)) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const subPath = "/" + parts.slice(6).join("/") + (url.search || "");
      try {
        const project = await projectManager.getProject(projectName);
        const body =
          req.method !== "GET" && req.method !== "HEAD"
            ? await req.json().catch(() => undefined)
            : undefined;
        const result = await companyService.proxyToolsRequest(
          project.path,
          project.name,
          subPath,
          req.method,
          body
        );
        if (result.status === 204) {
          return new Response(null, { status: 204, headers: CORS_HEADERS });
        }
        return Response.json(result.data, {
          status: result.status,
          headers: CORS_HEADERS,
        });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Agenta MCP Gateway & Vault Proxy (/api/projects/:name/company/mcp/*)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/mcp(\/.*)?$/)) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const subPath = "/" + parts.slice(6).join("/") + (url.search || "");
      try {
        const project = await projectManager.getProject(projectName);
        const body =
          req.method !== "GET" && req.method !== "HEAD"
            ? await req.json().catch(() => undefined)
            : undefined;
        const result = await companyService.proxyMcpRequest(
          project.path,
          project.name,
          subPath,
          req.method,
          body
        );
        if (result.status === 204) {
          return new Response(null, { status: 204, headers: CORS_HEADERS });
        }
        return Response.json(result.data, {
          status: result.status,
          headers: CORS_HEADERS,
        });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Agenta Skills Registry & Source Import Proxy (/api/projects/:name/company/skills/*)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/skills(\/.*)?$/)) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const subPath = "/" + parts.slice(6).join("/") + (url.search || "");
      try {
        const project = await projectManager.getProject(projectName);
        const body =
          req.method !== "GET" && req.method !== "HEAD"
            ? await req.json().catch(() => undefined)
            : undefined;
        const result = await companyService.proxySkillsRequest(
          project.path,
          project.name,
          subPath,
          req.method,
          body
        );
        if (result.status === 204) {
          return new Response(null, { status: 204, headers: CORS_HEADERS });
        }
        return Response.json(result.data, {
          status: result.status,
          headers: CORS_HEADERS,
        });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Agenta Triggers & Automations Proxy (/api/projects/:name/company/triggers/*)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/triggers(\/.*)?$/)) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const subPath = "/" + parts.slice(6).join("/") + (url.search || "");
      try {
        const project = await projectManager.getProject(projectName);
        const body =
          req.method !== "GET" && req.method !== "HEAD"
            ? await req.json().catch(() => undefined)
            : undefined;
        const result = await companyService.proxyTriggersRequest(
          project.path,
          project.name,
          subPath,
          req.method,
          body
        );
        if (result.status === 204) {
          return new Response(null, { status: 204, headers: CORS_HEADERS });
        }
        return Response.json(result.data, {
          status: result.status,
          headers: CORS_HEADERS,
        });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Agenta Drive & Mounts Proxy (/api/projects/:name/company/mounts/*)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/mounts(\/.*)?$/)) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const subPath = "/" + parts.slice(6).join("/") + (url.search || "");
      try {
        const project = await projectManager.getProject(projectName);
        const body =
          req.method !== "GET" && req.method !== "HEAD"
            ? await req.json().catch(() => undefined)
            : undefined;
        const actorAgentId = req.headers.get("x-agenta-agent-id");
        const result = await companyService.proxyMountsRequest(
          project.path,
          project.name,
          subPath,
          req.method,
          body,
          actorAgentId
        );
        if (result.rawBody !== undefined) {
          return new Response(result.rawBody, {
            status: result.status,
            headers: {
              ...CORS_HEADERS,
              ...(result.headers || {}),
            },
          });
        }
        return Response.json(result.data, {
          status: result.status,
          headers: CORS_HEADERS,
        });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Agenta-Native Department Dashboards (/api/projects/:name/company/dashboards[/:dept])
    const dashboardsMatch = url.pathname.match(
      /^\/api\/projects\/([^/]+)\/company\/dashboards(?:\/([^/]+))?\/?$/
    );
    if (dashboardsMatch) {
      const projectName = decodeURIComponent(dashboardsMatch[1]);
      const targetDept = dashboardsMatch[2] ? decodeURIComponent(dashboardsMatch[2]) : "";
      const sessionHint = extractAgentaSessionHint(req);
      try {
        const project = await projectManager.getProject(projectName);
        if (!targetDept && req.method === "GET") {
          const dashboards = await companyService.listDepartmentDashboards(
            project.path,
            project.name,
            sessionHint
          );
          return Response.json({ dashboards }, { headers: CORS_HEADERS });
        }
        if (targetDept && req.method === "GET") {
          const result = await companyService.getDepartmentDashboard(
            project.path,
            project.name,
            targetDept,
            sessionHint
          );
          return Response.json(result, { headers: CORS_HEADERS });
        }
        if (targetDept && (req.method === "PUT" || req.method === "POST")) {
          const body = await req.json().catch(() => ({}));
          const payload =
            body && typeof body === "object" && "dashboard" in body
              ? (body as Record<string, unknown>).dashboard
              : body;
          const saved = await companyService.saveDepartmentDashboard(
            project.path,
            project.name,
            targetDept,
            payload,
            sessionHint
          );
          const wsPayload = {
            type: "company_dashboard_updated",
            project: project.name,
            department: saved.dashboard.department,
            dashboard: saved.dashboard,
            timestamp: Date.now(),
          };
          for (const send of activeSockets) {
            send(wsPayload);
          }
          return Response.json(saved, { headers: CORS_HEADERS });
        }
        return Response.json(
          { detail: "Method not allowed" },
          { status: 405, headers: CORS_HEADERS }
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const status = msg.startsWith("Unknown dashboard department") ? 400 : 500;
        return Response.json({ detail: msg }, { status, headers: CORS_HEADERS });
      }
    }
    // Projects: Read or Stream Linked Department Artifact (/api/projects/:name/company/dashboard-artifact?dept=...&path=...[&raw=1])
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/dashboard-artifact\/?$/) &&
      req.method === "GET"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const dept = url.searchParams.get("dept") || "hq";
      const artifactPath = url.searchParams.get("path") || "";
      const agentId = url.searchParams.get("agentId") || undefined;
      const wantsRaw =
        url.searchParams.get("raw") === "1" ||
        url.searchParams.get("raw") === "true" ||
        isBinaryMediaPath(artifactPath);
      const sessionHint = extractAgentaSessionHint(req);
      try {
        const project = await projectManager.getProject(projectName);
        if (wantsRaw) {
          const mediaRes = await companyService.getDepartmentArtifactBytes(
            project.path,
            project.name,
            dept,
            artifactPath,
            sessionHint,
            agentId
          );
          if (!mediaRes.found || !mediaRes.bytes) {
            return Response.json(
              { detail: `Artifact not found: ${artifactPath}` },
              { status: 404, headers: CORS_HEADERS }
            );
          }
          const total = mediaRes.bytes.byteLength;
          const mimeType =
            getMediaMimeType(mediaRes.path) || mediaRes.contentType || "application/octet-stream";
          const safeFileName = (mediaRes.path.split("/").pop() || "artifact").replace(/["\\\r\n]/g, "_");
          const dispositionMode =
            url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true"
              ? "attachment"
              : "inline";
          const dispositionHeader = `${dispositionMode}; filename="${safeFileName}"`;
          const rangeHeader = req.headers.get("range");
          const parsedRange = parseByteRangeHeader(rangeHeader, total);
          if (parsedRange === "invalid") {
            return new Response(null, {
              status: 416,
              headers: {
                ...CORS_HEADERS,
                "Content-Range": `bytes */${total}`,
              },
            });
          }
          if (parsedRange) {
            const slice = mediaRes.bytes.subarray(parsedRange.start, parsedRange.end + 1);
            return new Response(slice, {
              status: 206,
              headers: {
                ...CORS_HEADERS,
                "Content-Type": mimeType,
                "Content-Disposition": dispositionHeader,
                "Accept-Ranges": "bytes",
                "Content-Range": `bytes ${parsedRange.start}-${parsedRange.end}/${total}`,
                "Content-Length": String(slice.byteLength),
                "Cache-Control": "private, max-age=60",
              },
            });
          }
          return new Response(mediaRes.bytes, {
            status: 200,
            headers: {
              ...CORS_HEADERS,
              "Content-Type": mimeType,
              "Content-Disposition": dispositionHeader,
              "Accept-Ranges": "bytes",
              "Content-Length": String(total),
              "Cache-Control": "private, max-age=60",
            },
          });
        }

        const result = await companyService.getDepartmentArtifact(
          project.path,
          project.name,
          dept,
          artifactPath,
          sessionHint,
          agentId
        );
        if (!result.found) {
          return Response.json(
            { detail: `Artifact not found: ${artifactPath}` },
            { status: 404, headers: CORS_HEADERS }
          );
        }
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Phase 1 Live App DOM & Screenshot Inspector (POST /api/projects/:name/company/media/inspect)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/media\/inspect\/?$/) &&
      req.method === "POST"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const callerRole = req.headers.get("x-crbn-agent-role")?.trim();
        if (callerRole && !isCliToolAllowedForRole("crbn-demo", callerRole)) {
          return Response.json(
            { detail: `Role '${callerRole}' is not permitted to invoke crbn-demo.` },
            { status: 403, headers: CORS_HEADERS }
          );
        }
        const project = await projectManager.getProject(projectName);
        const body = (await req.json().catch(() => ({}))) as { route?: string; baseUrl?: string };
        const res = await companyService.inspectDemoRoute(project.path, project.name, {
          route: body.route,
          baseUrl: body.baseUrl,
        });
        if (!res.inspection) {
          return Response.json(
            { success: false, detail: "No running preview server or live_url available to inspect." },
            { status: 503, headers: CORS_HEADERS }
          );
        }
        return Response.json(
          {
            success: true,
            targetUrl: res.inspection.targetUrl,
            route: res.inspection.route,
            title: res.inspection.title,
            headings: res.inspection.headings,
            interactiveElements: res.inspection.interactiveElements,
            looksEmpty: res.inspection.looksEmpty,
            screenshotPath: res.inspection.screenshot
              ? res.inspection.screenshot.relPath
              : null,
          },
          { headers: CORS_HEADERS }
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Host Live-App Demo Video Recording (POST /api/projects/:name/company/media/demo)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/media\/demo\/?$/) &&
      req.method === "POST"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const callerRole = req.headers.get("x-crbn-agent-role")?.trim();
        if (callerRole && !isCliToolAllowedForRole("crbn-demo", callerRole)) {
          return Response.json(
            { detail: `Role '${callerRole}' is not permitted to invoke crbn-demo.` },
            { status: 403, headers: CORS_HEADERS }
          );
        }
        const project = await projectManager.getProject(projectName);
        const body = (await req.json().catch(() => ({}))) as {
          op?: "record" | "screenshot";
          route?: string;
          baseUrl?: string;
          aspect?: "16:9" | "9:16";
          hookText?: string;
          ctaText?: string;
          steps?: DemoActionStep[];
          captions?: DemoCaptionEntry[];
          voiceoverRelPath?: string;
          outRelPath?: string;
        };
        if (body.op === "screenshot") {
          const shotResult = await companyService.produceRouteScreenshotAsset(
            project.path,
            project.name,
            {
              route: body.route,
              baseUrl: body.baseUrl,
              aspect: body.aspect,
              outRelPath: body.outRelPath,
            }
          );
          if (!shotResult.asset) {
            return Response.json(
              {
                success: false,
                detail: "Could not capture route screenshot (ensure preview server or live_url + Chromium are available).",
                targetUrl: shotResult.targetUrl,
              },
              { status: 503, headers: CORS_HEADERS }
            );
          }
          return Response.json(
            {
              success: true,
              mode: "screenshot",
              path: shotResult.asset.relPath,
              mimeType: shotResult.asset.mimeType,
              size: shotResult.asset.bytes.byteLength,
              uploaded: shotResult.uploaded,
              targetUrl: shotResult.targetUrl,
            },
            { headers: CORS_HEADERS }
          );
        }
        const result = await companyService.produceDemoVideoAsset(project.path, project.name, body);
        if (!result.asset) {
          return Response.json(
            {
              success: false,
              detail: "Could not capture demo video (ensure preview server or live_url + Chromium/FFmpeg are available).",
              targetUrl: result.targetUrl,
            },
            { status: 503, headers: CORS_HEADERS }
          );
        }
        return Response.json(
          {
            success: true,
            path: result.asset.relPath,
            keyframes: result.keyframePaths,
            usedPlaywright: result.usedPlaywright,
            mimeType: result.asset.mimeType,
            size: result.asset.bytes.byteLength,
            uploaded: result.uploaded,
            targetUrl: result.targetUrl,
          },
          { headers: CORS_HEADERS }
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Host Branded Media Card/Carousel Renderer (POST /api/projects/:name/company/media/render)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/media\/render\/?$/) &&
      req.method === "POST"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const callerRole = req.headers.get("x-crbn-agent-role")?.trim();
        if (callerRole && !isCliToolAllowedForRole("crbn-media", callerRole)) {
          return Response.json(
            { detail: `Role '${callerRole}' is not permitted to invoke crbn-media.` },
            { status: 403, headers: CORS_HEADERS }
          );
        }
        const project = await projectManager.getProject(projectName);
        const body = (await req.json().catch(() => ({}))) as {
          mode?: "card" | "carousel" | "compose";
          cardSpec?: BrandedCardSpec;
          carouselSpec?: CarouselDeckSpec;
          storySpec?: StoryVideoSpec;
          outRelPath?: string;
        };
        if (body.mode === "compose" && body.storySpec) {
          const composed = await companyService.produceComposedStoryVideoAsset(
            project.path,
            project.name,
            {
              spec: body.storySpec,
              outRelPath: body.outRelPath,
            }
          );
          if (!composed.asset) {
            return Response.json(
              {
                success: false,
                detail: "Could not compose story video (verify scene paths and FFmpeg availability).",
              },
              { status: 503, headers: CORS_HEADERS }
            );
          }
          return Response.json(
            {
              success: true,
              path: composed.asset.relPath,
              keyframePaths: composed.keyframePaths,
              sceneCount: composed.sceneCount,
            },
            { headers: CORS_HEADERS }
          );
        }
        const result = await companyService.produceBrandedMediaAssets(project.path, project.name, {
          mode: body.mode === "carousel" ? "carousel" : "card",
          cardSpec: body.cardSpec,
          carouselSpec: body.carouselSpec,
          outRelPath: body.outRelPath,
        });
        return Response.json(
          {
            success: result.assets.length > 0,
            assets: result.assets.map((a) => ({
              path: a.relPath,
              fileName: a.fileName,
              mimeType: a.mimeType,
              size: a.bytes.byteLength,
            })),
            uploadedPaths: result.uploadedPaths,
          },
          { status: result.assets.length > 0 ? 200 : 503, headers: CORS_HEADERS }
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Social, Competitor Ad Library & SEO/GEO Research (POST /api/projects/:name/company/research)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/research\/?$/) &&
      req.method === "POST"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const callerRole = req.headers.get("x-crbn-agent-role")?.trim();
        if (callerRole && !isCliToolAllowedForRole("crbn-research", callerRole)) {
          return Response.json(
            { detail: `Role '${callerRole}' is not permitted to invoke crbn-research.` },
            { status: 403, headers: CORS_HEADERS }
          );
        }
        const project = await projectManager.getProject(projectName);
        const body = (await req.json().catch(() => ({}))) as {
          source?: string;
          query?: string;
          url?: string;
          runId?: string;
          runA?: string;
          runB?: string;
          ids?: string[];
          platform?: string;
          sort?: "top" | "newest" | "longest_running";
          areas?: string[];
          handles?: Record<string, string>;
          maxCredits?: number;
          limit?: number;
          minDaysActive?: number;
          includeComments?: boolean;
        };
        const validSources: Record<string, ResearchSource> = {
          reddit: "reddit",
          hn: "hn",
          youtube: "youtube",
          producthunt: "producthunt",
          "ad-library": "ad-library",
          ad_library: "ad-library",
          serp: "serp",
          "seo-audit": "seo-audit",
          seo_audit: "seo-audit",
          teardown: "teardown",
          diff: "diff",
          evidence: "evidence",
          content: "content",
        };
        const normalizedRawSource = String(body.source || "serp").trim().toLowerCase();
        const source = validSources[normalizedRawSource] || "serp";
        const bundle =
          source === "seo-audit"
            ? await buildProjectContextBundle(project.path, project.name)
            : null;
        const result = await runCompanyResearch({
          source,
          query: body.query,
          url: body.url,
          runId: body.runId,
          runA: body.runA,
          runB: body.runB,
          ids: Array.isArray(body.ids) ? body.ids : undefined,
          platform: body.platform,
          sort: body.sort,
          areas: Array.isArray(body.areas) ? (body.areas as never) : undefined,
          handles: body.handles && typeof body.handles === "object" ? body.handles : undefined,
          maxCredits: body.maxCredits,
          limit: body.limit,
          minDaysActive: body.minDaysActive,
          includeComments: body.includeComments,
          projectPath: project.path,
          agentId: callerRole || "growth",
          productTruth: bundle?.productTruth,
        });
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Deduplicated ICP Leads Store (GET/POST /api/projects/:name/company/leads)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/leads\/?$/)) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        if (req.method === "GET") {
          const stage = url.searchParams.get("stage") || undefined;
          const minScoreRaw = url.searchParams.get("minScore");
          const minScore = minScoreRaw ? Number(minScoreRaw) : undefined;
          const query = url.searchParams.get("q") || undefined;
          const leads = await listLeads(project.path, { stage, minScore, query });
          return Response.json({ count: leads.length, leads }, { headers: CORS_HEADERS });
        }
        if (req.method === "POST") {
          const callerRole = req.headers.get("x-crbn-agent-role")?.trim();
          if (callerRole && !isCliToolAllowedForRole("crbn-leads", callerRole)) {
            return Response.json(
              { detail: `Role '${callerRole}' is not permitted to invoke crbn-leads.` },
              { status: 403, headers: CORS_HEADERS }
            );
          }
          const body = (await req.json().catch(() => ({}))) as {
            action?: "discover" | "enrich" | "upsert" | "suppress" | "list" | "sync-crm" | "sync_crm" | "sync";
            query?: string;
            limit?: number;
            target?: string;
            domain?: string;
            lead?: LeadUpsertInput;
            leads?: LeadUpsertInput[];
            stage?: string;
            minScore?: number;
            provider?: "hubspot" | "attio";
          };
          const action = body.action || "list";
          if (action === "discover") {
            const res = await discoverLeads(project.path, body.query || "", { limit: body.limit });
            companyService.scheduleContextSync(project.path, project.name, undefined, 400);
            return Response.json(res, { headers: CORS_HEADERS });
          }
          if (action === "enrich") {
            const res = await enrichLead(project.path, body.target || body.domain || "");
            if (res.enriched) {
              companyService.scheduleContextSync(project.path, project.name, undefined, 400);
            }
            return Response.json(res, { status: res.enriched ? 200 : 400, headers: CORS_HEADERS });
          }
          if (action === "upsert") {
            const list = Array.isArray(body.leads)
              ? body.leads
              : body.lead
              ? [body.lead]
              : [];
            const res = await upsertLeads(project.path, list);
            companyService.scheduleContextSync(project.path, project.name, undefined, 400);
            return Response.json(res, { headers: CORS_HEADERS });
          }
          if (action === "suppress") {
            const rawBody = body as Record<string, unknown>;
            const res = await suppressLead(project.path, {
              email: typeof rawBody.email === "string" ? rawBody.email : undefined,
              domain: typeof rawBody.domain === "string" ? rawBody.domain : body.target,
              reason: typeof rawBody.reason === "string" ? rawBody.reason : "do_not_contact",
            });
            return Response.json(res, { headers: CORS_HEADERS });
          }
          if (action === "sync-crm" || action === "sync_crm" || action === "sync") {
            const res = await syncLeadsToCrm(project.path, { provider: body.provider });
            return Response.json(res, { headers: CORS_HEADERS });
          }
          const leads = await listLeads(project.path, {
            stage: body.stage,
            minScore: body.minScore,
            query: body.query,
          });
          return Response.json({ count: leads.length, leads }, { headers: CORS_HEADERS });
        }
        return Response.json({ detail: "Method not allowed" }, { status: 405, headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Capability Readiness Machine (GET /api/projects/:name/company/readiness)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/readiness\/?$/) &&
      req.method === "GET"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const sessionHint = extractAgentaSessionHint(req);
      try {
        const project = await projectManager.getProject(projectName);
        const readiness = await companyService.getCompanyReadiness(
          project.path,
          project.name,
          sessionHint
        );
        return Response.json(readiness, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Preview Loopback TCP Port Probe (GET /api/preview/probe) — eliminates browser ERR_CONNECTION_REFUSED & 404 console spam
    if (
      (url.pathname === "/api/preview/probe" || url.pathname === "/api/preview/probe/") &&
      req.method === "GET"
    ) {
      const probe = await probePreviewEndpoints({
        frontendUrl: url.searchParams.get("frontendUrl"),
        frontendPort: url.searchParams.get("frontendPort"),
        backendUrl: url.searchParams.get("backendUrl"),
        backendPort: url.searchParams.get("backendPort"),
      });
      return Response.json(probe, { headers: CORS_HEADERS });
    }
    // Projects: Pre-Ad Landing Page & Pixel Check (POST /api/projects/:name/company/ads/preflight)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/ads\/preflight\/?$/) &&
      req.method === "POST"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const body = (await req.json().catch(() => ({}))) as {
          campaign?: Partial<AdCampaignPayload>;
          maxDailyCapUsd?: number;
          autoDispatchWiring?: boolean;
        };
        const bundle = await buildProjectContextBundle(project.path, project.name);
        const preflight = await runPreAdPreflightCheck({
          productTruth: bundle.productTruth,
          campaign: body.campaign || {},
          maxDailyCapUsd: body.maxDailyCapUsd,
        });
        let wiringDispatch: { dispatched: boolean; queued?: boolean; reason?: string } | null = null;
        if (!preflight.passed && body.autoDispatchWiring && preflight.engineeringWiringTask) {
          wiringDispatch = await companyService.dispatchTaskToEngineering({
            projectPath: project.path,
            projectName: project.name,
            promptText: `${preflight.engineeringWiringTask.title}\n\n${preflight.engineeringWiringTask.description}`,
          });
        }
        return Response.json(
          { ...preflight, wiringDispatch },
          { status: preflight.passed ? 200 : 422, headers: CORS_HEADERS }
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: List Staged/Active Paid Ad Campaigns (GET /api/projects/:name/company/ads/campaigns)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/ads\/campaigns\/?$/) &&
      req.method === "GET"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const campaigns = await listAdCampaigns(project.path);
        return Response.json({ count: campaigns.length, campaigns }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Paid Ad CTR/CPA Kill-Switch Evaluation (POST /api/projects/:name/company/ads/kill-switch)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/ads\/kill-switch\/?$/) &&
      req.method === "POST"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const body = (await req.json().catch(() => ({}))) as {
          campaignId?: string;
          metrics?: AdVariantMetricsInput[];
        };
        if (!body.campaignId) {
          return Response.json({ detail: "campaignId is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const evalRes = await evaluateAdKillSwitch(
          project.path,
          body.campaignId,
          Array.isArray(body.metrics) ? body.metrics : [],
          { emitEvent: false }
        );
        if (!evalRes) {
          return Response.json({ detail: `Campaign not found: ${body.campaignId}` }, { status: 404, headers: CORS_HEADERS });
        }
        if (evalRes.auto_paused.length > 0) {
          companyService.emitUiEvent({
            type: "ad_kill_switch_triggered",
            project: project.name,
            campaignId: evalRes.campaign_id,
            autoPaused: evalRes.auto_paused,
            timestamp: Date.now(),
          });
          await companyService
            .emitProjectCompanyEvent(project.path, project.name, {
              topic: "ad.kill_switch_triggered",
              producer: "growth",
              payload: {
                campaign_id: evalRes.campaign_id,
                campaign_status: evalRes.campaign_status,
                auto_paused: evalRes.auto_paused,
              },
            })
            .catch(() => {});
        }
        return Response.json(evalRes, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Scheduled Batch Ad Kill-Switch Health Check (POST /api/projects/:name/company/ads/health-check)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/ads\/health-check\/?$/) &&
      req.method === "POST"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const body = (await req.json().catch(() => ({}))) as {
          metricsByCampaignId?: Record<string, AdVariantMetricsInput[]>;
        };
        const result = await companyService.runScheduledAdHealthCheck(
          project.path,
          project.name,
          body.metricsByCampaignId || {}
        );
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Company Event Bus (GET/POST /api/projects/:name/company/events)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/events\/?$/)) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        if (req.method === "GET") {
          const topic = url.searchParams.get("topic") || undefined;
          const limitRaw = url.searchParams.get("limit");
          const limit = limitRaw ? Number(limitRaw) : undefined;
          const res = await listCompanyEvents(project.path, { topic, limit });
          return Response.json(res, { headers: CORS_HEADERS });
        }
        if (req.method === "POST") {
          const body = (await req.json().catch(() => ({}))) as {
            topic?: string;
            producer?: string;
            payload?: Record<string, unknown>;
            hop_count?: number;
            correlation_id?: string;
          };
          const rawTopic = String(body.topic || "").trim() as CompanyEventTopic;
          if (!(rawTopic in EVENT_SUBSCRIBERS_BY_TOPIC)) {
            return Response.json(
              { detail: `Unsupported company event topic: "${body.topic || ""}"` },
              { status: 400, headers: CORS_HEADERS }
            );
          }
          const evt = await companyService.emitProjectCompanyEvent(project.path, project.name, {
            topic: rawTopic,
            producer: body.producer || "system",
            payload: body.payload,
            hop_count: body.hop_count,
            correlation_id: body.correlation_id,
          });
          return Response.json(
            { event: evt },
            { status: evt.status === "dead_lettered" ? 422 : 200, headers: CORS_HEADERS }
          );
        }
        return Response.json({ detail: "Method not allowed" }, { status: 405, headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Governance Policy & Spend Ledger Summary (GET /api/projects/:name/company/governance)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/governance\/?$/) &&
      req.method === "GET"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const status = await companyService.getCompanyGovernanceStatus(project.path);
        return Response.json(status, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Record Spend Entry & Evaluate Circuit Breaker (POST /api/projects/:name/company/spend)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/spend\/?$/) &&
      req.method === "POST"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const body = (await req.json().catch(() => ({}))) as {
          agentId?: string;
          category?: SpendCategory;
          amountUsd?: number;
          tokens?: number;
          detail?: string;
        };
        const category: SpendCategory =
          body.category === "media" || body.category === "ads" ? body.category : "llm";
        const res = await companyService.recordCompanySpend(project.path, project.name, {
          agentId: body.agentId || "ops",
          category,
          amountUsd: Number(body.amountUsd || 0),
          tokens: body.tokens,
          detail: body.detail,
        });
        return Response.json(res, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Hybrid Local <-> Cloud Git Sync Lease Heartbeat (POST /api/projects/:name/company/git-sync/lease)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/git-sync\/lease\/?$/) &&
      req.method === "POST"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const body = (await req.json().catch(() => ({}))) as {
          holder?: string;
          ttlMs?: number;
        };
        const lease = await renewWorkspaceActiveLease(
          project.path,
          body.holder || "local_studio",
          body.ttlMs
        );
        return Response.json({ lease }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: 3-State Morning Wake-Up Sync Status (GET /api/projects/:name/company/git-sync/status)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/git-sync\/status\/?$/) &&
      req.method === "GET"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const status = await inspectWakeupSyncState(project.path);
        return Response.json(status, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: 3-State Morning Wake-Up Sync Actions (POST /api/projects/:name/company/git-sync/reconcile)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/git-sync\/reconcile\/?$/) &&
      req.method === "POST"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const body = (await req.json().catch(() => ({}))) as {
          action?: WakeupSyncAction;
          branchRef?: string;
        };
        if (!body.action) {
          return Response.json({ detail: "action is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const res = await applyWakeupSyncAction(project.path, {
          action: body.action,
          branchRef: body.branchRef,
        });
        return Response.json(res, {
          status: res.success ? 200 : 409,
          headers: CORS_HEADERS,
        });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Dispatch Task to Local Engineering Agent (POST /api/projects/:name/company/dispatch-engineering)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/dispatch-engineering\/?$/) &&
      req.method === "POST"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const callerRole = req.headers.get("x-crbn-agent-role")?.trim();
        if (callerRole && !isCliToolAllowedForRole("crbn-engineering", callerRole)) {
          return Response.json(
            { detail: `Role '${callerRole}' is not permitted to invoke crbn-engineering.` },
            { status: 403, headers: CORS_HEADERS }
          );
        }
        const project = await projectManager.getProject(projectName);
        const body = (await req.json().catch(() => ({}))) as {
          prompt?: string;
          description?: string;
          title?: string;
          taskId?: string;
        };
        const promptText =
          (typeof body.prompt === "string" && body.prompt.trim()) ||
          [body.title, body.description].filter(Boolean).join("\n\n").trim();
        const result = await companyService.dispatchTaskToEngineering({
          projectPath: project.path,
          projectName: project.name,
          promptText,
          taskId: typeof body.taskId === "string" ? body.taskId : undefined,
        });
        return Response.json(result, {
          status: result.dispatched ? 200 : 409,
          headers: CORS_HEADERS,
        });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Set or Clear Live Deployment URL (PATCH /api/projects/:name/company/live-url)
    if (
      url.pathname.match(/^\/api\/projects\/[^/]+\/company\/live-url\/?$/) &&
      req.method === "PATCH"
    ) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const body = (await req.json().catch(() => ({}))) as { live_url?: string | null; url?: string | null };
        const rawUrl = body.live_url !== undefined ? body.live_url : body.url ?? null;
        const updatedProject = await projectManager.setLiveUrl(projectName, rawUrl);
        companyService.invalidateProjectDeploymentCache(rawUrl);
        const bundle = await buildProjectContextBundle(updatedProject.path, updatedProject.name, undefined, undefined, undefined, {
          probeDeployment: Boolean(updatedProject.live_url),
        });
        companyService.scheduleContextSync(updatedProject.path, updatedProject.name, undefined, 250);
        return Response.json(
          {
            success: true,
            live_url: updatedProject.live_url ?? null,
            deployment: bundle.productTruth.deployment,
            stage: bundle.productTruth.stage,
          },
          { headers: CORS_HEADERS }
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Multi-Agent Blackboard Proxy (/api/projects/:name/company/blackboard/*)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/blackboard(\/.*)?$/)) {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const subPath = "/" + parts.slice(6).join("/") + (url.search || "");
      const sessionHint = extractAgentaSessionHint(req);
      try {
        const project = await projectManager.getProject(projectName);
        const body =
          req.method !== "GET" && req.method !== "HEAD"
            ? await req.json().catch(() => undefined)
            : undefined;
        const result = await companyService.proxyBlackboardRequest(
          project.path,
          subPath,
          req.method,
          body,
          sessionHint
        );
        return Response.json(result.data, {
          status: result.status,
          headers: CORS_HEADERS,
        });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    // Internal Media Proxy (/api/media-proxy -> TTS & text-free background image generation with Zero-Slop guard)
    if (
      (url.pathname === "/api/media-proxy" || url.pathname === "/api/media-proxy/") &&
      req.method === "POST"
    ) {
      if (!verifyInternalLlmProxyAuth(req, url.pathname)) {
        return Response.json(
          { error: "unauthorized", detail: "Valid internal bearer token required." },
          { status: 401, headers: CORS_HEADERS }
        );
      }
      const body = (await req.json().catch(() => ({}))) as {
        action?: "tts" | "bg-image" | "music" | "ai-clip" | "models";
        text?: string;
        voice?: string;
        prompt?: string;
        progression?: string;
        aspect?: string;
        durationSec?: number;
        model?: string;
        size?: string;
        referenceImageRelPath?: string;
        outRelPath?: string;
        projectName?: string;
        agentId?: string;
        overrideBudget?: boolean;
      };
      const validActions = {
        tts: "tts",
        "bg-image": "bg-image",
        music: "music",
        "ai-clip": "ai-clip",
        models: "models",
      } as const;
      const action = validActions[body.action || "tts"] || "tts";
      const mediaCallerRole = req.headers.get("x-crbn-agent-role")?.trim();
      if (mediaCallerRole && !isCliToolAllowedForRole("crbn-media", mediaCallerRole)) {
        return Response.json(
          { error: "forbidden", detail: `Role '${mediaCallerRole}' is not permitted to invoke crbn-media.` },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      const targetProjectName =
        body.projectName || req.headers.get("x-crbn-project") || undefined;
      let resolvedProjectPath: string | null = null;
      let budgetSnapshot: { spentUsd: number; capUsd: number; remainingUsd: number } | null = null;
      if (targetProjectName) {
        const proj = await projectManager.getProject(targetProjectName).catch(() => null);
        if (proj) {
          resolvedProjectPath = proj.path;
        }
      }
      const estimatedMediaCost = estimateGeminiStudioCostUsd({
        action,
        model: body.model,
        durationSec: body.durationSec,
      });
      if (resolvedProjectPath) {
        const [policy, dailySpend] = await Promise.all([
          loadProjectPolicyConfig(resolvedProjectPath),
          getDailySpendSummary(resolvedProjectPath),
        ]);
        budgetSnapshot = {
          spentUsd: dailySpend.by_category.media,
          capUsd: policy.daily_media_cap_usd,
          remainingUsd: Math.max(
            0,
            Number((policy.daily_media_cap_usd - dailySpend.by_category.media).toFixed(2))
          ),
        };
        if (
          action !== "models" &&
          body.overrideBudget !== true &&
          req.headers.get("x-crbn-override-budget") !== "true"
        ) {
          const gate = evaluatePolicyGate({
            action: "media_proxy",
            policy,
            dailySpend,
            estimatedCostUsd: estimatedMediaCost,
          });
          if (!gate.allowed_autonomous) {
            return Response.json(
              {
                error: "budget_cap_exceeded",
                detail: `${gate.reason} Queue a Founder approval via '.tools/bin/blackboard approval-request' if higher spend is needed.`,
                estimatedCostUsd: estimatedMediaCost,
                dailySpend,
              },
              { status: 429, headers: CORS_HEADERS }
            );
          }
        }
      }

      let referenceImageBytes: Uint8Array | undefined;
      let referenceImageMimeType: string | undefined;
      if (body.referenceImageRelPath && resolvedProjectPath) {
        const cleanRef = body.referenceImageRelPath
          .replace(/^agent-files\/+/, "")
          .replace(/^\/+/, "");
        if (cleanRef && !cleanRef.includes("..")) {
          const safeRoot = path.resolve(resolvedProjectPath);
          const refAbs = path.resolve(resolvedProjectPath, cleanRef);
          if (refAbs.startsWith(safeRoot + path.sep) && fsSync.existsSync(refAbs)) {
            referenceImageBytes = new Uint8Array(await fs.readFile(refAbs));
            referenceImageMimeType = getMediaMimeType(refAbs) || "image/png";
          }
        }
      }

      const proxyRes = await handleMediaProxyRequest({
        action,
        text: body.text,
        voice: body.voice,
        prompt: body.prompt,
        progression: body.progression,
        aspect: body.aspect,
        durationSec: body.durationSec,
        model: body.model,
        size: body.size,
        referenceImageBytes,
        referenceImageMimeType,
        projectPath: resolvedProjectPath || undefined,
        modelsService,
      });

      if (action === "models" && proxyRes.status === 200 && typeof proxyRes.body === "string") {
        try {
          const parsedCaps = JSON.parse(proxyRes.body) as Record<string, unknown>;
          return Response.json(
            {
              ...parsedCaps,
              ...(budgetSnapshot ? { dailyMediaBudget: budgetSnapshot } : {}),
            },
            { headers: CORS_HEADERS }
          );
        } catch {}
      }

      let savedKeyframeRelPath: string | null = null;
      if (
        proxyRes.status === 200 &&
        resolvedProjectPath &&
        targetProjectName &&
        action !== "models"
      ) {
        if (estimatedMediaCost > 0) {
          await companyService
            .recordCompanySpend(resolvedProjectPath, targetProjectName, {
              agentId: body.agentId || "creative",
              category: "media",
              amountUsd: estimatedMediaCost,
              detail: `media-proxy:${action}${proxyRes.modelUsed ? `:${proxyRes.modelUsed}` : ""}`,
            })
            .catch(() => {});
        }
        if (action === "ai-clip" && proxyRes.keyframePngBytes && body.outRelPath) {
          const cleanOut = body.outRelPath.replace(/^agent-files\/+/, "").replace(/^\/+/, "");
          const canonicalClipRel = cleanOut.startsWith("company/")
            ? cleanOut
            : `company/${cleanOut}`;
          const kfRel = canonicalClipRel.replace(/\.[^.]+$/, "") + "-keyframe-mid.png";
          const upKf = await companyService
            .uploadDepartmentMediaAsset(
              resolvedProjectPath,
              targetProjectName,
              "growth",
              kfRel,
              proxyRes.keyframePngBytes
            )
            .catch(() => null);
          savedKeyframeRelPath = upKf?.path || kfRel;
        }
      }
      return new Response(proxyRes.body, {
        status: proxyRes.status,
        headers: {
          ...CORS_HEADERS,
          "Content-Type": proxyRes.contentType,
          ...(savedKeyframeRelPath ? { "X-Crbn-Keyframe-Path": savedKeyframeRelPath } : {}),
          ...(proxyRes.modelUsed ? { "X-Crbn-Media-Model": proxyRes.modelUsed } : {}),
          ...(proxyRes.modeUsed ? { "X-Crbn-Media-Mode": proxyRes.modeUsed } : {}),
        },
      });
    }
    // OAuth-to-Agenta LLM Gateway Proxy (/api/llm-proxy/v1/* -> pi-harness AuthGatewayRouter /v1/*)
    // Direct Workspace Tool Bridge (/api/llm-proxy/[p/:project/][v1/]workspace-tool)
    const wsToolMatch = url.pathname.match(
      /^\/api\/llm-proxy(?:\/p\/([^/]+))?(?:\/v1)?\/workspace-tool\/?$/
    );
    if (wsToolMatch && req.method === "POST") {
      if (!verifyInternalLlmProxyAuth(req, url.pathname)) {
        return Response.json(
          { ok: false, isError: true, error: "Unauthorized workspace bridge token" },
          { status: 401, headers: CORS_HEADERS }
        );
      }
      try {
        const body = (await req.json().catch(() => ({}))) as {
          project?: string;
          agentId?: string;
          tool?: string;
          input?: Record<string, unknown>;
          acceptAsyncJob?: boolean;
          idempotencyKey?: string;
        };
        const targetProjectName =
          (wsToolMatch[1] ? decodeURIComponent(wsToolMatch[1]) : "") ||
          (typeof body.project === "string" ? body.project.trim() : "") ||
          req.headers.get("x-crbn-project") ||
          "";
        if (!targetProjectName) {
          return Response.json(
            { ok: false, isError: true, error: "Missing target project name" },
            { status: 400, headers: CORS_HEADERS }
          );
        }
        const project = await projectManager.getProject(targetProjectName).catch(() => null);
        if (!project) {
          return Response.json(
            { ok: false, isError: true, error: `Workspace '${targetProjectName}' not found` },
            { status: 404, headers: CORS_HEADERS }
          );
        }
        const toolName = (typeof body.tool === "string" ? body.tool.trim() : "") as WorkspaceToolName;
        const actorAgentId =
          (typeof body.agentId === "string" && body.agentId.trim()) ||
          req.headers.get("x-crbn-agent") ||
          "ops";

        const executor = new LocalWorkspaceExecutor({
          projectPath: project.path,
          projectName: project.name,
          onFileMutated: async (notice) => {
            if (notice.dashboardDept) {
              const dash = await companyService
                .getDepartmentDashboard(project.path, project.name, notice.dashboardDept)
                .catch(() => null);
              if (dash?.dashboard) {
                const wsPayload = {
                  type: "company_dashboard_updated",
                  project: project.name,
                  department: notice.dashboardDept,
                  dashboard: dash.dashboard,
                  timestamp: Date.now(),
                };
                for (const send of activeSockets) {
                  send(wsPayload);
                }
              }
            }
            const ts = Date.now();
            for (const send of activeSockets) {
              send({
                type: "workspace_files_changed",
                project: project.name,
                paths: [notice.relPath],
                actor: notice.actorAgentId,
                timestamp: ts,
              });
              send({
                type: "file_changed",
                project: project.name,
                file: notice.relPath,
                timestamp: ts,
              });
            }
          },
        });
        const result = await executor.execute({
          tool: toolName,
          input: body.input && typeof body.input === "object" ? body.input : {},
          actorAgentId,
          acceptAsyncJob: Boolean(body.acceptAsyncJob),
          idempotencyKey:
            typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined,
        });
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          {
            ok: false,
            isError: true,
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }
    const llmProxyProjectMatch = url.pathname.match(/^\/api\/llm-proxy\/p\/([^/]+)(\/v1(?:\/.*)?)$/);
    if (url.pathname.startsWith("/api/llm-proxy/v1") || llmProxyProjectMatch) {
      try {
        const meterProjectName =
          (llmProxyProjectMatch ? decodeURIComponent(llmProxyProjectMatch[1]) : undefined) ||
          req.headers.get("x-crbn-project") ||
          url.searchParams.get("project") ||
          undefined;
        const meterAgentId = req.headers.get("x-crbn-agent") || "ops";
        const meterProj = meterProjectName
          ? await projectManager.getProject(meterProjectName).catch(() => null)
          : null;
        if (
          meterProj &&
          req.method === "POST" &&
          req.headers.get("x-crbn-override-budget") !== "true"
        ) {
          const dailySpend = await getDailySpendSummary(meterProj.path).catch(() => null);
          if (dailySpend?.circuit_breaker_tripped) {
            return Response.json(
              {
                error: {
                  message: `Daily budget circuit breaker active ($${dailySpend.total_usd.toFixed(2)} / $${dailySpend.daily_cap_usd.toFixed(2)}).`,
                  type: "budget_cap_exceeded",
                },
              },
              { status: 429, headers: CORS_HEADERS }
            );
          }
        }
        const [router, registry, configuredEffort] = await Promise.all([
          getOAuthLlmGatewayRouter(),
          modelsService.getRegistry(),
          modelsService.getSelectedReasoningEffort(),
        ]);
        const rewrittenPath = llmProxyProjectMatch
          ? llmProxyProjectMatch[2]
          : url.pathname.slice("/api/llm-proxy".length) || "/v1/models";
        const rewrittenUrl = new URL(rewrittenPath + (url.search || ""), url.origin);
        const forwardedReq = new Request(rewrittenUrl.toString(), {
          method: req.method,
          headers: req.headers,
          body: req.method !== "GET" && req.method !== "HEAD" ? req.body : undefined,
          signal: req.signal,
        });
        const preparedReq = await prepareStudioParityGatewayRequest(
          forwardedReq,
          registry,
          configuredEffort
        );
        const proxyResp = await router.route(preparedReq, "agenta-runner");
        if (meterProj && proxyResp.ok && proxyResp.body) {
          {
            const ct = (proxyResp.headers.get("content-type") || "").toLowerCase();
            const [clientStream, tapStream] = proxyResp.body.tee();
            void (async () => {
              try {
                const rawText = await new Response(tapStream).text();
                let usage = null;
                if (ct.includes("application/json")) {
                  usage = extractLlmUsageFromPayload(JSON.parse(rawText));
                } else if (ct.includes("text/event-stream")) {
                  const lines = rawText.split("\n");
                  for (let i = lines.length - 1; i >= 0; i--) {
                    const line = lines[i].trim();
                    if (!line.startsWith("data:") || line === "data: [DONE]") continue;
                    try {
                      const parsed = JSON.parse(line.slice(5).trim());
                      const found = extractLlmUsageFromPayload(parsed);
                      if (found) {
                        usage = found;
                        break;
                      }
                    } catch {}
                  }
                }
                if (usage) {
                  const costUsd = estimateLlmCostUsd(
                    usage.model,
                    usage.promptTokens,
                    usage.completionTokens
                  );
                  if (costUsd > 0) {
                    await companyService.recordCompanySpend(meterProj.path, meterProj.name, {
                      agentId: meterAgentId,
                      category: "llm",
                      amountUsd: costUsd,
                      tokens: usage.totalTokens,
                      detail: `llm-proxy:${usage.model}`,
                    });
                  }
                }
              } catch {}
            })();
            return new Response(clientStream, {
              status: proxyResp.status,
              headers: proxyResp.headers,
            });
          }
        }
        return proxyResp;
      } catch (err) {
        return Response.json(
          { error: { message: err instanceof Error ? err.message : String(err), type: "server_error" } },
          { status: 500, headers: CORS_HEADERS }
        );
      }
    }


    // Projects: Open in Finder
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/open-in-finder$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        await projectManager.openInFinder(projectName);
        return Response.json({ status: "opened" }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 404, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Chat History
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/chat$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const history = await ChatHistoryManager.loadHistory(project.path);
        return Response.json(
          { history, ui_events: history.ui_events },
          { headers: CORS_HEADERS },
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 404, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Engineering Composer Slash Commands & Skills Discovery
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/engineering-commands$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const bridge = activeBridges.get(projectName);
        const commands = await listEngineeringSlashCommands({
          session: bridge?.getAgentSession() ?? null,
          projectPath: project.path,
        });
        return Response.json({ commands }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err), commands: [] },
          { status: 404, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Engineering Composer `@` File, Folder & Internal URI Autocomplete
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/engineering-autocomplete$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const query = url.searchParams.get("q") || "";
      const limit = Math.min(80, Math.max(5, Number(url.searchParams.get("limit") || 40)));
      try {
        const project = await projectManager.getProject(projectName);
        const bridge = activeBridges.get(projectName);
        const items = await autocompleteEngineeringAtToken({
          projectPath: project.path,
          query,
          session: bridge?.getAgentSession() ?? null,
          limit,
        });
        return Response.json({ items }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err), items: [] },
          { status: 404, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Checkpoints Timeline
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/checkpoints$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const steps = await CheckpointManager.getCheckpoints(project.path);
        return Response.json({ steps }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 404, headers: CORS_HEADERS },
        );
      }
    }
    // Projects: MCP Config & Status
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/mcp$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const isGlobal = !projectName || projectName === "_global" || projectName === "global";
        const mcpConfigPath = isGlobal
          ? path.join(os.homedir(), ".omp", "agent", "mcp.json")
          : path.join((await projectManager.getProject(projectName)).path, ".omp", "mcp.json");

        const config = await readMCPConfigFile(mcpConfigPath);
        const activeBridge = isGlobal ? undefined : activeBridges.get(projectName);
        const runtimeStatus = activeBridge ? activeBridge.getMcpStatus() : { servers: [] };

        const configuredServers = config.mcpServers || {};
        const disabledSet = new Set(config.disabledServers || []);
        const runtimeMap = new Map(runtimeStatus.servers.map((s) => [s.name, s]));

        const servers = Object.entries(configuredServers).map(([name, srvConfig]) => {
          const rt = runtimeMap.get(name);
          const isDisabled = disabledSet.has(name) || (srvConfig as MCPServerConfig).enabled === false;
          return {
            name,
            config: srvConfig,
            disabled: isDisabled,
            status: isDisabled ? "disabled" : (rt?.status || (isGlobal ? "configured" : "disconnected")),
            tools: rt?.tools || [],
            source: isGlobal ? "global" : "project",
          };
        });

        if (!isGlobal) {
          for (const rt of runtimeStatus.servers) {
            if (!configuredServers[rt.name]) {
              servers.push({
                name: rt.name,
                config: (rt.config as MCPServerConfig) || undefined,
                disabled: false,
                status: rt.status,
                tools: rt.tools,
                source: "global",
              });
            }
          }
        }

        return Response.json(
          {
            project: projectName,
            config,
            servers,
            runtime_active: Boolean(activeBridge),
          },
          { headers: CORS_HEADERS },
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 404, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Add or update MCP server
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/mcp\/servers$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const body = (await req.json()) as { name?: string; config?: MCPServerConfig };
        if (!body.name || !body.config) {
          return Response.json(
            { detail: "Server 'name' and 'config' are required" },
            { status: 400, headers: CORS_HEADERS },
          );
        }
        const nameErr = validateServerName(body.name);
        if (nameErr) {
          return Response.json({ detail: nameErr }, { status: 400, headers: CORS_HEADERS });
        }
        const isGlobal = !projectName || projectName === "_global" || projectName === "global";
        const mcpConfigPath = isGlobal
          ? path.join(os.homedir(), ".omp", "agent", "mcp.json")
          : path.join((await projectManager.getProject(projectName)).path, ".omp", "mcp.json");
        await updateMCPServer(mcpConfigPath, body.name, body.config);

        const activeBridge = activeBridges.get(projectName);
        if (activeBridge) {
          await activeBridge.reloadMcp().catch(() => {});
        }

        return Response.json({ success: true, name: body.name }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Delete MCP server
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/mcp\/servers\/[^/]+$/) && req.method === "DELETE") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const serverName = decodeURIComponent(parts[5]);
      try {
        const isGlobal = !projectName || projectName === "_global" || projectName === "global";
        const mcpConfigPath = isGlobal
          ? path.join(os.homedir(), ".omp", "agent", "mcp.json")
          : path.join((await projectManager.getProject(projectName)).path, ".omp", "mcp.json");
        await removeMCPServer(mcpConfigPath, serverName);

        const activeBridge = activeBridges.get(projectName);
        if (activeBridge) {
          await activeBridge.reloadMcp().catch(() => {});
        }

        return Response.json({ success: true, removed: serverName }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Toggle MCP server disabled/enabled
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/mcp\/servers\/[^/]+\/toggle$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const serverName = decodeURIComponent(parts[5]);
      try {
        const body = (await req.json()) as { disabled?: boolean };
        const isGlobal = !projectName || projectName === "_global" || projectName === "global";
        const mcpConfigPath = isGlobal
          ? path.join(os.homedir(), ".omp", "agent", "mcp.json")
          : path.join((await projectManager.getProject(projectName)).path, ".omp", "mcp.json");
        if (isGlobal) {
          await setServerDisabled(mcpConfigPath, serverName, Boolean(body.disabled));
        } else {
          const config = await readMCPConfigFile(mcpConfigPath);
          const srv = config.mcpServers?.[serverName];
          if (srv) {
            await updateMCPServer(mcpConfigPath, serverName, {
              ...srv,
              enabled: !body.disabled,
            });
          }
          await setServerDisabled(mcpConfigPath, serverName, Boolean(body.disabled));
        }

        const activeBridge = activeBridges.get(projectName);
        if (activeBridge) {
          await activeBridge.reloadMcp().catch(() => {});
        }

        return Response.json(
          { success: true, name: serverName, disabled: Boolean(body.disabled) },
          { headers: CORS_HEADERS },
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Reload MCP servers
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/mcp\/reload$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const activeBridge = activeBridges.get(projectName);
        if (activeBridge) {
          const status = await activeBridge.reloadMcp();
          return Response.json({ success: true, ...status }, { headers: CORS_HEADERS });
        }
        return Response.json({ success: true, message: "No active session to reload" }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: List Installed Plugins
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/plugins$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const isGlobal = !projectName || projectName === "_global" || projectName === "global";
        const projectPath = isGlobal ? undefined : (await projectManager.getProject(projectName)).path;
        const plugins = await pluginsService.listInstalledPlugins(projectPath);
        return Response.json({ project: projectName, plugins }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Install Plugin
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/plugins\/install$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const body = (await req.json()) as { spec?: string; type?: PluginSourceType; scope?: PluginScope };
        if (!body.spec) {
          return Response.json({ detail: "Plugin 'spec' is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const isGlobal = !projectName || projectName === "_global" || projectName === "global";
        const projectPath = isGlobal ? undefined : (await projectManager.getProject(projectName)).path;
        const result = await pluginsService.installPlugin({
          spec: body.spec,
          type: body.type,
          scope: isGlobal ? "user" : (body.scope || "project"),
          projectPath,
        });

        const activeBridge = isGlobal ? undefined : activeBridges.get(projectName);
        if (activeBridge) {
          await activeBridge.reloadPlugins().catch(() => {});
        }

        return Response.json({ success: true, ...result }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Toggle Plugin
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/plugins\/[^/]+\/toggle$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const pluginId = decodeURIComponent(parts[5]);
      try {
        const body = (await req.json()) as { enabled?: boolean; scope?: PluginScope };
        const isGlobal = !projectName || projectName === "_global" || projectName === "global";
        const projectPath = isGlobal ? undefined : (await projectManager.getProject(projectName)).path;
        const result = await pluginsService.togglePlugin({
          id: pluginId,
          enabled: Boolean(body.enabled),
          scope: isGlobal ? "user" : body.scope,
          projectPath,
        });

        const activeBridge = isGlobal ? undefined : activeBridges.get(projectName);
        if (activeBridge) {
          await activeBridge.reloadPlugins().catch(() => {});
        }

        return Response.json({ success: true, ...result }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Upgrade Plugin
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/plugins\/[^/]+\/upgrade$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const pluginId = decodeURIComponent(parts[5]);
      try {
        const body = (await req.json().catch(() => ({}))) as { scope?: PluginScope };
        const isGlobal = !projectName || projectName === "_global" || projectName === "global";
        const projectPath = isGlobal ? undefined : (await projectManager.getProject(projectName)).path;
        const result = await pluginsService.upgradePlugin({
          id: pluginId,
          scope: isGlobal ? "user" : body.scope,
          projectPath,
        });

        const activeBridge = isGlobal ? undefined : activeBridges.get(projectName);
        if (activeBridge) {
          await activeBridge.reloadPlugins().catch(() => {});
        }

        return Response.json({ success: true, ...result }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Delete / Uninstall Plugin
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/plugins\/[^/]+$/) && req.method === "DELETE") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const pluginId = decodeURIComponent(parts[5]);
      try {
        const scope = (url.searchParams.get("scope") as PluginScope) || undefined;
        const isGlobal = !projectName || projectName === "_global" || projectName === "global";
        const projectPath = isGlobal ? undefined : (await projectManager.getProject(projectName)).path;
        const result = await pluginsService.uninstallPlugin({
          id: pluginId,
          scope: isGlobal ? "user" : scope,
          projectPath,
        });

        const activeBridge = isGlobal ? undefined : activeBridges.get(projectName);
        if (activeBridge) {
          await activeBridge.reloadPlugins().catch(() => {});
        }

        return Response.json({ success: true, ...result }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Reload Plugins
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/plugins\/reload$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const activeBridge = activeBridges.get(projectName);
        if (activeBridge) {
          const status = await activeBridge.reloadPlugins();
          return Response.json({ success: true, ...status }, { headers: CORS_HEADERS });
        }
        return Response.json({ success: true, message: "No active session to reload" }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }

    // Marketplaces: List
    if (url.pathname === "/api/marketplaces" && req.method === "GET") {
      try {
        const marketplaces = await pluginsService.listMarketplaces();
        return Response.json({ marketplaces }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }

    // Marketplaces: Add
    if (url.pathname === "/api/marketplaces" && req.method === "POST") {
      try {
        const body = (await req.json()) as { source?: string };
        if (!body.source) {
          return Response.json({ detail: "Marketplace 'source' is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const result = await pluginsService.addMarketplace(body.source);
        return Response.json({ success: true, ...result }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Marketplaces: Remove
    if (url.pathname.match(/^\/api\/marketplaces\/[^/]+$/) && req.method === "DELETE") {
      const name = decodeURIComponent(url.pathname.split("/")[3]);
      try {
        const result = await pluginsService.removeMarketplace(name);
        return Response.json({ success: true, ...result }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Marketplaces: Update Catalogs
    if (url.pathname === "/api/marketplaces/update" && req.method === "POST") {
      try {
        const name = url.searchParams.get("name") || undefined;
        const result = await pluginsService.updateMarketplaces(name);
        return Response.json({ success: true, ...result }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }

    // Marketplaces: Discover / Browse Available Plugins
    // Marketplaces: Discover / Browse Available Plugins
    if (url.pathname === "/api/marketplaces/discover" && req.method === "GET") {
      try {
        const marketplace = url.searchParams.get("marketplace") || undefined;
        const query = url.searchParams.get("q") || undefined;
        const projectName = url.searchParams.get("project") || undefined;
        let projectPath: string | undefined;
        if (projectName && projectName !== "_global") {
          const proj = await projectManager.getProject(projectName).catch(() => null);
          if (proj) projectPath = proj.path;
        }
        const plugins = await pluginsService.discoverMarketplacePlugins({ marketplace, query, projectPath });
        return Response.json({ plugins }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: CORS_HEADERS },
        );
      }
    }


    // Projects: List Branches
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/branches$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const branchState = await CheckpointManager.getBranches(project.path);
        return Response.json(branchState, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Branch Tree Graph
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/branch-tree$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const tree = await CheckpointManager.getBranchTree(project.path);
        return Response.json(tree, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Create Branch
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/branches$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const body = (await req.json()) as { branch_name?: string; from_step_id?: string; from_branch?: string };
        if (!body.branch_name || !body.from_step_id) {
          return Response.json({ detail: "branch_name and from_step_id are required" }, { status: 400, headers: CORS_HEADERS });
        }
        const branch = await CheckpointManager.createBranch(project.path, body.branch_name, body.from_step_id, null, body.from_branch);
        return Response.json(branch, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Switch Branch
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/branches\/switch$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const body = (await req.json()) as { branch_name?: string };
        if (!body.branch_name) {
          return Response.json({ detail: "branch_name is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const branch = await CheckpointManager.switchBranch(project.path, body.branch_name);
        return Response.json(branch, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Delete Branch
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/branches\/[^/]+$/) && req.method === "DELETE") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const branchName = decodeURIComponent(parts[5]);
      try {
        const project = await projectManager.getProject(projectName);
        await CheckpointManager.deleteBranch(project.path, branchName);
        return Response.json({ status: "deleted", branch: branchName }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Rewind to Step
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/rewind$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const project = await projectManager.getProject(projectName);
        const body = (await req.json()) as { step_id?: string; mode?: "code_and_messages" | "messages_only" };
        if (!body.step_id) {
          return Response.json({ detail: "step_id is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const rollbackCode = body.mode !== "messages_only";
        const result = await CheckpointManager.rewindToStep(project.path, body.step_id, { rollbackCode });
        const prunedEvents = await ChatHistoryManager.pruneHistoryAfter(
          project.path,
          body.step_id,
          result.targetStep.timestamp,
        );
        return Response.json(
          { status: "ok", result, remainingMessages: prunedEvents.length },
          { headers: CORS_HEADERS },
        );
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Git Status & Remote Info
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/git-status$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const status = await githubService.getProjectGitStatus(projectName);
        return Response.json(status, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }

    // Projects: Git Push to GitHub
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/git-push$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const body = (await req.json().catch(() => ({}))) as {
          create_repo?: boolean;
          repo_name?: string;
          target_repo?: string;
          is_private?: boolean;
          description?: string;
          commit_message?: string;
          branch?: string;
          push_all?: boolean;
          force?: boolean;
        };
        const result = await githubService.pushProject(projectName, body);
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }
    // Projects: Fork and Push (for non-owner/third-party repositories)
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/fork-and-push$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const body = (await req.json().catch(() => ({}))) as {
          branch?: string;
          commit_message?: string;
        };
        const result = await githubService.forkAndRetargetProject(projectName, body);
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }


    // Projects: Git Pull from GitHub
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/git-pull$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const body = (await req.json().catch(() => ({}))) as { branch?: string };
        const result = await githubService.pullProject(projectName, body.branch);
        const pulledProj = await projectManager.getProject(projectName).catch(() => null);
        if (pulledProj) {
          companyService.notifyLocalCheckpointCommitted(pulledProj.path, pulledProj.name);
        }
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }

    // Projects: File Tree
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/tree$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const tree = await projectManager.getFileTree(projectName);
        return Response.json({ tree }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Read File Content
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/file$/) && req.method === "GET") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      const filePath = url.searchParams.get("path");
      if (!filePath) {
        return Response.json({ detail: "Query parameter 'path' is required" }, { status: 400, headers: CORS_HEADERS });
      }
      try {
        const file = await projectManager.readFile(projectName, filePath);
        return Response.json(file, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Save File Content
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/file$/) && req.method === "PUT") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const body = (await req.json()) as { path?: string; content?: string };
        if (!body.path || typeof body.content !== "string") {
          return Response.json({ detail: "Both 'path' and 'content' are required" }, { status: 400, headers: CORS_HEADERS });
        }
        const result = await projectManager.writeFile(projectName, body.path, body.content);
        const now = Date.now();
        for (const send of activeSockets) {
          send({ type: "file_changed", project: projectName, file: body.path, timestamp: now });
        }
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Create File or Directory
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/file$/) && req.method === "POST") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        const body = (await req.json()) as { path?: string; type?: "file" | "directory" };
        if (!body.path) {
          return Response.json({ detail: "'path' is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const result = await projectManager.createFileOrDir(projectName, body.path, body.type || "file");
        const now = Date.now();
        for (const send of activeSockets) {
          send({ type: "file_changed", project: projectName, file: body.path, timestamp: now });
        }
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

    // Projects: Delete File or Directory
    if (url.pathname.match(/^\/api\/projects\/[^/]+\/file$/) && req.method === "DELETE") {
      const parts = url.pathname.split("/");
      const projectName = decodeURIComponent(parts[3]);
      try {
        let filePath = url.searchParams.get("path");
        if (!filePath) {
          const body = (await req.json().catch(() => ({}))) as { path?: string };
          filePath = body.path || null;
        }
        if (!filePath) {
          return Response.json({ detail: "'path' is required" }, { status: 400, headers: CORS_HEADERS });
        }
        const result = await projectManager.deleteFileOrDir(projectName, filePath);
        const now = Date.now();
        for (const send of activeSockets) {
          send({ type: "file_changed", project: projectName, file: filePath, timestamp: now });
        }
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 400, headers: CORS_HEADERS },
        );
      }
    }

      return new Response("Not Found", { status: 404, headers: CORS_HEADERS });
    };

    try {
      const res = await handleHttp();
      return applySecureResponseHeaders(req, res);
    } catch (err) {
      if (err instanceof AuthHttpError) {
        const extraHeaders: Record<string, string> = { "Cache-Control": "no-store" };
        if (err.retryAfterSec) {
          extraHeaders["Retry-After"] = String(err.retryAfterSec);
        }
        if (
          err.status === 401 &&
          Boolean(req.headers.get("cookie")?.includes("crbn_session="))
        ) {
          extraHeaders["Set-Cookie"] = authService.buildClearSessionCookieHeader(isSecure);
        }
        return applySecureResponseHeaders(
          req,
          Response.json(
            { error: err.message, code: err.code },
            { status: err.status, headers: extraHeaders }
          )
        );
      }
      console.error("[HTTP] Unhandled request error:", err);
      return applySecureResponseHeaders(
        req,
        Response.json({ error: "Internal server error" }, { status: 500 })
      );
    }
  },
  websocket: {
    maxPayloadLength: 256 * 1024 * 1024,
    open(ws) {
      console.log("[WebSocket] Client connected");
      ws.data.messageQueue = Promise.resolve();

      const send = (msg: Record<string, unknown>) => {
        try {
          ws.send(JSON.stringify(msg));
        } catch {
          // Socket may have closed
        }
      };

      ws.data.send = send;
      activeSockets.add(send);
      if (ws.data.authSessionId) {
        let set = authSessionSockets.get(ws.data.authSessionId);
        if (!set) {
          set = new Set();
          authSessionSockets.set(ws.data.authSessionId, set);
        }
        set.add(ws);
      }
      const bridge = new SessionBridge(send, modelsService, devServerManager);
      ws.data.bridge = bridge;
      liveSessionBridges.add(bridge);

      // Forward dev server events to frontend only for this connection's project
      const unsubscribe = devServerManager.onEvent(event => {
        const eventProject = event.project_path ? path.basename(event.project_path) : null;
        if (eventProject && ws.data.activeProjectName && eventProject !== ws.data.activeProjectName) {
          return;
        }
        if (!ws.data.activeProjectName && (event.type === "preview_ready" || event.type === "preview_stopped")) {
          return;
        }
        if (event.type === "preview_ready" && ws.data.activeProjectName) {
          projectManager.getProject(ws.data.activeProjectName).then(proj => {
            let changed = false;
            if (event.port && proj.port !== event.port) {
              proj.port = event.port;
              changed = true;
            }
            if (event.backend_port !== undefined && proj.backend_port !== event.backend_port) {
              proj.backend_port = event.backend_port ?? null;
              changed = true;
            }
            if (changed) {
              projectManager.saveMeta(proj).catch(() => {});
            }
          }).catch(() => {});
        }
        send(event);
      });
      ws.data.unsubscribeDevServer = unsubscribe;

      // Send initial context telemetry
      send({
        type: "context_telemetry",
        telemetry: {
          context_window: 1_000_000,
          total_tokens: 0,
          usage_pct: 0,
          compact_threshold_pct: 80,
          squash_threshold_pct: 70,
          status: "normal",
        },
      });
    },
    message(ws, messageRaw) {
      const bridge = ws.data.bridge;
      if (!bridge) return;
      const send = ws.data.send || ((msg: Record<string, unknown>) => {
        try {
          ws.send(JSON.stringify(msg));
        } catch {}
      });
      let data: Record<string, unknown>;
      try {
        const text = typeof messageRaw === "string" ? messageRaw : new TextDecoder().decode(messageRaw);
        data = JSON.parse(text) as Record<string, unknown>;
      } catch (err) {
        console.error("[WebSocket] Failed to parse message JSON:", err);
        return;
      }

      const action = data.action as string | undefined;

      // Immediate out-of-band control actions:
      // Must NEVER be queued behind long-running prompt execution (prevents deadlock).
      if (action === "stop_agent") {
        bridge.stop().catch(err => {
          console.error("[WebSocket] Error stopping agent:", err);
        });
        return;
      }

      if (action === "tool_response" || action === "ask_response") {
        const requestId = (data.id || data.request_id || data.tool_call_id) as string;
        const response =
          data.response !== undefined
            ? data.response
            : data.answers !== undefined || data.kind !== undefined
            ? { kind: data.kind ?? "submit", answers: data.answers }
            : (data.answer ?? data.value);
        if (requestId) {
          bridge.resolveUiRequest(requestId, response);
        }
        return;
      }

      if (action === "command_approval") {
        const requestId = (data.request_id || data.id || data.tool_call_id) as string;
        const approved = Boolean(data.approved);
        const choice = approved ? "Approve" : "Deny";
        if (requestId) {
          bridge.resolveUiRequest(requestId, choice);
        }
        return;
      }
      if (action === "plan_approval" || action === "plan_response") {
        const requestId = (data.request_id || data.id) as string;
        const approved = Boolean(data.approved);
        const feedback = (data.feedback || data.reason || data.comment) as string | undefined;
        if (requestId) {
          bridge.resolvePlanProposal(requestId, approved, feedback);
        }
        return;
      }
      if (action === "remove_queued_message") {
        const text = (data.text || data.prompt) as string;
        const queue = (data.queue as "steering" | "followUp") || "followUp";
        if (text && bridge) {
          bridge.removeQueuedMessage(text, queue);
        }
        return;
      }
      if (action === "close_project") {
        ws.data.isExplicitClose = true;
        const projectName = ws.data.activeProjectName;
        if (projectName) {
          const pending = projectCleanupTimers.get(projectName);
          if (pending) {
            clearTimeout(pending);
            projectCleanupTimers.delete(projectName);
          }
          projectManager.getProject(projectName).then(async (proj) => {
            await devServerManager.stopDevServer(proj.path);
          }).catch(() => {});
        }
        bridge.stop().catch(() => {});
        return;
      }

      if (action === "set_mode" || action === "toggle_plan_mode") {
        const targetMode = data.mode === "plan" || data.enabled === true ? "plan" : "build";
        bridge.setMode(targetMode).catch(err => {
          console.error("[WebSocket] Error setting mode:", err);
        });
        return;
      }

      if (action === "stop_preview") {
        if (ws.data.activeProjectName) {
          projectManager.getProject(ws.data.activeProjectName).then(project => {
            devServerManager.stopDevServer(project.path);
          }).catch(() => {});
        }
        return;
      }

      if (action === "create_branch") {
        const branchName = (data.branch_name || data.name) as string;
        const fromStepId = (data.from_step_id || data.step_id) as string;
        const fromBranch = (data.from_branch) as string | undefined;
        if (branchName && fromStepId) {
          bridge.createBranch(branchName, fromStepId, fromBranch).catch(err => {
            console.error("[WebSocket] Error creating branch:", err);
            send({ type: "error", message: err instanceof Error ? err.message : String(err) });
          });
        }
        return;
      }

      if (action === "switch_branch") {
        const branchName = (data.branch_name || data.name) as string;
        if (branchName) {
          bridge.switchBranch(branchName).catch(err => {
            console.error("[WebSocket] Error switching branch:", err);
            send({ type: "error", message: err instanceof Error ? err.message : String(err) });
          });
        }
        return;
      }

      if (action === "delete_branch") {
        const branchName = (data.branch_name || data.name) as string;
        if (branchName) {
          bridge.deleteBranch(branchName).catch(err => {
            console.error("[WebSocket] Error deleting branch:", err);
            send({ type: "error", message: err instanceof Error ? err.message : String(err) });
          });
        }
        return;
      }
      const hasContent = Boolean(data.prompt || data.images || data.videos || data.files);
      if (
        (action === "queue_message" || action === "prompt" || !action) &&
        hasContent &&
        bridge.isRunning
      ) {
        const promptText = (data.prompt as string)?.trim() || "";
        const rawImages = Array.isArray(data.images) ? (data.images as unknown[]) : [];
        const rawVideos = Array.isArray(data.videos) ? (data.videos as unknown[]) : [];
        const rawFiles = Array.isArray(data.files) ? (data.files as unknown[]) : [];
        const images = rawImages.filter(
          (item): item is { data: string; mimeType: string } => {
            return item !== null && typeof item === "object" && "data" in item && "mimeType" in item;
          }
        );
        const videos = rawVideos.filter(
          (item): item is { name: string; data?: string; path?: string; mimeType?: string; size?: number; thumbnailUrl?: string } => {
            return (
              item !== null &&
              typeof item === "object" &&
              "name" in item &&
              typeof (item as Record<string, unknown>).name === "string" &&
              (("data" in item && typeof (item as Record<string, unknown>).data === "string") ||
               ("path" in item && typeof (item as Record<string, unknown>).path === "string"))
            );
          }
        );
        const files = rawFiles.filter(
          (item): item is { name: string; content?: string; data?: string; path?: string; mimeType?: string; size?: number } => {
            return (
              item !== null &&
              typeof item === "object" &&
              "name" in item &&
              typeof (item as Record<string, unknown>).name === "string" &&
              (("content" in item && typeof (item as Record<string, unknown>).content === "string") ||
               ("data" in item && typeof (item as Record<string, unknown>).data === "string") ||
               ("path" in item && typeof (item as Record<string, unknown>).path === "string"))
            );
          }
        );
        const activePromptProjectPath = bridge.getActiveProjectPath();
        if (promptText && activePromptProjectPath) {
          void projectManager.recordInitialPrompt(activePromptProjectPath, promptText).then((recorded) => {
            if (recorded && ws.data.activeProjectName) {
              companyService.scheduleContextSync(activePromptProjectPath, ws.data.activeProjectName, undefined, 250);
            }
          }).catch(() => {});
        }
        bridge.prompt(promptText, {
          images: images.length > 0 ? images : undefined,
          videos: videos.length > 0 ? videos : undefined,
          files: files.length > 0 ? files : undefined,
        }).catch(err => {
          console.error("[WebSocket] Error queueing prompt:", err);
        });
        return;
      }


      const processMessage = async () => {
        try {
          if (action === "open_project") {
            const projectName = (data.name as string) || "default";
            const targetSessionId = (data.sessionId || data.session_id) as string | undefined;
            const previousProject = ws.data.activeProjectName;
            ws.data.activeProjectName = projectName;
            activeBridges.set(projectName, bridge);

            // Stop previous project's dev server if switching projects
            if (previousProject && previousProject !== projectName) {
              try {
                if (activeBridges.get(previousProject) === bridge) {
                  activeBridges.delete(previousProject);
                }
                const prevProj = await projectManager.getProject(previousProject);
                await devServerManager.stopDevServer(prevProj.path);
              } catch {}
            }

            const requestedModel = typeof data.model === "string" && data.model.trim() ? data.model.trim() : undefined;
            const project = await projectManager.getOrCreateProject(projectName, requestedModel);
            const history = await ChatHistoryManager.loadHistory(project.path);

            // Prefer explicit model > project persisted model > bridge active model
            const modelName = requestedModel || project.model || bridge.getActiveModel() || undefined;
            const pendingTimer = projectCleanupTimers.get(projectName);
            if (pendingTimer) {
              clearTimeout(pendingTimer);
              projectCleanupTimers.delete(projectName);
            }
            if (modelName && project.model !== modelName) {
              project.model = modelName;
              projectManager.saveMeta(project).catch(() => {});
            }
            // 1. Verify and boot dev server for live preview
            let devServer = devServerManager.getServerInfo(project.path);
            if (data.refresh) {
              const status = await devServerManager.getServerStatus(project.path);
              if (!status?.frontend?.running || (status?.backend?.port && !status.backend.running)) {
                console.log(`[WebSocket] Dev server for ${project.name} unhealthy or refresh requested, reviving...`);
                devServer = await devServerManager.restartDevServer(project.path);
              }
            }
            if (!devServer) {
              devServer = await devServerManager.startDevServer(project.path).catch(err => {
                console.error("[WebSocket] Failed to start dev server:", err);
                return null;
              });
            }
            if (devServer) {
              project.port = devServer.port;
              project.backend_port = devServer.backend_port ?? null;
              project.status = "running";
              projectManager.saveMeta(project).catch(() => {});
            }
            // 2. Open project session (now devServerManager.getServerInfo has the real port & url)
            const requestedEffort =
              (typeof data.reasoning_effort === "string" && data.reasoning_effort.trim()) ||
              project.reasoning_effort ||
              (await modelsService.getSelectedReasoningEffort()) ||
              undefined;
            if (requestedEffort) {
              await bridge.setReasoningEffort(requestedEffort);
            }
            await bridge.openProject(project.path, modelName, targetSessionId);
            if (data.mode === "plan") {
              await bridge.setMode("plan");
            }
            const activeCanonicalModel = bridge.getActiveModel();
            if (activeCanonicalModel) {
              if (project.model !== activeCanonicalModel) {
                project.model = activeCanonicalModel;
                projectManager.saveMeta(project).catch(() => {});
              }
              void modelsService.setSelectedModel(activeCanonicalModel).catch(() => {});
              void ensureProjectCrbnGatewaySynced({
                projectPath: project.path,
                projectName: project.name,
                modelsService,
                preferredModel: activeCanonicalModel,
              });
            }
            ws.send(JSON.stringify({
              type: "project_opened",
              project,
              mode: bridge.getCurrentMode(),
              activeSessionId: bridge.getActiveSessionId(),
            }));
            ws.send(
              JSON.stringify({
                type: "chat_history_loaded",
                project: project.name,
                sessionId: bridge.getActiveSessionId(),
                messages: bridge.getActiveTurns(),
              }),
            );
            bridge.emitContextTelemetry();
            // Re-sync checkpoints on connect/refresh
            CheckpointManager.getCheckpoints(project.path).then(steps => {
              try {
                ws.send(JSON.stringify({ type: "checkpoint_timeline", steps }));
              } catch {}
            }).catch(() => {});

            // Re-sync dev server preview info immediately to this socket
            if (devServer) {
              try {
                ws.send(JSON.stringify({
                  type: "preview_ready",
                  port: devServer.port,
                  url: devServer.url,
                  backend_port: devServer.backend_port ?? null,
                  backend_url: devServer.backend_url ?? null,
                  project_path: project.path,
                }));
              } catch {}
            }
            void companyService.ensureLocalWorkspaceReady(project.path, project.name).catch(() => null);
            return;
          }


        if (action === "restart_preview") {
          if (ws.data.activeProjectName) {
            const project = await projectManager.getProject(ws.data.activeProjectName);
            const newInfo = await devServerManager.restartDevServer(project.path);
            if (newInfo) {
              project.port = newInfo.port;
              project.backend_port = newInfo.backend_port ?? null;
              project.status = "running";
              projectManager.saveMeta(project).catch(() => {});
            }
          }
          return;
        }

        if (action === "clear") {
          try {
            await bridge.clear();
          } catch (err) {
            console.error("[WebSocket] Failed to clear session:", err);
            ws.send(JSON.stringify({
              type: "assistant_error",
              error: "Clear failed",
              message: `Failed to reset context: ${err instanceof Error ? err.message : String(err)}`,
            }));
          }
          return;
        }
        if (action === "create_session") {
          try {
            await bridge.createSession(data.title as string | undefined);
          } catch (err) {
            console.error("[WebSocket] Failed to create session:", err);
            ws.send(JSON.stringify({
              type: "assistant_error",
              error: "Create session failed",
              message: `Failed to create session: ${err instanceof Error ? err.message : String(err)}`,
            }));
          }
          return;
        }

        if (action === "switch_session") {
          const targetSessionId = (data.sessionId || data.session_id) as string;
          if (targetSessionId) {
            try {
              await bridge.switchSession(targetSessionId);
            } catch (err) {
              console.error("[WebSocket] Failed to switch session:", err);
              ws.send(JSON.stringify({
                type: "assistant_error",
                error: "Switch session failed",
                message: `Failed to switch session: ${err instanceof Error ? err.message : String(err)}`,
              }));
            }
          }
          return;
        }

        if (action === "delete_session") {
          const targetSessionId = (data.sessionId || data.session_id) as string;
          if (targetSessionId) {
            try {
              await bridge.deleteSession(targetSessionId);
            } catch (err) {
              console.error("[WebSocket] Failed to delete session:", err);
              ws.send(JSON.stringify({
                type: "assistant_error",
                error: "Delete session failed",
                message: `Failed to delete session: ${err instanceof Error ? err.message : String(err)}`,
              }));
            }
          }
          return;
        }

        if (action === "rename_session") {
          const targetSessionId = (data.sessionId || data.session_id) as string;
          const newTitle = (data.title || data.name) as string;
          if (targetSessionId && newTitle) {
            try {
              await bridge.renameSession(targetSessionId, newTitle);
            } catch (err) {
              console.error("[WebSocket] Failed to rename session:", err);
            }
          }
          return;
        }

        if (action === "list_sessions") {
          try {
            await bridge.broadcastSessionsList();
          } catch (err) {
            console.error("[WebSocket] Failed to list sessions:", err);
          }
          return;
        }


        if (action === "undo_clear") {
          try {
            await bridge.undoClear();
          } catch (err) {
            console.error("[WebSocket] Failed to undo clear:", err);
          }
          return;
        }
        if (action === "set_model") {
          const model = data.model as string | undefined;
          const effort = data.reasoning_effort as string | undefined;
          if (effort !== undefined) {
            await bridge.setReasoningEffort(effort);
            await modelsService.setSelectedReasoningEffort(effort).catch(() => {});
          }
          if (model) {
            await bridge.setModel(model);
            const resolvedActive = bridge.getActiveModel() || model;
            await modelsService.setSelectedModel(resolvedActive).catch(() => {});
            const effectiveEffort = await modelsService.resolveEffectiveReasoningEffort(
              resolvedActive,
              effort ?? bridge.getActiveReasoningEffort()
            );
            if (effectiveEffort) {
              await bridge.setReasoningEffort(effectiveEffort);
            }
            if (ws.data.activeProjectName) {
              projectManager
                .updateMeta(ws.data.activeProjectName, {
                  model: resolvedActive,
                  ...(effectiveEffort ? { reasoning_effort: effectiveEffort } : {}),
                })
                .catch(() => {});
              const proj = await projectManager.getProject(ws.data.activeProjectName).catch(() => null);
              if (proj) {
                void ensureProjectCrbnGatewaySynced({
                  projectPath: proj.path,
                  projectName: proj.name,
                  modelsService,
                  preferredModel: resolvedActive,
                  preferredReasoningEffort: effectiveEffort,
                  force: true,
                });
              }
            }
            void syncAllProvisionedCompanies({ projectManager, modelsService });
          }
          return;
        }
        if (action === "set_reasoning_effort") {
          const effort = data.reasoning_effort as string | undefined;
          await bridge.setReasoningEffort(effort ?? null);
          await modelsService.setSelectedReasoningEffort(effort ?? null).catch(() => {});
          if (ws.data.activeProjectName) {
            projectManager
              .updateMeta(ws.data.activeProjectName, {
                reasoning_effort: effort || undefined,
              })
              .catch(() => {});
            const proj = await projectManager.getProject(ws.data.activeProjectName).catch(() => null);
            if (proj) {
              void ensureProjectCrbnGatewaySynced({
                projectPath: proj.path,
                projectName: proj.name,
                modelsService,
                preferredReasoningEffort: effort ?? null,
                force: true,
              });
            }
          }
          void syncAllProvisionedCompanies({ projectManager, modelsService });
          return;
        }

        if (action === "list_checkpoints") {
          if (ws.data.activeProjectName) {
            const project = await projectManager.getProject(ws.data.activeProjectName).catch(() => null);
            if (project) {
              const steps = await CheckpointManager.getCheckpoints(project.path);
              ws.send(JSON.stringify({ type: "checkpoint_timeline", steps }));
            }
          }
          return;
        }
        if (action === "get_mcp_status") {
          const status = bridge.getMcpStatus();
          ws.send(JSON.stringify({ type: "mcp_status", ...status }));
          return;
        }

        if (action === "reload_mcp") {
          try {
            const status = await bridge.reloadMcp();
            ws.send(JSON.stringify({ type: "mcp_status", ...status }));
          } catch (err) {
            ws.send(
              JSON.stringify({
                type: "error",
                message: `Failed to reload MCP servers: ${err instanceof Error ? err.message : String(err)}`,
              }),
            );
          }
          return;
        }

        if (action === "get_plugins_status") {
          try {
            const plugins = await bridge.getPluginsStatus();
            ws.send(JSON.stringify({ type: "plugins_status", plugins, timestamp: Date.now() }));
          } catch (err) {
            ws.send(JSON.stringify({ type: "plugins_status", plugins: [], timestamp: Date.now() }));
          }
          return;
        }

        if (action === "reload_plugins") {
          try {
            const status = await bridge.reloadPlugins();
            ws.send(JSON.stringify({ type: "plugins_status", plugins: status.plugins, timestamp: Date.now() }));
          } catch (err) {
            ws.send(
              JSON.stringify({
                type: "error",
                message: `Failed to reload plugins: ${err instanceof Error ? err.message : String(err)}`,
              }),
            );
          }
          return;
        }


        if (action === "rewind_to_step") {
          const stepId = (data.step_id || data.stepId) as string;
          const mode = (data.mode || "code_and_messages") as "code_and_messages" | "messages_only";
          if (stepId && bridge) {
            await bridge.rewindToStep(stepId, mode);
          }
          return;
        }

        // Direct prompt invocation with optional media/files
        const promptText = (data.prompt as string)?.trim() || "";
        const rawImages = Array.isArray(data.images) ? (data.images as unknown[]) : [];
        const rawVideos = Array.isArray(data.videos) ? (data.videos as unknown[]) : [];
        const rawFiles = Array.isArray(data.files) ? (data.files as unknown[]) : [];

        const images = rawImages.filter(
          (item): item is { data: string; mimeType: string } => {
            return (
              item !== null &&
              typeof item === "object" &&
              "data" in item &&
              typeof (item as Record<string, unknown>).data === "string" &&
              "mimeType" in item &&
              typeof (item as Record<string, unknown>).mimeType === "string"
            );
          }
        );
        const videos = rawVideos.filter(
          (item): item is { name: string; data?: string; path?: string; mimeType?: string; size?: number; thumbnailUrl?: string } => {
            return (
              item !== null &&
              typeof item === "object" &&
              "name" in item &&
              typeof (item as Record<string, unknown>).name === "string" &&
              (("data" in item && typeof (item as Record<string, unknown>).data === "string") ||
               ("path" in item && typeof (item as Record<string, unknown>).path === "string"))
            );
          }
        );
        const files = rawFiles.filter(
          (item): item is { name: string; content?: string; data?: string; path?: string; mimeType?: string; size?: number } => {
            return (
              item !== null &&
              typeof item === "object" &&
              "name" in item &&
              typeof (item as Record<string, unknown>).name === "string" &&
              (("content" in item && typeof (item as Record<string, unknown>).content === "string") ||
               ("data" in item && typeof (item as Record<string, unknown>).data === "string") ||
               ("path" in item && typeof (item as Record<string, unknown>).path === "string"))
            );
          }
        );

        if (promptText || images.length > 0 || videos.length > 0 || files.length > 0) {
          const modelName = data.model as string | undefined;
          if (modelName) {
            await bridge.setModel(modelName);
          }
          const explicitPromptEffort =
            typeof data.reasoning_effort === "string" && data.reasoning_effort.trim()
              ? data.reasoning_effort.trim()
              : undefined;
          const effectivePromptEffort = await modelsService.resolveEffectiveReasoningEffort(
            modelName || bridge.getActiveModel(),
            explicitPromptEffort
          );
          if (effectivePromptEffort) {
            await bridge.setReasoningEffort(effectivePromptEffort);
          }
          const activePromptProjectPath = bridge.getActiveProjectPath();
          if (promptText && activePromptProjectPath) {
            void projectManager.recordInitialPrompt(activePromptProjectPath, promptText).then((recorded) => {
              if (recorded && ws.data.activeProjectName) {
                companyService.scheduleContextSync(activePromptProjectPath, ws.data.activeProjectName, undefined, 250);
              }
            }).catch(() => {});
          }
          await bridge.prompt(promptText, {
            images: images.length > 0 ? images : undefined,
            videos: videos.length > 0 ? videos : undefined,
            files: files.length > 0 ? files : undefined,
          });
        }
      } catch (err) {
        ws.send(
          JSON.stringify({
            type: "assistant_error",
            error: "Prompt execution error",
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      }
      };

      // Execute sequentially in FIFO order on this connection's queue
      ws.data.messageQueue = (ws.data.messageQueue ?? Promise.resolve())
        .then(processMessage)
        .catch(err => {
          console.error("[WebSocket] Uncaught queue error:", err);
        });
    },
    close(ws) {
      console.log("[WebSocket] Client disconnected");
      ws.data.unsubscribeDevServer?.();
      if (ws.data.send) {
        activeSockets.delete(ws.data.send);
      }
      if (ws.data.authSessionId) {
        const set = authSessionSockets.get(ws.data.authSessionId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) authSessionSockets.delete(ws.data.authSessionId);
        }
      }
      const closingProject = ws.data.activeProjectName;
      if (closingProject) {
        if (activeBridges.get(closingProject) === ws.data.bridge) {
          activeBridges.delete(closingProject);
        }
        if (ws.data.isExplicitClose) {
          projectManager.getProject(closingProject).then(async (proj) => {
            await devServerManager.stopDevServer(proj.path);
          }).catch(() => {});
        } else {
          // Start orphan cleanup timer: if no connection re-attaches to this project within 4s, stop dev server
          const timer = setTimeout(() => {
            projectCleanupTimers.delete(closingProject);
            if (!activeBridges.has(closingProject)) {
              projectManager.getProject(closingProject).then(async (proj) => {
                await devServerManager.stopDevServer(proj.path);
              }).catch(() => {});
            }
          }, 4000);
          projectCleanupTimers.set(closingProject, timer);
        }
      }
      if (ws.data.bridge) {
        liveSessionBridges.delete(ws.data.bridge);
      }
      ws.data.bridge?.dispose().catch(() => {});
    },
  },
});
const actualPort = _server.port;
console.log(`\n======================================================`);
console.log(`⚡ 80degrees OMP Bridge Server running on http://${HOST}:${actualPort}`);
console.log(`🔌 WebSocket available at ws://${HOST}:${actualPort}/ws`);
console.log(`80DEGREES_BACKEND_READY:port=${actualPort}:host=${HOST}:pid=${process.pid}`);
console.log(`======================================================\n`);
void companyService.flushPendingCompanyDeletes().catch(() => {});

let isShuttingDown = false;
const shutdown = async (signal: string) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\n[Backend] Received ${signal}. Shutting down all active dev servers...`);
  try {
    companyService.stopAllBlackboardWatches();
    companyService.stopAllWorkspaceTunnels();
    await devServerManager.stopAll();
  } catch {}
  process.exit(0);
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("beforeExit", () => shutdown("beforeExit"));
