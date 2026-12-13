import { readBearerToken, timingSafeEqual } from "../../pi-harness/packages/ai/src/auth-gateway/index";
import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import type { Server, ServerWebSocket } from "bun";
import {
  isTenantProviderApiKeyBacked,
  prepareStudioParityGatewayRequestWithMeta,
  resolveDynamicRegistryModel,
  TenantGatewayManager,
  type TenantGatewayManagerOptions,
  type TenantObservedUsageEvent,
  type TenantSyncInput,
} from "./tenant-manager";
import {
  consumePlatformGeminiApiKeyFromEnv,
  estimateGeminiStudioCostUsd,
  generatePlatformGeminiImageRaw,
  generatePlatformGeminiMusicRaw,
  generatePlatformGeminiTtsRaw,
  generatePlatformGeminiVeoRaw,
  inspectPlatformGeminiCapabilities,
  scrubGoogleApiSecrets,
  type GeminiMediaAction,
  type GeminiReferenceImageInput,
} from "./gemini-platform-media";

export interface CrbnGatewayServerOptions extends TenantGatewayManagerOptions {
  port?: number;
  hostname?: string;
  adminKey?: string;
  agentaInternalApiUrl?: string;
  agentaVerifyFetch?: typeof fetch;
  platformGeminiApiKey?: string | null;
  platformMediaFetch?: typeof fetch;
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

const INFERENCE_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const INTERNAL_JSON_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
};

const ENCODER = new TextEncoder();

function isInternalControlPlanePath(rawPathname: string): boolean {
  const pathname = rawPathname.replace(/\/{2,}/g, "/");
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/ws/workspace" ||
    /^(?:\/p\/[^/]+)?(?:\/v1)?\/workspace-tool\/?$/.test(pathname) ||
    /^(?:\/p\/[^/]+)?\/v1\/media(?:\/|$)/.test(pathname)
  );
}

export function isBrowserOriginRequest(req: Request): boolean {
  if (req.headers.get("origin")?.trim()) {
    return true;
  }
  const secFetchSite = (req.headers.get("sec-fetch-site") || "").trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "none") {
    return true;
  }
  const secFetchMode = (req.headers.get("sec-fetch-mode") || "").trim().toLowerCase();
  if (
    secFetchMode === "cors" ||
    secFetchMode === "no-cors" ||
    secFetchMode === "navigate" ||
    secFetchMode === "websocket"
  ) {
    return true;
  }
  return false;
}

function detectRunningInContainer(): boolean {
  if (process.env.CRBN_GATEWAY_IN_DOCKER === "1") return true;
  if (process.env.CRBN_GATEWAY_IN_DOCKER === "0") return false;
  try {
    return fsSync.existsSync("/.dockerenv") || fsSync.existsSync("/run/.containerenv");
  } catch {
    return false;
  }
}

function normalizeIpAddress(raw: string): string {
  const trimmed = raw.trim().replace(/^\[|\]$/g, "").replace(/%.+$/, "").toLowerCase();
  if (trimmed.startsWith("::ffff:")) {
    const maybeV4 = trimmed.slice("::ffff:".length);
    if (net.isIP(maybeV4) === 4) return maybeV4;
  }
  return trimmed;
}

function ipv4ToBigInt(ip: string): bigint | null {
  if (net.isIP(ip) !== 4) return null;
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let acc = 0n;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    acc = (acc << 8n) | BigInt(n);
  }
  return acc;
}

function ipv6ToBigInt(ip: string): bigint | null {
  if (net.isIP(ip) !== 6) return null;
  let normalized = ip;
  // Handle embedded IPv4 tail in IPv6 (e.g. ::ffff:192.0.2.128)
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const v4Val = ipv4ToBigInt(normalized.slice(lastColon + 1));
    if (v4Val === null) return null;
    const hi = Number((v4Val >> 16n) & 0xffffn).toString(16);
    const lo = Number(v4Val & 0xffffn).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = halves.length === 2 ? 8 - (head.length + tail.length) : 0;
  if (missing < 0) return null;
  const groups = halves.length === 2 ? [...head, ...Array(missing).fill("0"), ...tail] : head;
  if (groups.length !== 8) return null;
  let acc = 0n;
  for (const g of groups) {
    const val = Number.parseInt(g, 16);
    if (!Number.isFinite(val) || val < 0 || val > 0xffff) return null;
    acc = (acc << 16n) | BigInt(val);
  }
  return acc;
}

export function isIpInCidr(rawIp: string, rawCidr: string): boolean {
  const ip = normalizeIpAddress(rawIp);
  const cidrTrimmed = rawCidr.trim();
  if (!ip || !cidrTrimmed) return false;
  const slashIdx = cidrTrimmed.indexOf("/");
  const baseIp = normalizeIpAddress(slashIdx === -1 ? cidrTrimmed : cidrTrimmed.slice(0, slashIdx));
  const ipFamily = net.isIP(ip);
  const baseFamily = net.isIP(baseIp);
  if (!ipFamily || ipFamily !== baseFamily) return false;

  const totalBits = ipFamily === 4 ? 32 : 128;
  const prefixBits =
    slashIdx === -1 ? totalBits : Number.parseInt(cidrTrimmed.slice(slashIdx + 1), 10);
  if (!Number.isInteger(prefixBits) || prefixBits < 0 || prefixBits > totalBits) return false;

  const ipNum = ipFamily === 4 ? ipv4ToBigInt(ip) : ipv6ToBigInt(ip);
  const baseNum = baseFamily === 4 ? ipv4ToBigInt(baseIp) : ipv6ToBigInt(baseIp);
  if (ipNum === null || baseNum === null) return false;
  if (prefixBits === 0) return true;

  const shift = BigInt(totalBits - prefixBits);
  return (ipNum >> shift) === (baseNum >> shift);
}

