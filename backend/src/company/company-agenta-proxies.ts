import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  agentaUpstreamCircuitBreaker,
  isUpstreamGatewayFailureStatus,
} from "./agenta-circuit-breaker";
import { isValidUuid } from "./templates";

export interface AgentaServiceAuth {
  projId: string;
  apiKey: string;
  apiUrl: string;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

export async function resolveCompanyAgentaServiceAuth(params: {
  projectPath: string;
  projectName?: string;
  initializeIfMissing?: (projectPath: string, projectName: string) => Promise<unknown>;
}): Promise<AgentaServiceAuth | null> {
  const { projectPath, projectName, initializeIfMissing } = params;
  const companyFilePath = path.join(projectPath, ".80degrees_company.json");
  const readAuth = async (): Promise<AgentaServiceAuth | null> => {
    let projId = "";
    let apiKey = process.env.AGENTA_AUTH_KEY || "";
    if (fsSync.existsSync(companyFilePath)) {
      try {
        const parsed: unknown = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
        if (isPlainRecord(parsed)) {
          if (typeof parsed.agentaProjectId === "string") projId = parsed.agentaProjectId;
          if (typeof parsed.agentaApiKey === "string") apiKey = parsed.agentaApiKey;
        }
      } catch {}
    }
    if (!projId || !isValidUuid(projId) || projId === "00000000-0000-0000-0000-000000000001") {
      return null;
    }
    const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
    return { projId, apiKey, apiUrl };
  };

  const existing = await readAuth();
  if (existing) return existing;

  if (
    projectName &&
    initializeIfMissing &&
    process.env.NODE_ENV !== "test" &&
    process.env.BUN_ENV !== "test"
  ) {
    try {
      await initializeIfMissing(projectPath, projectName);
      return await readAuth();
    } catch {}
  }
  return null;
}

export async function forwardAgentaJson(
  auth: AgentaServiceAuth,
  apiPathWithQuery: string,
  method: string,
  body?: unknown,
  timeoutMs = 20_000
): Promise<{ status: number; data: unknown }> {
  if (!agentaUpstreamCircuitBreaker.canAttempt(auth.apiUrl)) {
    return {
      status: 503,
      data: { offline: true, detail: "Agenta runtime is currently offline." },
    };
  }
  const sep = apiPathWithQuery.includes("?") ? "&" : "?";
  const targetUrl = `${auth.apiUrl}${apiPathWithQuery}${sep}project_id=${encodeURIComponent(
    auth.projId
  )}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(auth.apiKey ? { Authorization: `ApiKey ${auth.apiKey}` } : {}),
  };
  if (method === "POST") {
    headers["Idempotency-Key"] = `proxy-${crypto.randomUUID()}`;
  }
  let res: Response;
  try {
    res = await fetch(targetUrl, {
      method,
      headers,
      body:
        method !== "GET" && method !== "HEAD" && body !== undefined
          ? JSON.stringify(body)
          : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    agentaUpstreamCircuitBreaker.recordNetworkFailure(auth.apiUrl);
    throw err;
  }
  agentaUpstreamCircuitBreaker.recordStatus(auth.apiUrl, res.status);
  if (res.status === 204) {
    return { status: 204, data: null };
  }
  const data = await res.json().catch(async () => ({
    detail: (await res.text().catch(() => "")) || `HTTP ${res.status}`,
  }));
  return { status: res.status, data };
}

export async function proxyCompanyToolsRequest(params: {
  auth: AgentaServiceAuth | null;
  subPath: string;
  method: string;
  body?: unknown;
}): Promise<{ status: number; data: unknown }> {
  const { auth, subPath, method, body } = params;
  if (!auth) {
    if (method === "GET" || subPath.includes("/query")) {
      return {
        status: 200,
        data: { count: 0, connections: [], integrations: [], categories: [], providers: [] },
      };
    }
    return { status: 503, data: { detail: "Agenta tools gateway is not connected." } };
  }

  const [rawPathOnly, rawQueryStr] = subPath.split("?");
  let normalizedPath = rawPathOnly;
  if (/^\/catalog\/integrations\/?$/.test(rawPathOnly)) {
    normalizedPath = "/catalog/providers/composio/integrations/";
  } else {
    const shortToolsMatch = rawPathOnly.match(
      /^\/catalog\/integrations\/([^/]+)\/([^/]+)\/tools\/?$/
    );
    if (shortToolsMatch) {
      normalizedPath = `/catalog/providers/${shortToolsMatch[1]}/integrations/${shortToolsMatch[2]}/actions/`;
    }
  }
  const queryParams = new URLSearchParams(rawQueryStr || "");
  if (/^\/connections\/query\/?$/.test(normalizedPath) && isPlainRecord(body)) {
    if (
      typeof body.provider_key === "string" &&
      body.provider_key &&
      !queryParams.has("provider_key")
    ) {
      queryParams.set("provider_key", body.provider_key);
    }
    if (
      typeof body.integration_key === "string" &&
      body.integration_key &&
      !queryParams.has("integration_key")
    ) {
      queryParams.set("integration_key", body.integration_key);
    }
  }
  const qsBuilt = queryParams.toString();
  const effectiveSubPath = qsBuilt ? `${normalizedPath}?${qsBuilt}` : normalizedPath;

  let outboundBody: unknown = body;
  if (/^\/call\/?$/.test(normalizedPath) && method === "POST" && isPlainRecord(body)) {
    if (!body.data && typeof body.integration === "string" && typeof body.action === "string") {
      const provKey =
        typeof body.provider === "string" && body.provider.trim()
          ? body.provider.trim()
          : "composio";
      const integKey = body.integration.trim().toLowerCase();
      const actionKey = body.action.trim();
      const hintSlug =
        typeof body.connection_slug === "string" && body.connection_slug.trim()
          ? body.connection_slug.trim()
          : undefined;

      const qRes = await forwardAgentaJson(
        auth,
        `/tools/connections/query?provider_key=${encodeURIComponent(
          provKey
        )}&integration_key=${encodeURIComponent(integKey)}`,
        "POST",
        {}
      );
      const qConns =
        isPlainRecord(qRes.data) && Array.isArray(qRes.data.connections)
          ? qRes.data.connections.filter(isPlainRecord)
          : [];
      const validConns = qConns.filter((c) => {
        const flags = isPlainRecord(c.flags) ? c.flags : {};
        const rowInteg =
          typeof c.integration_key === "string" ? c.integration_key.toLowerCase() : "";
        return (
          rowInteg === integKey &&
          flags.is_active !== false &&
          flags.is_valid === true &&
          typeof c.slug === "string"
        );
      });
      const chosen =
        (hintSlug
          ? validConns.find((c) => c.slug === hintSlug || c.id === hintSlug)
          : undefined) ||
        validConns.find((c) => c.is_default) ||
        validConns[0];
      const resolvedSlug = typeof chosen?.slug === "string" ? chosen.slug : null;
      if (!resolvedSlug) {
        return {
          status: 200,
          data: {
            ok: false,
            code: "connection_required",
            integration: integKey,
            provider: provKey,
            message: `No active connection found for '${integKey}'. Connect '${integKey}' in Integrations first.`,
          },
        };
      }
      const argsPayload = isPlainRecord(body.arguments) ? body.arguments : {};
      outboundBody = {
        data: {
          id: `call_${crypto.randomUUID().slice(0, 12)}`,
          type: "function",
          function: {
            name: `tools.${provKey}.${integKey}.${actionKey}.${resolvedSlug}`,
            arguments: argsPayload,
          },
        },
      };
    }
  }

  try {
    const agRes = await forwardAgentaJson(
      auth,
      `/tools${effectiveSubPath}`,
      method,
      outboundBody,
      25_000
    );
    if (
      agRes.status === 200 &&
      /^\/call\/?$/.test(normalizedPath) &&
      isPlainRecord(agRes.data) &&
      isPlainRecord(agRes.data.call)
    ) {
      const callObj = agRes.data.call;
      const callData = isPlainRecord(callObj.data) ? callObj.data : null;
      const rawContent = callData?.content;
      if (typeof rawContent === "string") {
        try {
          return { status: 200, data: JSON.parse(rawContent) };
        } catch {
          return { status: 200, data: { result: rawContent, status: callObj.status } };
        }
      }
    }
    if (isUpstreamGatewayFailureStatus(agRes.status)) {
      if (method === "GET" || subPath.includes("/query")) {
        return {
          status: 200,
          data: {
            offline: true,
            count: 0,
            connections: [],
            integrations: [],
            categories: [],
            providers: [],
          },
        };
      }
      return { status: 503, data: { offline: true, detail: "Agenta tools gateway is offline." } };
    }
    return agRes;
  } catch {
    if (method === "GET" || subPath.includes("/query")) {
      return {
        status: 200,
        data: {
          offline: true,
          count: 0,
          connections: [],
          integrations: [],
          categories: [],
          providers: [],
        },
      };
    }
    return {
      status: 503,
      data: { offline: true, detail: "Agenta tools gateway is offline." },
    };
  }
}

export async function proxyCompanyMcpRequest(params: {
  auth: AgentaServiceAuth | null;
  subPath: string;
  method: string;
  body?: unknown;
}): Promise<{ status: number; data: unknown }> {
  const { auth, subPath, method, body } = params;
  if (!auth) {
    if (method === "GET" || subPath.includes("/query")) {
      return { status: 200, data: { count: 0, endpoints: [], secrets: [] } };
    }
    return { status: 503, data: { detail: "Agenta MCP gateway is not connected." } };
  }

  const [pathname] = subPath.split("?");
  try {
    if (/^\/secrets\/?$/.test(pathname)) {
      if (method === "GET") {
        const secRes = await forwardAgentaJson(auth, "/vault/v1/secrets/", "GET");
        const list = Array.isArray(secRes.data) ? secRes.data.filter(isPlainRecord) : [];
        const secrets = list
          .filter((s) => {
            if (
              s.kind !== "custom_secret" &&
              s.kind !== "mcp_secret" &&
              s.kind !== "mcp_token"
            ) {
              return false;
            }
            const hdr = isPlainRecord(s.header) ? s.header : {};
            const slugStr = typeof s.slug === "string" ? s.slug : "";
            if (
              hdr.name === "CRBN Workspace Bridge" ||
              slugStr.startsWith("crbn-workspace-bridge")
            ) {
              return false;
            }
            return true;
          })
          .map((s) => {
            const hdr = isPlainRecord(s.header) ? s.header : {};
            const lifecycle = isPlainRecord(s.lifecycle) ? s.lifecycle : {};
            return {
              id: s.id,
              slug: s.slug || s.id,
              name: typeof hdr.name === "string" && hdr.name ? hdr.name : String(s.slug || s.id),
              created_at: lifecycle.created_at,
            };
          });
        if (isUpstreamGatewayFailureStatus(secRes.status)) {
          return { status: 200, data: { offline: true, count: 0, secrets: [] } };
        }
        return { status: 200, data: { count: secrets.length, secrets } };
      }
      if (method === "POST") {
        const reqBody = isPlainRecord(body) ? body : {};
        const name = typeof reqBody.name === "string" ? reqBody.name.trim() : "";
        const value = typeof reqBody.value === "string" ? reqBody.value : "";
        if (!name || !value) {
          return {
            status: 400,
            data: {
              detail: { code: "invalid_secret", message: "Secret name and value are required." },
            },
          };
        }
        const createRes = await forwardAgentaJson(auth, "/vault/v1/secrets/", "POST", {
          header: { name },
          secret: {
            kind: "custom_secret",
            data: {
              secret: {
                format: "text",
                content: value,
              },
            },
          },
        });
        if (createRes.status >= 200 && createRes.status < 300 && isPlainRecord(createRes.data)) {
          return {
            status: 200,
            data: {
              count: 1,
              secret: {
                id: createRes.data.id,
                slug: createRes.data.slug || createRes.data.id,
                name,
              },
            },
          };
        }
        return createRes;
      }
    }

    const mcpRes = await forwardAgentaJson(auth, `/gateways/mcps${subPath}`, method, body);
    if (isUpstreamGatewayFailureStatus(mcpRes.status)) {
      if (method === "GET" || subPath.includes("/query")) {
        return { status: 200, data: { offline: true, count: 0, endpoints: [], secrets: [] } };
      }
      return { status: 503, data: { offline: true, detail: "Agenta MCP gateway is offline." } };
    }
    return mcpRes;
  } catch {
    if (method === "GET" || subPath.includes("/query")) {
      return { status: 200, data: { offline: true, count: 0, endpoints: [], secrets: [] } };
    }
    return {
      status: 503,
      data: { offline: true, detail: "Agenta MCP gateway is offline." },
    };
  }
}

export async function proxyCompanySkillsRequest(params: {
  auth: AgentaServiceAuth | null;
  subPath: string;
  method: string;
  body?: unknown;
}): Promise<{ status: number; data: unknown }> {
  const { auth, subPath, method, body } = params;
  if (!auth) {
    if (method === "GET" || subPath.includes("/query")) {
      return { status: 200, data: { count: 0, skills: [], builtin: [] } };
    }
    return { status: 503, data: { detail: "Agenta skills registry is not connected." } };
  }
  try {
    const skRes = await forwardAgentaJson(auth, `/skills${subPath}`, method, body);
    if (isUpstreamGatewayFailureStatus(skRes.status)) {
      if (method === "GET" || subPath.includes("/query")) {
        return { status: 200, data: { offline: true, count: 0, skills: [], builtin: [] } };
      }
      return { status: 503, data: { offline: true, detail: "Agenta skills registry is offline." } };
    }
    return skRes;
  } catch {
    if (method === "GET" || subPath.includes("/query")) {
      return { status: 200, data: { offline: true, count: 0, skills: [], builtin: [] } };
    }
    return {
      status: 503,
      data: { offline: true, detail: "Agenta skills registry is offline." },
    };
  }
}

export async function proxyCompanyTriggersRequest(params: {
  auth: AgentaServiceAuth | null;
  subPath: string;
  method: string;
  body?: unknown;
}): Promise<{ status: number; data: unknown }> {
  const { auth, subPath, method, body } = params;
  if (!auth) {
    if (method === "GET" || subPath.includes("/query")) {
      return {
        status: 200,
        data: {
          count: 0,
          schedules: [],
          subscriptions: [],
          deliveries: [],
          connections: [],
          integrations: [],
        },
      };
    }
    return { status: 503, data: { detail: "Agenta triggers service is not connected." } };
  }
  const [pathname] = subPath.split("?");
  const upstreamPath = /^\/connections\/query\/?$/.test(pathname)
    ? `/tools${subPath}`
    : `/triggers${subPath}`;
  try {
    const trigRes = await forwardAgentaJson(auth, upstreamPath, method, body);
    if (isUpstreamGatewayFailureStatus(trigRes.status)) {
      if (method === "GET" || subPath.includes("/query")) {
        return {
          status: 200,
          data: {
            offline: true,
            count: 0,
            schedules: [],
            subscriptions: [],
            deliveries: [],
            connections: [],
            integrations: [],
          },
        };
      }
      return {
        status: 503,
        data: { offline: true, detail: "Agenta triggers service is offline." },
      };
    }
    return trigRes;
  } catch {
    if (method === "GET" || subPath.includes("/query")) {
      return {
        status: 200,
        data: {
          offline: true,
          count: 0,
          schedules: [],
          subscriptions: [],
          deliveries: [],
          connections: [],
          integrations: [],
        },
      };
    }
    return {
      status: 503,
      data: { offline: true, detail: "Agenta triggers service is offline." },
    };
  }
}
