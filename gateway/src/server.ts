import { readBearerToken, timingSafeEqual } from "../../pi-harness/packages/ai/src/auth-gateway/index";
import * as crypto from "node:crypto";
import type { Server, ServerWebSocket } from "bun";
import {
  prepareStudioParityGatewayRequest,
  TenantGatewayManager,
  type TenantGatewayManagerOptions,
  type TenantSyncInput,
} from "./tenant-manager";

export interface CrbnGatewayServerOptions extends TenantGatewayManagerOptions {
  port?: number;
  hostname?: string;
  adminKey?: string;
}
export interface WorkspaceSocketData {
  tenantId: string;
  project: string;
  connectedAt: number;
}

interface PendingWorkspaceRpc {
  socket: ServerWebSocket<WorkspaceSocketData>;
  resolve: (result: Record<string, unknown>) => void;
  timer: Timer;
}

const DEFAULT_WORKSPACE_RPC_TIMEOUT_MS = 150_000;
const WORKSPACE_PING_INTERVAL_MS = 20_000;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, *",
};

const ENCODER = new TextEncoder();

function verifyAdminKey(req: Request, adminKey?: string): boolean {
  if (!adminKey) {
    try {
      const host = new URL(req.url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
      return (
        host === "127.0.0.1" ||
        host === "localhost" ||
        host === "::1" ||
        host === "crbn-gateway" ||
        host === "host.docker.internal"
      );
    } catch {
      return false;
    }
  }
  const presented = readBearerToken(req);
  if (!presented) return false;
  return timingSafeEqual(ENCODER.encode(presented), ENCODER.encode(adminKey));
}

export function createCrbnGatewayApp(
  options: CrbnGatewayServerOptions & { rpcTimeoutMs?: number } = {}
) {
  const manager = new TenantGatewayManager(options);
  const adminKey = options.adminKey ?? process.env.CRBN_GATEWAY_ADMIN_KEY?.trim() ?? "";
  const rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_WORKSPACE_RPC_TIMEOUT_MS;

  const workspaceSockets = new Map<string, ServerWebSocket<WorkspaceSocketData>>();
  const pendingCalls = new Map<string, PendingWorkspaceRpc>();

  const socketKey = (tenantId: string, project: string): string =>
    `${tenantId}::${project.trim().toLowerCase()}`;

  const offlineToolResult = (project: string, detail?: string): Record<string, unknown> => ({
    ok: false,
    isError: true,
    offline: true,
    content: [
      {
        type: "text",
        text:
          detail ||
          `Laptop workspace '${project}' is offline. Open the 80degrees desktop app on your computer to access project files.`,
      },
    ],
  });

  const pingTimer = setInterval(() => {
    for (const ws of workspaceSockets.values()) {
      try {
        ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
      } catch {}
    }
  }, WORKSPACE_PING_INTERVAL_MS);
  if (typeof pingTimer.unref === "function") {
    pingTimer.unref();
  }

  const upgradeWebSocket = (
    req: Request,
    server: Pick<Server<WorkspaceSocketData>, "upgrade">
  ): Response | undefined | null => {
    const url = new URL(req.url);
    if (url.pathname !== "/ws/workspace") return null;
    const bearer = readBearerToken(req) || url.searchParams.get("token")?.trim() || undefined;
    const tenant = manager.findTenantByBearer(bearer);
    if (!tenant) {
      return Response.json(
        { error: { message: "Invalid or missing tenant bearer token", type: "authentication_error" } },
        { status: 401, headers: CORS_HEADERS }
      );
    }
    const project = (url.searchParams.get("project") || "").trim();
    if (!project) {
      return Response.json(
        { error: { message: "Missing required query parameter: project", type: "invalid_request_error" } },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    const upgraded = server.upgrade(req, {
      data: {
        tenantId: tenant.tenantId,
        project,
        connectedAt: Date.now(),
      } satisfies WorkspaceSocketData,
    });
    if (upgraded) return undefined;
    return Response.json(
      { error: { message: "WebSocket upgrade failed", type: "server_error" } },
      { status: 500, headers: CORS_HEADERS }
    );
  };

  const fetchHandler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === "/healthz" || url.pathname === "/v1/healthz") {
      return Response.json(
        {
          status: "ok",
          service: "crbn-gateway",
          tenants: manager.listTenantSummaries().length,
          connectedWorkspaces: workspaceSockets.size,
        },
        { headers: CORS_HEADERS }
      );
    }

    // Admin: Sync credentials & custom providers for a tenant/project
    const syncMatch = url.pathname.match(/^\/admin\/tenants\/([^/]+)\/sync\/?$/);
    if (syncMatch && req.method === "POST") {
      if (!verifyAdminKey(req, adminKey)) {
        return Response.json(
          { error: { message: "Unauthorized admin key", type: "authentication_error" } },
          { status: 401, headers: CORS_HEADERS }
        );
      }
      try {
        const tenantId = decodeURIComponent(syncMatch[1]);
        const body = (await req.json()) as TenantSyncInput;
        const result = await manager.syncTenant(tenantId, body);
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          {
            error: {
              message: err instanceof Error ? err.message : String(err),
              type: "invalid_request_error",
            },
          },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }

    // Admin: Inspect tenant status
    const statusMatch = url.pathname.match(/^\/admin\/tenants\/([^/]+)\/status\/?$/);
    if (statusMatch && req.method === "GET") {
      if (!verifyAdminKey(req, adminKey)) {
        return Response.json(
          { error: { message: "Unauthorized admin key", type: "authentication_error" } },
          { status: 401, headers: CORS_HEADERS }
        );
      }
      const tenantId = decodeURIComponent(statusMatch[1]);
      const runtime = await manager.getOrCreateTenant(tenantId);
      const avail = runtime.registry.getAvailable("chat");
      return Response.json(
        {
          tenantId: runtime.tenantId,
          availableModelCount: avail.length,
          authenticatedProviders: Array.from(new Set(avail.map((m) => m.provider))),
        },
        { headers: CORS_HEADERS }
      );
    }

    // Admin: Delete tenant credentials, SQLite broker, and active workspace sockets
    const deleteTenantMatch = url.pathname.match(/^\/admin\/tenants\/([^/]+)\/?$/);
    if (deleteTenantMatch && req.method === "DELETE") {
      if (!verifyAdminKey(req, adminKey)) {
        return Response.json(
          { error: { message: "Unauthorized admin key", type: "authentication_error" } },
          { status: 401, headers: CORS_HEADERS }
        );
      }
      try {
        const tenantId = decodeURIComponent(deleteTenantMatch[1]);
        for (const [wsKey, ws] of workspaceSockets.entries()) {
          if (wsKey.startsWith(`${tenantId}::`)) {
            workspaceSockets.delete(wsKey);
            try {
              ws.close(1000, "Tenant deleted");
            } catch {}
          }
        }
        const deleted = await manager.deleteTenant(tenantId);
        return Response.json({ deleted, tenantId }, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          {
            error: {
              message: err instanceof Error ? err.message : String(err),
              type: "invalid_request_error",
            },
          },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }

    // Workspace Tool RPC Relay (/p/:project/v1/workspace-tool, /p/:project/workspace-tool, /v1/workspace-tool)
    const wsToolMatch = url.pathname.match(
      /^(?:\/p\/([^/]+))?(?:\/v1)?\/workspace-tool\/?$/
    );
    if (wsToolMatch && req.method === "POST") {
      const bearer = readBearerToken(req);
      const tenant = manager.findTenantByBearer(bearer);
      if (!tenant) {
        return Response.json(
          { error: { message: "Invalid or missing tenant bearer token", type: "authentication_error" } },
          { status: 401, headers: CORS_HEADERS }
        );
      }
      const body = (await req.json().catch(() => ({}))) as {
        project?: string;
        agentId?: string;
        tool?: string;
        input?: Record<string, unknown>;
        acceptAsyncJob?: boolean;
        idempotencyKey?: string;
      };
      const project =
        (wsToolMatch[1] ? decodeURIComponent(wsToolMatch[1]).trim() : "") ||
        (typeof body.project === "string" ? body.project.trim() : "") ||
        (req.headers.get("x-crbn-project") || "").trim();
      if (!project) {
        return Response.json(
          {
            ok: false,
            isError: true,
            content: [{ type: "text", text: "Missing target workspace project slug." }],
          },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const tool = typeof body.tool === "string" ? body.tool.trim() : "";
      if (!tool) {
        return Response.json(
          {
            ok: false,
            isError: true,
            content: [{ type: "text", text: "Missing tool name." }],
          },
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const activeWs = workspaceSockets.get(socketKey(tenant.tenantId, project));
      if (!activeWs) {
        return Response.json(offlineToolResult(project), { headers: CORS_HEADERS });
      }

      const callId = crypto.randomUUID();
      const agentId =
        (typeof body.agentId === "string" && body.agentId.trim()) ||
        req.headers.get("x-crbn-agent") ||
        "ops";

      const { promise, resolve } = Promise.withResolvers<Record<string, unknown>>();
      const timer = setTimeout(() => {
        pendingCalls.delete(callId);
        resolve({
          ok: false,
          isError: true,
          content: [
            {
              type: "text",
              text: `Workspace tool '${tool}' timed out after ${Math.round(rpcTimeoutMs / 1000)}s.`,
            },
          ],
        });
      }, rpcTimeoutMs);

      const onAbort = () => {
        if (pendingCalls.delete(callId)) {
          clearTimeout(timer);
          resolve({
            ok: false,
            isError: true,
            content: [{ type: "text", text: `Workspace tool '${tool}' aborted by caller.` }],
          });
        }
      };
      req.signal?.addEventListener("abort", onAbort, { once: true });

      pendingCalls.set(callId, { socket: activeWs, resolve, timer });
      try {
        activeWs.send(
          JSON.stringify({
            type: "tool_request",
            callId,
            project,
            agentId,
            tool,
            input: body.input && typeof body.input === "object" ? body.input : {},
            ...(body.acceptAsyncJob ? { acceptAsyncJob: true } : {}),
            ...(typeof body.idempotencyKey === "string" && body.idempotencyKey
              ? { idempotencyKey: body.idempotencyKey }
              : {}),
          })
        );
      } catch {
        clearTimeout(timer);
        pendingCalls.delete(callId);
        resolve(offlineToolResult(project));
      }
      const rpcResult = await promise;

      return Response.json(rpcResult, { headers: CORS_HEADERS });
    }

    // Inference plane: /v1/* and project-scoped /p/:project/v1/*
    const projectV1Match = url.pathname.match(/^\/p\/([^/]+)(\/v1(?:\/.*)?)$/);
    if (url.pathname.startsWith("/v1") || projectV1Match) {
      const bearer = readBearerToken(req);
      const tenant = manager.findTenantByBearer(bearer);
      if (!tenant) {
        return Response.json(
          {
            error: {
              message: "Invalid or missing tenant bearer token",
              type: "authentication_error",
            },
          },
          { status: 401, headers: CORS_HEADERS }
        );
      }
      const targetReq = projectV1Match
        ? new Request(new URL(projectV1Match[2]! + (url.search || ""), url.origin).toString(), {
            method: req.method,
            headers: req.headers,
            body: req.method !== "GET" && req.method !== "HEAD" ? req.body : undefined,
            signal: req.signal,
          })
        : req;
      const preparedReq = await prepareStudioParityGatewayRequest(
        targetReq,
        tenant.registry,
        tenant.defaultReasoningEffort
      );
      return await tenant.router.route(preparedReq, `tenant:${tenant.tenantId}`);
    }

    return Response.json(
      { error: { message: `Not found: ${url.pathname}`, type: "not_found_error" } },
      { status: 404, headers: CORS_HEADERS }
    );
  };

  const websocketHandler: Bun.WebSocketHandler<WorkspaceSocketData> = {
    open(ws) {
      const key = socketKey(ws.data.tenantId, ws.data.project);
      const prev = workspaceSockets.get(key);
      workspaceSockets.set(key, ws);
      if (prev && prev !== ws) {
        try {
          prev.close(4000, "Superseded by newer workspace connection");
        } catch {}
      }
    },
    message(ws, rawMessage) {
      let parsed: Record<string, unknown> | null = null;
      try {
        const text =
          typeof rawMessage === "string"
            ? rawMessage
            : Buffer.from(rawMessage).toString("utf-8");
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== "object") return;
      if (parsed.type === "ping") {
        try {
          ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        } catch {}
        return;
      }
      if (parsed.type === "tool_response" && typeof parsed.callId === "string") {
        const pending = pendingCalls.get(parsed.callId);
        if (!pending) return;
        pendingCalls.delete(parsed.callId);
        clearTimeout(pending.timer);
        const result =
          parsed.result && typeof parsed.result === "object"
            ? (parsed.result as Record<string, unknown>)
            : { ok: false, isError: true, content: [{ type: "text", text: "Malformed tool response" }] };
        pending.resolve(result);
      }
    },
    close(ws) {
      const key = socketKey(ws.data.tenantId, ws.data.project);
      if (workspaceSockets.get(key) === ws) {
        workspaceSockets.delete(key);
      }
      for (const [callId, pending] of pendingCalls.entries()) {
        if (pending.socket === ws) {
          pendingCalls.delete(callId);
          clearTimeout(pending.timer);
          pending.resolve(
            offlineToolResult(
              ws.data.project,
              `Laptop workspace '${ws.data.project}' disconnected while running tool.`
            )
          );
        }
      }
    },
  };

  return {
    manager,
    fetch: fetchHandler,
    upgradeWebSocket,
    websocket: websocketHandler,
    close: () => {
      clearInterval(pingTimer);
      for (const [, pending] of pendingCalls.entries()) {
        clearTimeout(pending.timer);
        pending.resolve(offlineToolResult("workspace", "Gateway shutting down."));
      }
      pendingCalls.clear();
      for (const ws of workspaceSockets.values()) {
        try {
          ws.close(1001, "Gateway shutting down");
        } catch {}
      }
      workspaceSockets.clear();
      manager.closeAll();
    },
  };
}

export async function startCrbnGatewayServer(options: CrbnGatewayServerOptions = {}) {
  const port = options.port ?? Number(process.env.CRBN_GATEWAY_PORT || process.env.PORT || 8090);
  const hostname = options.hostname ?? process.env.CRBN_GATEWAY_HOST ?? "0.0.0.0";
  const app = createCrbnGatewayApp(options);
  await app.manager.initExistingTenants();

  const server = Bun.serve<WorkspaceSocketData>({
    port,
    hostname,
    idleTimeout: 255,
    fetch: (req, srv) => {
      const wsResp = app.upgradeWebSocket(req, srv);
      if (wsResp !== null) return wsResp;
      return app.fetch(req);
    },
    websocket: app.websocket,
  });

  return {
    server,
    port: server.port,
    url: `http://${hostname === "0.0.0.0" ? "127.0.0.1" : hostname}:${server.port}`,
    manager: app.manager,
    stop: () => {
      server.stop(true);
      app.close();
    },
  };
}

if (import.meta.main) {
  const handle = await startCrbnGatewayServer();
  console.log(`[crbn-gateway] Listening on ${handle.url} (dataDir: ${handle.manager.dataDir})`);
}