const CONTAINER_PRIVATE_BRIDGE_CIDRS = [
  "10.0.0.0/8", // RFC1918 Class A (custom Docker bip / Podman / Kubernetes)
  "172.16.0.0/12", // RFC1918 Class B (default Docker bridge)
  "192.168.0.0/16", // RFC1918 Class C (Docker Desktop / OrbStack / Colima / Lima / Rancher VM NAT)
  "198.18.0.0/15", // Benchmarking/OrbStack container NAT
  "fc00::/7", // IPv6 Unique Local Addresses (Docker IPv6 / OrbStack fd07::/48)
] as const;

function getActiveContainerInterfaceCidrs(): string[] {
  try {
    const interfaces = os.networkInterfaces();
    const cidrs: string[] = [];
    for (const entries of Object.values(interfaces)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (entry && !entry.internal && typeof entry.cidr === "string" && entry.cidr) {
          cidrs.push(entry.cidr);
        }
      }
    }
    return cidrs;
  } catch {
    return [];
  }
}

export function isLocalAdminPeerIp(
  rawClientIp: string | undefined | null,
  inContainer = detectRunningInContainer()
): boolean {
  if (!rawClientIp) return false;
  const ip = normalizeIpAddress(rawClientIp);
  if (!ip || !net.isIP(ip)) return false;

  if (isIpInCidr(ip, "127.0.0.0/8") || isIpInCidr(ip, "::1/128")) {
    return true;
  }

  const configuredCidrs = (process.env.CRBN_GATEWAY_TRUSTED_CIDRS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const cidr of configuredCidrs) {
    if (isIpInCidr(ip, cidr)) return true;
  }

  if (inContainer) {
    for (const ifaceCidr of getActiveContainerInterfaceCidrs()) {
      if (isIpInCidr(ip, ifaceCidr)) return true;
    }
    for (const privateCidr of CONTAINER_PRIVATE_BRIDGE_CIDRS) {
      if (isIpInCidr(ip, privateCidr)) return true;
    }
  }

  return false;
}

function verifyAdminKey(
  req: Request,
  adminKey?: string,
  clientIp?: string,
  inContainer?: boolean
): boolean {
  if (isBrowserOriginRequest(req)) {
    return false;
  }
  if (!adminKey) {
    if (!isLocalAdminPeerIp(clientIp, inContainer)) {
      return false;
    }
    const hasInternalHeader = Boolean(req.headers.get("x-crbn-admin-client")?.trim());
    if (req.method === "DELETE" && !hasInternalHeader) {
      return false;
    }
    if (req.method === "POST" || req.method === "PUT") {
      const ct = (req.headers.get("content-type") || "").toLowerCase();
      if (!ct.includes("application/json") && !hasInternalHeader) {
        return false;
      }
    }
    return true;
  }
  const presented = readBearerToken(req);
  if (!presented) return false;
  return timingSafeEqual(ENCODER.encode(presented), ENCODER.encode(adminKey));
}

