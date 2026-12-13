import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  createAuthGatewayRouter,
  type AuthGatewayRouter,
} from "../../pi-harness/packages/ai/src/auth-gateway/index";
import { resolveDynamicRegistryModel } from "../../gateway/src/tenant-manager";
import {
  AuthHttpError,
  AuthService,
  buildCorsHeadersForRequest,
  timingSafeStringEqual,
  type AuthenticatedUser,
  type VerifiedSession,
} from "./auth-service";
import { companyService } from "./company/company-service";
import {
  getLocalProxyBearerToken,
  syncAllProvisionedCompanies,
} from "./company/crbn-gateway-sync";
import { DevServerManager } from "./dev-server";
import { detectGit, installGit } from "./git-provisioner";
import { GithubService } from "./github-service";
import { detectHardware, ModelsService } from "./models-service";
import { PluginsService } from "./plugins-service";
import { ProjectManager } from "./project-manager";
import { handleCompanyHttpRoutes } from "./routes/company-http-routes";
import { handleGithubAndProjectsRoutes } from "./routes/github-projects-routes";
import { createIdeWebSocketHandler } from "./routes/ide-websocket";
import { handlePublicAndAuthRoutes } from "./routes/public-auth-routes";
import { handleSystemAndModelsRoutes } from "./routes/system-models-routes";
import type { BackendRouteContext, ServerRequestIpSource, WsData } from "./routes/types";
import { applyAugmentedPath } from "./runtime-env";
import type { SessionBridge } from "./session-bridge";
import { telemetry } from "./telemetry-service";
import { UpdateService } from "./update-service";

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
      // Security invariant: CRBN_PLATFORM_GEMINI_API_KEY belongs strictly on crbn-gateway, never in desktop backend process.env
      if (key === "CRBN_PLATFORM_GEMINI_API_KEY") continue;
      if (key && val && (process.env[key] === undefined || process.env[key] === "")) {
        process.env[key] = val;
      }
    }
  }
} catch {}
if ("CRBN_PLATFORM_GEMINI_API_KEY" in process.env) {
  delete process.env.CRBN_PLATFORM_GEMINI_API_KEY;
}

const requestedPort = process.env.BACKEND_PORT || process.env.PORT;
const PORT = requestedPort !== undefined ? Number(requestedPort) : 8000;
const HOST = process.env.BACKEND_HOST || process.env.HOST || "127.0.0.1";
applyAugmentedPath();

detectGit()
  .then((status) => {
    if (!status.installed) {
      console.log(
        "[80degrees Startup] Git not detected on system. Automatically provisioning portable Git in background..."
      );
      telemetry.track("git_provision_started");
      installGit((p) => {
        console.log(`[80degrees Startup] Git Provisioning: ${p.phase} (${p.progress}%)`);
      })
        .then(() => {
          telemetry.track("git_provision_completed", { success: true });
        })
        .catch((err) => {
          console.warn(
            "[80degrees Startup] Warning: Automatic Git provisioning encountered an issue:",
            err
          );
          telemetry.track("git_provision_failed", { error: String(err) });
        });
    } else {
      console.log(
        `[80degrees Startup] Git confirmed ready: ${status.path} (${
          status.version || "installed"
        })`
      );
      telemetry.track("git_status_checked", {
        installed: true,
        version: status.version || "installed",
      });
    }
  })
  .catch(() => {});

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

function resolveClientIp(req: Request, srv: ServerRequestIpSource): string {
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
  if (!isInternalProxyPath) return false;
  if (req.headers.get("origin")) return false;
  const authHeader = req.headers.get("authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return false;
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

function extractAgentaSessionHint(req: Request) {
  const authStateRaw = req.headers.get("x-agenta-auth-state")?.trim();
  let uid = req.headers.get("x-agenta-uid")?.trim() || undefined;
  const sessionHandle = req.headers.get("x-agenta-session-handle")?.trim() || undefined;
  let accessToken = req.headers.get("x-agenta-access-token")?.trim() || undefined;
  let email = req.headers.get("x-agenta-email")?.trim() || undefined;
  let name: string | undefined;
  let authState: "authenticated" | "logged-out" | undefined =
    authStateRaw === "authenticated" || authStateRaw === "logged-out"
      ? authStateRaw
      : undefined;

  const verified = requestAuthSessions.get(req);
  if (verified) {
    authState = authState || "authenticated";
    if (!email && verified.user?.email) {
      email = verified.user.email.trim();
    }
    if (verified.user?.name) {
      name = verified.user.name.trim() || undefined;
    }
    if (!uid && verified.agentaUid) {
      uid = verified.agentaUid;
    }
    if (!accessToken && verified.agentaAccessToken) {
      accessToken = verified.agentaAccessToken;
    }
  }

  if (!authState && !uid && !sessionHandle && !accessToken && !email) {
    return undefined;
  }
  return { authState, uid, sessionHandle, accessToken, email, name };
}

const activeSockets = new Set<(msg: Record<string, unknown>) => void>();
const activeBridges = new Map<string, SessionBridge>();
const liveSessionBridges = new Set<SessionBridge>();
const projectCleanupTimers = new Map<string, Timer>();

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
  await Promise.allSettled(
    [...liveSessionBridges].map((b) => b.refreshProviderIfActive(providerId))
  );
}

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

const routeContext: BackendRouteContext = {
  corsHeaders: CORS_HEADERS,
  devServerManager,
  projectManager,
  modelsService,
  githubService,
  pluginsService,
  updateService,
  authService,
  requestAuthSessions,
  authSessionSockets,
  activeSockets,
  activeBridges,
  liveSessionBridges,
  projectCleanupTimers,
  isAuthEnforced,
  resolveClientIp,
  verifyInternalLlmProxyAuth,
  getOAuthLlmGatewayRouter,
  extractAgentaSessionHint,
  notifyBridgesOfProviderChange,
};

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
    const backendOrigin =
      publicBackendUrl || `${forwardedProto || url.protocol.replace(":", "")}://${url.host}`;

    if (req.method === "OPTIONS") {
      const cors = buildCorsHeadersForRequest(req);
      return new Response(null, { status: 204, headers: cors });
    }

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
          return applySecureResponseHeaders(req, Response.json({ error: message }, { status }));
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
      const publicRes = await handlePublicAndAuthRoutes({
        req,
        url,
        srv,
        isSecure,
        backendOrigin,
        ctx: routeContext,
      });
      if (publicRes) return publicRes;

      const isAuthorizedInternalLlmProxy = verifyInternalLlmProxyAuth(req, url.pathname);
      if (isAuthEnforced() && !isAuthorizedInternalLlmProxy) {
        let verifiedSession = authService.authenticateHttpRequest(req);
        if (
          verifiedSession.agentaRefreshToken &&
          (url.pathname.includes("/company") || url.pathname.startsWith("/api/companies"))
        ) {
          verifiedSession = await authService.ensureFreshAgentaToken(verifiedSession);
        }
        requestAuthSessions.set(req, verifiedSession);
      }

      const systemRes = await handleSystemAndModelsRoutes({ req, url, ctx: routeContext });
      if (systemRes) return systemRes;

      const companyRes = await handleCompanyHttpRoutes({ req, url, ctx: routeContext });
      if (companyRes) return companyRes;

      const githubProjRes = await handleGithubAndProjectsRoutes({ req, url, ctx: routeContext });
      if (githubProjRes) return githubProjRes;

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
  websocket: createIdeWebSocketHandler(routeContext),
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