export function createCrbnGatewayApp(
  options: CrbnGatewayServerOptions & { rpcTimeoutMs?: number } = {}
) {
  const workspaceSockets = new Map<string, ServerWebSocket<WorkspaceSocketData>>();
  const pendingCalls = new Map<string, PendingWorkspaceRpc>();
  const budgetPolicies = new Map<
    string,
    { blocked: boolean; reason: string; dailySpendUsd?: number; capUsd?: number; updatedAt: number }
  >();
  const pendingUsageByKey = new Map<string, Array<Record<string, unknown>>>();
  const tenantUsageTotals = new Map<
    string,
    { totalRequests: number; totalTokens: number; totalCostUsd: number; byAgent: Record<string, number> }
  >();
  const tenantMediaUsageTotals = new Map<
    string,
    {
      totalRequests: number;
      totalCostUsd: number;
      byAction: Record<string, number>;
      byAgent: Record<string, number>;
    }
  >();

  const socketKey = (tenantId: string, project: string): string =>
    `${tenantId}::${project.trim().toLowerCase()}`;

  const resolveProjectForTenantUsage = (tenantId: string, hintedProject?: string): string => {
    if (hintedProject && hintedProject !== "default") return hintedProject;
    const matchingProjects: string[] = [];
    for (const [, ws] of workspaceSockets.entries()) {
      if (ws.data.tenantId === tenantId && ws.data.project) {
        matchingProjects.push(ws.data.project);
      }
    }
    return matchingProjects.length === 1 ? matchingProjects[0]! : hintedProject || "";
  };

  const handleObservedUsage = (evt: TenantObservedUsageEvent) => {
    const agentId = (evt.agentId || "ops").trim() || "ops";
    const summary = tenantUsageTotals.get(evt.tenantId) || {
      totalRequests: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      byAgent: {},
    };
    summary.totalRequests += 1;
    summary.totalTokens += evt.totalTokens;
    summary.totalCostUsd = Number((summary.totalCostUsd + evt.costUsd).toFixed(6));
    summary.byAgent[agentId] = Number(((summary.byAgent[agentId] || 0) + evt.costUsd).toFixed(6));
    tenantUsageTotals.set(evt.tenantId, summary);

    const project = resolveProjectForTenantUsage(evt.tenantId, evt.project);
    const qualifiedModel = evt.model.includes("/") ? evt.model : `${evt.provider}/${evt.model}`;
    const frame: Record<string, unknown> = {
      type: "llm_usage",
      eventId: crypto.randomUUID(),
      tenantId: evt.tenantId,
      project,
      agentId,
      provider: evt.provider,
      model: qualifiedModel,
      promptTokens: evt.promptTokens,
      completionTokens: evt.completionTokens,
      totalTokens: evt.totalTokens,
      costUsd: evt.costUsd,
      timestamp: evt.timestamp,
    };

    if (project) {
      const key = socketKey(evt.tenantId, project);
      const ws = workspaceSockets.get(key);
      if (ws) {
        try {
          ws.send(JSON.stringify(frame));
          return;
        } catch {}
      }
      const q = pendingUsageByKey.get(key) || [];
      if (q.length >= 256) q.shift();
      q.push(frame);
      pendingUsageByKey.set(key, q);
    } else {
      const tenantKey = `${evt.tenantId}::*`;
      const q = pendingUsageByKey.get(tenantKey) || [];
      if (q.length >= 256) q.shift();
      q.push(frame);
      pendingUsageByKey.set(tenantKey, q);
    }
  };

  const manager = new TenantGatewayManager({
    ...options,
    onUsageObserved: handleObservedUsage,
  });
  const adminKey = options.adminKey ?? process.env.CRBN_GATEWAY_ADMIN_KEY?.trim() ?? "";
  const agentaInternalApiUrl = (
    options.agentaInternalApiUrl ??
    process.env.CRBN_GATEWAY_AGENTA_INTERNAL_URL ??
    ""
  )
    .trim()
    .replace(/\/+$/, "");
  const agentaVerifyFetch = options.agentaVerifyFetch ?? globalThis.fetch;
  const verifiedAgentaTenantCache = new Map<string, number>();
  const platformGeminiApiKey =
    options.platformGeminiApiKey !== undefined
      ? options.platformGeminiApiKey?.trim() || null
      : consumePlatformGeminiApiKeyFromEnv();
  const platformMediaFetch = options.platformMediaFetch ?? globalThis.fetch;
  const verifiedAgentaUserCache = new Map<string, { userId: string; expiresAt: number }>();
  const TENANT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const AGENTA_API_KEY_RE = /^[A-Za-z0-9_-]{4,40}\.[A-Za-z0-9_-]{16,160}$/;
  const rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_WORKSPACE_RPC_TIMEOUT_MS;

  const verifyTenantAdminOrAgentaKey = async (
    req: Request,
    rawTenantId: string,
    clientIp?: string
  ): Promise<boolean> => {
    if (verifyAdminKey(req, adminKey, clientIp, inContainer)) {
      return true;
    }
    if (!agentaInternalApiUrl || isBrowserOriginRequest(req)) {
      return false;
    }
    const hasInternalHeader = Boolean(req.headers.get("x-crbn-admin-client")?.trim());
    if (req.method === "DELETE" && !hasInternalHeader) {
      return false;
    }
    if (req.method === "POST" || req.method === "PUT") {
      const ct = (req.headers.get("content-type") || "").toLowerCase();
      if (!ct.includes("application/json") && !hasInternalHeader) {
        return false;
      }
    }
    const cleanTenantId = rawTenantId.trim();
    if (!TENANT_UUID_RE.test(cleanTenantId)) {
      return false;
    }
    const rawApiKey = req.headers.get("x-agenta-api-key")?.trim() || "";
    const rawBearer = req.headers.get("x-agenta-access-token")?.trim() || "";
    let agentaAuthHeader = "";
    if (rawApiKey) {
      if (!AGENTA_API_KEY_RE.test(rawApiKey)) return false;
      agentaAuthHeader = `ApiKey ${rawApiKey}`;
    } else if (rawBearer) {
      agentaAuthHeader = `Bearer ${rawBearer}`;
    } else {
      return false;
    }

    const cacheDigest = crypto
      .createHash("sha256")
      .update(`${cleanTenantId.toLowerCase()}:${agentaAuthHeader}`)
      .digest("hex");
    const now = Date.now();
    const cachedUntil = verifiedAgentaTenantCache.get(cacheDigest);
    if (cachedUntil && cachedUntil > now) {
      return true;
    }

    try {
      const checkUrl =
        `${agentaInternalApiUrl}/access/permissions/check` +
        `?scope_type=project&scope_id=${encodeURIComponent(cleanTenantId)}` +
        `&resource_type=service&project_id=${encodeURIComponent(cleanTenantId)}`;
      const res = await agentaVerifyFetch(checkUrl, {
        method: "GET",
        headers: { Authorization: agentaAuthHeader },
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return false;
      const data = (await res.json().catch(() => null)) as { effect?: string } | null;
      if (data?.effect !== "allow") return false;

      if (verifiedAgentaTenantCache.size >= 4096) {
        const firstKey = verifiedAgentaTenantCache.keys().next().value;
        if (firstKey) verifiedAgentaTenantCache.delete(firstKey);
      }
      verifiedAgentaTenantCache.set(cacheDigest, now + 60_000);
      return true;
    } catch {
      return false;
    }
  };

  const verifyPlatformMediaCaller = async (
    req: Request,
    clientIp?: string
  ): Promise<{ ok: true; actorKey: string; tenantId?: string } | { ok: false }> => {
    if (isBrowserOriginRequest(req)) {
      return { ok: false };
    }
    const bearer = readBearerToken(req);
    const tenant = manager.findTenantByBearer(bearer);
    if (tenant) {
      return { ok: true, actorKey: tenant.tenantId, tenantId: tenant.tenantId };
    }
    const hintedProjectId = (req.headers.get("x-agenta-project-id") || "").trim();
    if (hintedProjectId && TENANT_UUID_RE.test(hintedProjectId)) {
      if (await verifyTenantAdminOrAgentaKey(req, hintedProjectId, clientIp)) {
        return { ok: true, actorKey: hintedProjectId, tenantId: hintedProjectId };
      }
    }
    if (verifyAdminKey(req, adminKey, clientIp, inContainer)) {
      return {
        ok: true,
        actorKey: hintedProjectId || "platform-local",
        ...(hintedProjectId ? { tenantId: hintedProjectId } : {}),
      };
    }
    const rawUserToken = (req.headers.get("x-agenta-access-token") || bearer || "").trim();
    if (agentaInternalApiUrl && rawUserToken) {
      const digest = crypto.createHash("sha256").update(rawUserToken).digest("hex");
      const now = Date.now();
      const cached = verifiedAgentaUserCache.get(digest);
      if (cached && cached.expiresAt > now) {
        return {
          ok: true,
          actorKey: hintedProjectId || `user:${cached.userId}`,
          ...(hintedProjectId ? { tenantId: hintedProjectId } : {}),
        };
      }
      try {
        const profileRes = await agentaVerifyFetch(`${agentaInternalApiUrl}/profile`, {
          method: "GET",
          headers: { Authorization: `Bearer ${rawUserToken}` },
          signal: AbortSignal.timeout(4000),
        });
        if (profileRes.ok) {
          const profile = (await profileRes.json().catch(() => null)) as {
            id?: string | number;
            uid?: string;
          } | null;
          const userId = String(profile?.id || profile?.uid || "").trim();
          if (userId) {
            if (verifiedAgentaUserCache.size >= 4096) {
              const first = verifiedAgentaUserCache.keys().next().value;
              if (first) verifiedAgentaUserCache.delete(first);
            }
            verifiedAgentaUserCache.set(digest, { userId, expiresAt: now + 60_000 });
            return {
              ok: true,
              actorKey: hintedProjectId || `user:${userId}`,
              ...(hintedProjectId ? { tenantId: hintedProjectId } : {}),
            };
          }
        }
      } catch {}
    }
    return { ok: false };
  };

  const recordPlatformMediaUsage = (params: {
    actorKey: string;
    tenantId?: string;
    project?: string;
    agentId: string;
    action: GeminiMediaAction;
    modelUsed: string;
    costUsd: number;
  }) => {
    const summary = tenantMediaUsageTotals.get(params.actorKey) || {
      totalRequests: 0,
      totalCostUsd: 0,
      byAction: {},
      byAgent: {},
    };
    summary.totalRequests += 1;
    summary.totalCostUsd = Number((summary.totalCostUsd + params.costUsd).toFixed(6));
    summary.byAction[params.action] = (summary.byAction[params.action] || 0) + 1;
    summary.byAgent[params.agentId] = Number(
      ((summary.byAgent[params.agentId] || 0) + params.costUsd).toFixed(6)
    );
    tenantMediaUsageTotals.set(params.actorKey, summary);

    if (params.tenantId) {
      const resolvedProject = resolveProjectForTenantUsage(params.tenantId, params.project);
      if (resolvedProject) {
        const ws = workspaceSockets.get(socketKey(params.tenantId, resolvedProject));
        if (ws) {
          try {
            ws.send(
              JSON.stringify({
                type: "media_usage",
                eventId: crypto.randomUUID(),
                tenantId: params.tenantId,
                project: resolvedProject,
                agentId: params.agentId,
                action: params.action,
                model: params.modelUsed,
                costUsd: params.costUsd,
                timestamp: Date.now(),
              })
            );
          } catch {}
        }
      }
    }
  };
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
    if (isBrowserOriginRequest(req)) {
      return Response.json(
        {
          error: {
            message: "Browser origin requests are forbidden on workspace tunnel endpoints",
            type: "permission_error",
          },
        },
        { status: 403, headers: INTERNAL_JSON_HEADERS }
      );
    }
    const bearer = readBearerToken(req) || url.searchParams.get("token")?.trim() || undefined;
    const tenant = manager.findTenantByBearer(bearer);
    if (!tenant) {
      return Response.json(
        { error: { message: "Invalid or missing tenant bearer token", type: "authentication_error" } },
        { status: 401, headers: INTERNAL_JSON_HEADERS }
      );
    }
    const project = (url.searchParams.get("project") || "").trim();
    if (!project) {
      return Response.json(
        { error: { message: "Missing required query parameter: project", type: "invalid_request_error" } },
        { status: 400, headers: INTERNAL_JSON_HEADERS }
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
      { status: 500, headers: INTERNAL_JSON_HEADERS }
    );
  };

  const inContainer = detectRunningInContainer();

  const fetchHandler = async (req: Request, clientIp?: string): Promise<Response> => {
    const url = new URL(req.url);
    const isInternalPath = isInternalControlPlanePath(url.pathname);

    if (isInternalPath && isBrowserOriginRequest(req)) {
      return Response.json(
        {
          error: {
            message: "Browser origin requests are forbidden on internal gateway endpoints",
            type: "permission_error",
          },
        },
        { status: 403, headers: INTERNAL_JSON_HEADERS }
      );
    }

    if (req.method === "OPTIONS") {
      if (isInternalPath) {
        return new Response(null, { status: 403, headers: INTERNAL_JSON_HEADERS });
      }
      return new Response(null, { status: 204, headers: INFERENCE_CORS_HEADERS });
    }

    if (url.pathname === "/healthz" || url.pathname === "/v1/healthz") {
      return Response.json(
        {
          status: "ok",
          service: "crbn-gateway",
          tenants: manager.listTenantSummaries().length,
          connectedWorkspaces: workspaceSockets.size,
        },
        { headers: INFERENCE_CORS_HEADERS }
      );
    }

    // Admin: Sync credentials & custom providers for a tenant/project
    const syncMatch = url.pathname.match(/^\/admin\/tenants\/([^/]+)\/sync\/?$/);
    if (syncMatch && req.method === "POST") {
      const tenantId = decodeURIComponent(syncMatch[1]);
      if (!(await verifyTenantAdminOrAgentaKey(req, tenantId, clientIp))) {
        return Response.json(
          { error: { message: "Unauthorized admin key", type: "authentication_error" } },
          { status: 401, headers: INTERNAL_JSON_HEADERS }
        );
      }
      try {
        const body = (await req.json()) as TenantSyncInput;
        const result = await manager.syncTenant(tenantId, body);
        return Response.json(result, {
          headers: {
            ...INTERNAL_JSON_HEADERS,
            "X-Crbn-Gateway-Runtime": inContainer ? "container" : "host",
          },
        });
      } catch (err) {
        return Response.json(
          {
            error: {
              message: err instanceof Error ? err.message : String(err),
              type: "invalid_request_error",
            },
          },
        { status: 400, headers: INTERNAL_JSON_HEADERS }
        );
      }
    }

    // Admin: Inspect tenant status
    const statusMatch = url.pathname.match(/^\/admin\/tenants\/([^/]+)\/status\/?$/);
    if (statusMatch && req.method === "GET") {
      const tenantId = decodeURIComponent(statusMatch[1]);
      if (!(await verifyTenantAdminOrAgentaKey(req, tenantId, clientIp))) {
        return Response.json(
          { error: { message: "Unauthorized admin key", type: "authentication_error" } },
          { status: 401, headers: INTERNAL_JSON_HEADERS }
        );
      }
      try {
        const { tenantId: sanitizedId, runtime } = manager.peekTenant(tenantId);
        const avail = runtime ? runtime.registry.getAvailable("chat") : [];
        const usageSummary = tenantUsageTotals.get(sanitizedId) || {
          totalRequests: 0,
          totalTokens: 0,
          totalCostUsd: 0,
          byAgent: {},
        };
        return Response.json(
          {
            tenantId: sanitizedId,
            exists: Boolean(runtime),
            availableModelCount: avail.length,
            authenticatedProviders: Array.from(new Set(avail.map((m) => m.provider))),
            meteredUsage: usageSummary,
            meteredMediaUsage: tenantMediaUsageTotals.get(sanitizedId) || {
              totalRequests: 0,
              totalCostUsd: 0,
              byAction: {},
              byAgent: {},
            },
          },
          { headers: INTERNAL_JSON_HEADERS }
        );
      } catch (err) {
        return Response.json(
          {
            error: {
              message: err instanceof Error ? err.message : String(err),
              type: "invalid_request_error",
            },
          },
          { status: 400, headers: INTERNAL_JSON_HEADERS }
        );
      }
    }

    // Admin: Delete tenant credentials, SQLite broker, and active workspace sockets
    const deleteTenantMatch = url.pathname.match(/^\/admin\/tenants\/([^/]+)\/?$/);
    if (deleteTenantMatch && req.method === "DELETE") {
      const tenantId = decodeURIComponent(deleteTenantMatch[1]);
      if (!(await verifyTenantAdminOrAgentaKey(req, tenantId, clientIp))) {
        return Response.json(
          { error: { message: "Unauthorized admin key", type: "authentication_error" } },
          { status: 401, headers: INTERNAL_JSON_HEADERS }
        );
      }
      try {
        for (const [wsKey, ws] of workspaceSockets.entries()) {
          if (wsKey.startsWith(`${tenantId}::`)) {
            workspaceSockets.delete(wsKey);
            try {
              ws.close(1000, "Tenant deleted");
            } catch {}
          }
        }
        const deleted = await manager.deleteTenant(tenantId);
        return Response.json({ deleted, tenantId }, { headers: INTERNAL_JSON_HEADERS });
      } catch (err) {
        return Response.json(
          {
            error: {
              message: err instanceof Error ? err.message : String(err),
              type: "invalid_request_error",
            },
          },
        { status: 400, headers: INTERNAL_JSON_HEADERS }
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
          { status: 401, headers: INTERNAL_JSON_HEADERS }
        );
      }
      const body = (await req.json().catch(() => ({}))) as {
        project?: string;
        agentId?: string;
        agentSig?: string;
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
          { status: 400, headers: INTERNAL_JSON_HEADERS }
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
          { status: 400, headers: INTERNAL_JSON_HEADERS }
        );
      }

      const activeWs = workspaceSockets.get(socketKey(tenant.tenantId, project));
      if (!activeWs) {
        return Response.json(offlineToolResult(project), { headers: INTERNAL_JSON_HEADERS });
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
        const forwardedAgentSig =
          (typeof body.agentSig === "string" && body.agentSig.trim()) ||
          (req.headers.get("x-crbn-agent-sig") || "").trim() ||
          undefined;
        activeWs.send(
          JSON.stringify({
            type: "tool_request",
            callId,
            project,
            agentId,
            ...(forwardedAgentSig ? { agentSig: forwardedAgentSig } : {}),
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

      return Response.json(rpcResult, { headers: INTERNAL_JSON_HEADERS });
    }

    // Platform Media Engine (/v1/media/models & /v1/media/generate) — master Gemini key stays strictly inside crbn-gateway
    const mediaRouteMatch = url.pathname.match(/^(?:\/p\/([^/]+))?\/v1\/media\/(models|generate)\/?$/);
    if (mediaRouteMatch && req.method === "POST") {
      const mediaAuth = await verifyPlatformMediaCaller(req, clientIp);
      if (!mediaAuth.ok) {
        return Response.json(
          {
            error: "unauthorized",
            detail: "Valid platform session or tenant authentication is required for media generation.",
          },
          { status: 401, headers: INTERNAL_JSON_HEADERS }
        );
      }

      const subRoute = mediaRouteMatch[2];
      if (subRoute === "models") {
        const caps = await inspectPlatformGeminiCapabilities({
          apiKey: platformGeminiApiKey,
          keySource: platformGeminiApiKey ? "platform_gateway" : "none",
          fetchImpl: platformMediaFetch,
        });
        return Response.json(caps, { headers: INTERNAL_JSON_HEADERS });
      }

      if (!platformGeminiApiKey) {
        return Response.json(
          {
            error: "media_provider_not_configured",
            detail:
              "Platform Gemini Media Engine is not configured on crbn-gateway (CRBN_PLATFORM_GEMINI_API_KEY is unset on the gateway server).",
          },
          { status: 503, headers: INTERNAL_JSON_HEADERS }
        );
      }

      const body = (await req.json().catch(() => ({}))) as {
        action?: GeminiMediaAction;
        prompt?: string;
        progression?: string;
        text?: string;
        voice?: string;
        aspect?: string;
        size?: string;
        durationSec?: number;
        quality?: string;
        model?: string;
        projectName?: string;
        agentId?: string;
        referenceImages?: Array<{ base64?: string; mimeType?: string }>;
        lastFrameImage?: { base64?: string; mimeType?: string } | null;
      };

      const action: GeminiMediaAction =
        body.action === "image" ||
        body.action === "bg-image" ||
        body.action === "ai-clip" ||
        body.action === "tts" ||
        body.action === "music"
          ? body.action
          : "image";
      const hintedProject =
        (mediaRouteMatch[1] ? decodeURIComponent(mediaRouteMatch[1]).trim() : "") ||
        (typeof body.projectName === "string" ? body.projectName.trim() : "") ||
        (req.headers.get("x-crbn-project") || "").trim();
      const agentId =
        (typeof body.agentId === "string" && body.agentId.trim()) ||
        (req.headers.get("x-crbn-agent-role") || "").trim() ||
        "creative";

      if (mediaAuth.tenantId) {
        const resolvedProj = resolveProjectForTenantUsage(mediaAuth.tenantId, hintedProject);
        const policyState = resolvedProj
          ? budgetPolicies.get(socketKey(mediaAuth.tenantId, resolvedProj))
          : undefined;
        if (policyState?.blocked) {
          return Response.json(
            {
              error: "daily_spend_cap_exceeded",
              detail: policyState.reason,
            },
            { status: 429, headers: INTERNAL_JSON_HEADERS }
          );
        }
      }

      const decodedRefs: GeminiReferenceImageInput[] = [];
      if (Array.isArray(body.referenceImages)) {
        for (const item of body.referenceImages) {
          if (item && typeof item.base64 === "string" && item.base64.length > 0) {
            decodedRefs.push({
              bytes: new Uint8Array(Buffer.from(item.base64, "base64")),
              mimeType: item.mimeType || "image/png",
            });
          }
        }
      }
      const decodedLastFrame: GeminiReferenceImageInput | null =
        body.lastFrameImage &&
        typeof body.lastFrameImage.base64 === "string" &&
        body.lastFrameImage.base64.length > 0
          ? {
              bytes: new Uint8Array(Buffer.from(body.lastFrameImage.base64, "base64")),
              mimeType: body.lastFrameImage.mimeType || "image/png",
            }
          : null;

      if (action === "image" || action === "bg-image") {
        const imgRes = await generatePlatformGeminiImageRaw({
          apiKey: platformGeminiApiKey,
          prompt: body.prompt || "",
          mode: action,
          aspect: body.aspect,
          size: body.size,
          quality: body.quality,
          model: body.model,
          referenceImages: decodedRefs,
          fetchImpl: platformMediaFetch,
        });
        if (!imgRes.ok) {
          return Response.json(
            {
              error: imgRes.error,
              detail: scrubGoogleApiSecrets(imgRes.detail, platformGeminiApiKey),
            },
            { status: imgRes.status, headers: INTERNAL_JSON_HEADERS }
          );
        }
        const costUsd = estimateGeminiStudioCostUsd({
          action,
          model: imgRes.modelUsed,
          quality: body.quality,
        });
        recordPlatformMediaUsage({
          actorKey: mediaAuth.actorKey,
          tenantId: mediaAuth.tenantId,
          project: hintedProject,
          agentId,
          action,
          modelUsed: imgRes.modelUsed,
          costUsd,
        });
        return new Response(imgRes.bytes, {
          status: 200,
          headers: {
            ...INTERNAL_JSON_HEADERS,
            "Content-Type": imgRes.mimeType,
            "X-Crbn-Media-Model": imgRes.modelUsed,
            "X-Crbn-Media-Cost-Usd": String(costUsd),
          },
        });
      }

      if (action === "ai-clip") {
        const veoRes = await generatePlatformGeminiVeoRaw({
          apiKey: platformGeminiApiKey,
          prompt: body.prompt || "",
          progression: body.progression,
          aspect: body.aspect,
          durationSec: body.durationSec,
          quality: body.quality,
          model: body.model,
          referenceImage: decodedRefs[0] || null,
          lastFrameImage: decodedLastFrame,
          fetchImpl: platformMediaFetch,
        });
        if (!veoRes.ok) {
          return Response.json(
            {
              error: veoRes.error,
              detail: scrubGoogleApiSecrets(veoRes.detail, platformGeminiApiKey),
            },
            { status: veoRes.status, headers: INTERNAL_JSON_HEADERS }
          );
        }
        const costUsd = estimateGeminiStudioCostUsd({
          action: "ai-clip",
          model: veoRes.modelUsed,
          quality: body.quality,
          durationSec: veoRes.durationSec,
        });
        recordPlatformMediaUsage({
          actorKey: mediaAuth.actorKey,
          tenantId: mediaAuth.tenantId,
          project: hintedProject,
          agentId,
          action: "ai-clip",
          modelUsed: veoRes.modelUsed,
          costUsd,
        });
        return new Response(veoRes.videoBytes, {
          status: 200,
          headers: {
            ...INTERNAL_JSON_HEADERS,
            "Content-Type": "video/mp4",
            "X-Crbn-Media-Model": veoRes.modelUsed,
            "X-Crbn-Media-Mode": veoRes.mode,
            "X-Crbn-Media-Duration-Sec": String(veoRes.durationSec),
            "X-Crbn-Media-Cost-Usd": String(costUsd),
          },
        });
      }

      if (action === "tts") {
        const ttsRes = await generatePlatformGeminiTtsRaw({
          apiKey: platformGeminiApiKey,
          text: body.text || "",
          voice: body.voice,
          model: body.model,
          fetchImpl: platformMediaFetch,
        });
        if (!ttsRes.ok) {
          return Response.json(
            {
              error: ttsRes.error,
              detail: scrubGoogleApiSecrets(ttsRes.detail, platformGeminiApiKey),
            },
            { status: ttsRes.status, headers: INTERNAL_JSON_HEADERS }
          );
        }
        const costUsd = estimateGeminiStudioCostUsd({ action: "tts", model: ttsRes.modelUsed });
        recordPlatformMediaUsage({
          actorKey: mediaAuth.actorKey,
          tenantId: mediaAuth.tenantId,
          project: hintedProject,
          agentId,
          action: "tts",
          modelUsed: ttsRes.modelUsed,
          costUsd,
        });
        return new Response(ttsRes.bytes, {
          status: 200,
          headers: {
            ...INTERNAL_JSON_HEADERS,
            "Content-Type": ttsRes.mimeType,
            "X-Crbn-Media-Model": ttsRes.modelUsed,
            "X-Crbn-Media-Voice": ttsRes.voiceUsed,
            "X-Crbn-Media-Cost-Usd": String(costUsd),
          },
        });
      }

      if (action === "music") {
        const musRes = await generatePlatformGeminiMusicRaw({
          apiKey: platformGeminiApiKey,
          prompt: body.prompt || body.text || "",
          model: body.model,
          fetchImpl: platformMediaFetch,
        });
        if (!musRes.ok) {
          return Response.json(
            {
              error: musRes.error,
              detail: scrubGoogleApiSecrets(musRes.detail, platformGeminiApiKey),
            },
            { status: musRes.status, headers: INTERNAL_JSON_HEADERS }
          );
        }
        const costUsd = estimateGeminiStudioCostUsd({ action: "music", model: musRes.modelUsed });
        recordPlatformMediaUsage({
          actorKey: mediaAuth.actorKey,
          tenantId: mediaAuth.tenantId,
          project: hintedProject,
          agentId,
          action: "music",
          modelUsed: musRes.modelUsed,
          costUsd,
        });
        return new Response(musRes.bytes, {
          status: 200,
          headers: {
            ...INTERNAL_JSON_HEADERS,
            "Content-Type": musRes.mimeType,
            "X-Crbn-Media-Model": musRes.modelUsed,
            "X-Crbn-Media-Cost-Usd": String(costUsd),
          },
        });
      }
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
          { status: 401, headers: INFERENCE_CORS_HEADERS }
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
      const prepared = await prepareStudioParityGatewayRequestWithMeta(
        targetReq,
        tenant.registry,
        tenant.defaultReasoningEffort,
        tenant.agentReasoningEfforts
      );
      const urlProject = projectV1Match ? decodeURIComponent(projectV1Match[1]!).trim() : "";
      const resolvedProject = resolveProjectForTenantUsage(
        tenant.tenantId,
        urlProject || prepared.project
      );
      const resolvedAgent = (prepared.agentId || "ops").trim() || "ops";

      // Enforce Founder daily spend cap before forwarding paid LLM requests
      if (req.method === "POST") {
        let policyState = resolvedProject
          ? budgetPolicies.get(socketKey(tenant.tenantId, resolvedProject))
          : undefined;
        if (!policyState && !resolvedProject) {
          for (const [bKey, state] of budgetPolicies.entries()) {
            if (bKey.startsWith(`${tenant.tenantId}::`) && state.blocked) {
              policyState = state;
              break;
            }
          }
        }
        if (policyState?.blocked) {
          const rawModel = (prepared.modelId || "").toLowerCase();
          const resolvedModel = prepared.modelId
            ? resolveDynamicRegistryModel(tenant.registry, prepared.modelId)
            : undefined;
          const isNonApiKeyModel =
            rawModel.startsWith("ollama/") ||
            rawModel.startsWith("local/") ||
            rawModel.startsWith("lmstudio/") ||
            (resolvedModel
              ? !isTenantProviderApiKeyBacked(tenant.storage, resolvedModel.provider)
              : false);
          if (!isNonApiKeyModel) {
            return Response.json(
              {
                error: {
                  message: policyState.reason,
                  type: "budget_exceeded_error",
                  code: "daily_spend_cap_exceeded",
                },
              },
              { status: 429, headers: INFERENCE_CORS_HEADERS }
            );
          }
        }
      }

      const attributedHeaders = new Headers(prepared.request.headers);
      attributedHeaders.set("x-omp-install-id", `crbn-project:${resolvedProject || "default"}`);
      attributedHeaders.set("x-omp-app", `crbn-agent:${resolvedAgent}`);
      const attributedReq = new Request(prepared.request, { headers: attributedHeaders });
      return await tenant.router.route(attributedReq, `tenant:${tenant.tenantId}`);
    }

    return Response.json(
      { error: { message: `Not found: ${url.pathname}`, type: "not_found_error" } },
      { status: 404, headers: isInternalPath ? INTERNAL_JSON_HEADERS : INFERENCE_CORS_HEADERS }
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
      // Flush any buffered LLM usage events queued before the workspace socket opened
      for (const qKey of [key, `${ws.data.tenantId}::*`]) {
        const queued = pendingUsageByKey.get(qKey);
        if (queued && queued.length > 0) {
          pendingUsageByKey.delete(qKey);
          for (const frame of queued) {
            try {
              ws.send(JSON.stringify({ ...frame, project: ws.data.project }));
            } catch {}
          }
        }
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
      if (parsed.type === "budget_policy_sync") {
        const proj =
          (typeof parsed.project === "string" && parsed.project.trim()) || ws.data.project;
        if (proj) {
          budgetPolicies.set(socketKey(ws.data.tenantId, proj), {
            blocked: Boolean(parsed.blocked),
            reason:
              typeof parsed.reason === "string" && parsed.reason.trim()
                ? parsed.reason.trim()
                : "Daily company spend cap exceeded; upgraded to Red-Gate.",
            ...(typeof parsed.dailySpendUsd === "number"
              ? { dailySpendUsd: parsed.dailySpendUsd }
              : {}),
            ...(typeof parsed.capUsd === "number" ? { capUsd: parsed.capUsd } : {}),
            updatedAt: Date.now(),
          });
        }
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
      const clientIp = srv.requestIP(req)?.address;
      const wsResp = app.upgradeWebSocket(req, srv);
      if (wsResp !== null) return wsResp;
      return app.fetch(req, clientIp);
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
