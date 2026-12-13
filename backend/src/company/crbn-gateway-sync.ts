import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelsService } from "../models-service";
import type { ProjectManager } from "../project-manager";
import type { CompanyAgentSummary } from "./company-service";
import {
  isCompanyTestIsolationEnabled,
  isSyntheticTestId,
} from "./company-runtime-config";
import { logCompany } from "./logger";
import { LOCAL_ENGINEERING_UUID } from "./templates";
import {
  COMPANY_DOMAIN_TOOL_SPECS,
  COMPANY_DOMAIN_TOOL_SPECS_DIGEST,
} from "./company-tools-domain";
import { workspaceTunnelManager } from "./workspace-tunnel-client";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CRBN_GATEWAY_SECRET_NAME = "CRBN Model Gateway";
const CRBN_WORKSPACE_BRIDGE_SECRET_NAME = "CRBN Workspace Bridge";
export const CRBN_WORKSPACE_BRIDGE_ENV_BINDING = "CRBN_WORKSPACE_BRIDGE";
const MAX_ALLOWLIST_MODELS = 2000;

let localProxyBearerToken: string | null = null;

export function getLocalProxyBearerToken(): string {
  if (process.env.CRBN_LLM_PROXY_TOKEN?.trim()) {
    return process.env.CRBN_LLM_PROXY_TOKEN.trim();
  }
  if (!localProxyBearerToken) {
    try {
      const configDir = path.join(os.homedir(), ".80degrees");
      const tokenPath = path.join(configDir, "llm_proxy_token");
      if (fsSync.existsSync(tokenPath)) {
        const saved = fsSync.readFileSync(tokenPath, "utf-8").trim();
        if (saved.startsWith("crbnlocal_") && saved.length >= 32) {
          localProxyBearerToken = saved;
          return localProxyBearerToken;
        }
      }
      fsSync.mkdirSync(configDir, { recursive: true });
      const generated = `crbnlocal_${crypto.randomBytes(24).toString("hex")}`;
      fsSync.writeFileSync(tokenPath, generated, { encoding: "utf-8", mode: 0o600 });
      localProxyBearerToken = generated;
    } catch {
      localProxyBearerToken = `crbnlocal_${crypto.randomBytes(24).toString("hex")}`;
    }
  }
  return localProxyBearerToken;
}

export interface CrbnGatewayLlmConfig {
  model: string;
  provider: "openai";
  connection: {
    mode: "agenta";
    slug: string;
    namespace: "custom";
  };
}

export interface CrbnGatewaySyncResult {
  synced: boolean;
  effectiveModel: string | null;
  defaultCompanyModel: string | null;
  explicitModelByAgentId: Record<string, string>;
  isLocalOnly: boolean;
  reasoningEffort: string | null;
  gatewaySlug: string | null;
  workspaceBridgeSlug: string | null;
  gatewayMode: "standalone-container" | "local-bridge" | "offline";
  llm: CrbnGatewayLlmConfig | null;
  updatedWorkflows: number;
}

interface SyncCacheEntry {
  expiresAt: number;
  signature: string;
  result: CrbnGatewaySyncResult;
}

const projectSyncCache = new Map<string, SyncCacheEntry>();
const inFlightSyncs = new Map<string, Promise<CrbnGatewaySyncResult>>();

export function invalidateCrbnGatewaySyncCache(projectPath?: string): void {
  if (projectPath) {
    projectSyncCache.delete(path.resolve(projectPath));
  } else {
    projectSyncCache.clear();
  }
}

export function canonicalizeCrbnGatewayModelId(rawModelId: string): string {
  const trimmed = typeof rawModelId === "string" ? rawModelId.trim() : "";
  if (!trimmed) return "";
  if (trimmed.startsWith("gemini/")) {
    return `google/${trimmed.slice("gemini/".length)}`;
  }
  return trimmed;
}

export function composeCrbnGatewayLlmConfig(
  effectiveModel: string,
  gatewaySlug: string
): CrbnGatewayLlmConfig {
  return {
    model: canonicalizeCrbnGatewayModelId(effectiveModel),
    provider: "openai",
    connection: {
      mode: "agenta",
      slug: gatewaySlug.trim(),
      namespace: "custom",
    },
  };
}

/**
 * Dynamically builds the `models` allowlist for Agenta's `custom_provider` secret from
 * CRBN's live `ModelRegistry` (`availableModels`) and `effectiveModel` — zero hardcoded IDs.
 *
 * Also adds bare `<id>` whenever a model starts with `openai/`, because Agenta's runner
 * (`pi-model-config.ts`) strips a leading `openai/` prefix when `modelConnection.provider === "openai"`.
 */
export function buildAgentaGatewayAllowlistModels(
  effectiveModel: string | null,
  availableModels: string[],
  extraAgentModels: string[] = []
): Array<{ slug: string }> {
  const ordered = new Set<string>();

  const addModelSlug = (rawId: string) => {
    const clean = canonicalizeCrbnGatewayModelId(rawId);
    if (!clean) return;
    ordered.add(clean);
    if (clean.startsWith("openai/")) {
      const bare = clean.slice("openai/".length).trim();
      if (bare) ordered.add(bare);
    }
  };

  for (const extra of extraAgentModels) {
    if (typeof extra === "string" && extra.trim()) {
      addModelSlug(extra);
    }
  }

  if (effectiveModel) {
    addModelSlug(effectiveModel);
    const activeProvider = effectiveModel.includes("/")
      ? effectiveModel.slice(0, effectiveModel.indexOf("/"))
      : "";
    if (activeProvider) {
      for (const m of availableModels) {
        if (m.startsWith(`${activeProvider}/`)) {
          addModelSlug(m);
          if (ordered.size >= MAX_ALLOWLIST_MODELS) break;
        }
      }
    }
  }

  for (const m of availableModels) {
    if (ordered.size >= MAX_ALLOWLIST_MODELS) break;
    addModelSlug(m);
  }


  return Array.from(ordered).map((slug) => ({ slug }));
}

async function readProjectMetaModel(projectPath: string): Promise<string | null> {
  const metaPath = path.join(projectPath, ".80degrees_meta.json");
  if (!fsSync.existsSync(metaPath)) return null;
  try {
    const raw = JSON.parse(await fs.readFile(metaPath, "utf-8")) as { model?: unknown };
    return typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : null;
  } catch {
    return null;
  }
}

interface CompanyDiskContext {
  projId: string;
  apiKey: string;
  apiUrl: string;
  agents: CompanyAgentSummary[];
  rawCompany: Record<string, unknown>;
}

async function readCompanyDiskContext(projectPath: string): Promise<CompanyDiskContext | null> {
  const companyPath = path.join(projectPath, ".80degrees_company.json");
  if (!fsSync.existsSync(companyPath)) return null;
  try {
    const rawCompany = JSON.parse(await fs.readFile(companyPath, "utf-8")) as Record<
      string,
      unknown
    >;
    const projId =
      typeof rawCompany.agentaProjectId === "string" ? rawCompany.agentaProjectId.trim() : "";
    const apiKey =
      (typeof rawCompany.agentaApiKey === "string" && rawCompany.agentaApiKey.trim()) ||
      process.env.AGENTA_AUTH_KEY?.trim() ||
      "";
    if (!projId || !UUID_RE.test(projId) || isSyntheticTestId(projId) || !apiKey) {
      return null;
    }
    const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
    const agents = Array.isArray(rawCompany.agents)
      ? (rawCompany.agents as CompanyAgentSummary[])
      : [];
    return { projId, apiKey, apiUrl, agents, rawCompany };
  } catch {
    return null;
  }
}

function extractCompanyModelPreferences(
  rawCompany: Record<string, unknown> | null | undefined,
  agents: CompanyAgentSummary[] = []
): {
  savedDefaultModel: string | null;
  explicitModelByAgentId: Record<string, string>;
  explicitModelByWorkflowId: Map<string, string>;
  explicitReasoningEffortByAgentId: Record<string, string>;
} {
  const savedDefaultModel =
    typeof rawCompany?.defaultModel === "string" && rawCompany.defaultModel.trim()
      ? canonicalizeCrbnGatewayModelId(rawCompany.defaultModel)
      : null;
  const explicitModelByAgentId: Record<string, string> = {};
  const explicitModelByWorkflowId = new Map<string, string>();
  const explicitReasoningEffortByAgentId: Record<string, string> = {};
  const rawSpecs =
    rawCompany?.agentSpecs && typeof rawCompany.agentSpecs === "object" && !Array.isArray(rawCompany.agentSpecs)
      ? (rawCompany.agentSpecs as Record<string, unknown>)
      : {};

  for (const [agId, rawSpec] of Object.entries(rawSpecs)) {
    if (!rawSpec || typeof rawSpec !== "object" || Array.isArray(rawSpec)) continue;
    const specObj = rawSpec as Record<string, unknown>;
    const matchedAgent = agents.find(
      (a) =>
        a.id === agId ||
        a.workflowId === agId ||
        Boolean(a.slug && a.slug.startsWith(`${agId}-`))
    );
    const rawEffort =
      typeof specObj.reasoningEffort === "string" ? specObj.reasoningEffort.trim().toLowerCase() : "";
    if (rawEffort) {
      explicitReasoningEffortByAgentId[agId.toLowerCase()] = rawEffort;
      if (matchedAgent?.id) {
        explicitReasoningEffortByAgentId[matchedAgent.id.toLowerCase()] = rawEffort;
      }
      if (matchedAgent?.slug) {
        explicitReasoningEffortByAgentId[matchedAgent.slug.toLowerCase()] = rawEffort;
      }
    }
    const specLlm =
      specObj.llm && typeof specObj.llm === "object" && !Array.isArray(specObj.llm)
        ? (specObj.llm as Record<string, unknown>)
        : null;
    const rawCandidate =
      (typeof specObj.modelId === "string" && specObj.modelId.trim()) ||
      (typeof specLlm?.model === "string" && specLlm.model.trim()) ||
      "";
    const modelId = canonicalizeCrbnGatewayModelId(rawCandidate);
    if (!modelId) continue;
    explicitModelByAgentId[agId] = modelId;
    if (matchedAgent?.id) {
      explicitModelByAgentId[matchedAgent.id] = modelId;
    }
    if (matchedAgent?.workflowId) {
      explicitModelByWorkflowId.set(matchedAgent.workflowId, modelId);
    }
  }

  return {
    savedDefaultModel,
    explicitModelByAgentId,
    explicitModelByWorkflowId,
    explicitReasoningEffortByAgentId,
  };
}

async function persistCompanyDefaultModelOnce(
  projectPath: string,
  defaultModel: string
): Promise<void> {
  const companyPath = path.join(projectPath, ".80degrees_company.json");
  if (!fsSync.existsSync(companyPath)) return;
  try {
    const current = JSON.parse(await fs.readFile(companyPath, "utf-8")) as Record<string, unknown>;
    if (current.defaultModel === defaultModel) return;
    current.defaultModel = defaultModel;
    const tmpPath = `${companyPath}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(current, null, 2), "utf-8");
    await fs.rename(tmpPath, companyPath);
  } catch {}
}

async function resolveTargetGatewayEndpoint(params: {
  tenantId: string;
  projectName?: string;
  agentaApiKey?: string;
  modelsService: ModelsService;
  replaceProviders?: string[];
  defaultReasoningEffort?: string | null;
  agentReasoningEfforts?: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<{
  mode: "standalone-container" | "local-bridge";
  upstreamUrl: string;
  adminUrl?: string;
  bearerToken: string;
  availableModels: string[];
}> {
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const snapshot = await params.modelsService.exportSyncableCredentialsSnapshot();

  const adminUrl = (process.env.CRBN_GATEWAY_ADMIN_URL || "http://127.0.0.1:8090").replace(
    /\/$/,
    ""
  );
  const internalGatewayBase = (
    process.env.CRBN_GATEWAY_INTERNAL_URL || "http://crbn-gateway:8090"
  ).replace(/\/$/, "");
  const adminKey = process.env.CRBN_GATEWAY_ADMIN_KEY?.trim() || "";

  // 1. Prefer standalone 24/7 Docker/Cloud `crbn-gateway` service when reachable
  try {
    const syncHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Crbn-Admin-Client": "crbn-backend",
    };
    if (adminKey) {
      syncHeaders.Authorization = `Bearer ${adminKey}`;
    }
    if (params.agentaApiKey) {
      syncHeaders["X-Agenta-Api-Key"] = params.agentaApiKey;
    }
    const syncRes = await fetchFn(
      `${adminUrl}/admin/tenants/${encodeURIComponent(params.tenantId)}/sync`,
      {
        method: "POST",
        headers: syncHeaders,
        body: JSON.stringify({
          credentials: snapshot.credentials,
          customProviders: snapshot.customProviders,
          ...(params.defaultReasoningEffort !== undefined
            ? { defaultReasoningEffort: params.defaultReasoningEffort }
            : {}),
          ...(params.agentReasoningEfforts !== undefined
            ? { agentReasoningEfforts: params.agentReasoningEfforts }
            : {}),
          ...(params.replaceProviders ? { replaceProviders: params.replaceProviders } : {}),
        }),
        signal: AbortSignal.timeout(2500),
      }
    );

    if (syncRes.ok) {
      const syncData = (await syncRes.json()) as {
        bearerToken?: string;
        availableModels?: string[];
        refreshedOAuth?: Array<{ provider: string; credential: Record<string, unknown> }>;
      };
      if (typeof syncData.bearerToken === "string" && syncData.bearerToken) {
        // Safely merge any fresher overnight OAuth refresh tokens back without touching other credentials
        if (Array.isArray(syncData.refreshedOAuth) && syncData.refreshedOAuth.length > 0) {
          try {
            const authStorage = await params.modelsService.getAuthStorage();
            for (const item of syncData.refreshedOAuth) {
              if (item?.provider && item?.credential?.type === "oauth" && item.credential.refresh) {
                await authStorage.credentials
                  .set(
                    item.provider,
                    item.credential as Parameters<typeof authStorage.credentials.set>[1]
                  )
                  .catch(() => {});
              }
            }
          } catch {}
        }

        const isHostGateway =
          !process.env.CRBN_GATEWAY_INTERNAL_URL &&
          syncRes.headers.get("x-crbn-gateway-runtime") === "host";
        const parsedPort = (() => {
          try {
            return new URL(adminUrl).port || "8090";
          } catch {
            return "8090";
          }
        })();
        const effectiveInternalBase = isHostGateway
          ? `http://host.docker.internal:${parsedPort}`
          : internalGatewayBase;
        const strippedBase = effectiveInternalBase.replace(/\/v1\/?$/, "").replace(/\/$/, "");
        const upstreamUrl = params.projectName
          ? `${strippedBase}/p/${encodeURIComponent(params.projectName)}/v1`
          : `${strippedBase}/v1`;
        return {
          mode: "standalone-container",
          upstreamUrl,
          adminUrl,
          bearerToken: syncData.bearerToken,
          availableModels: Array.isArray(syncData.availableModels)
            ? syncData.availableModels
            : snapshot.availableModels,
        };
      }
    }
  } catch {
    // Standalone container not running; fall back cleanly to local CRBN backend bridge
  }

  // 2. Local desktop fallback (project-scoped path so `/api/llm-proxy/p/:project/v1` meters real Agenta LLM spend)
  const localPort = Number(process.env.BACKEND_PORT || process.env.PORT || 8000);
  const defaultBridgePath = params.projectName
    ? `/api/llm-proxy/p/${encodeURIComponent(params.projectName)}/v1`
    : "/api/llm-proxy/v1";
  const localBridgeUrl = (
    process.env.CRBN_LOCAL_BRIDGE_URL ||
    `http://host.docker.internal:${localPort}${defaultBridgePath}`
  ).replace(/\/$/, "");

  return {
    mode: "local-bridge",
    upstreamUrl: localBridgeUrl,
    bearerToken: getLocalProxyBearerToken(),
    availableModels: snapshot.availableModels,
  };
}

async function upsertAgentaGatewaySecret(params: {
  apiUrl: string;
  projId: string;
  apiKey: string;
  upstreamUrl: string;
  bearerToken: string;
  allowlistModels: Array<{ slug: string }>;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const headers = {
    Authorization: `ApiKey ${params.apiKey}`,
    "Content-Type": "application/json",
  };

  let existingId: string | null = null;
  let existingSlug: string | null = null;

  try {
    const listRes = await fetchFn(
      `${params.apiUrl}/vault/v1/secrets/?project_id=${encodeURIComponent(params.projId)}`,
      { headers, signal: AbortSignal.timeout(4000) }
    );
    if (listRes.ok) {
      const secrets = (await listRes.json().catch(() => [])) as Array<Record<string, unknown>>;
      for (const sec of Array.isArray(secrets) ? secrets : []) {
        const headerObj =
          sec?.header && typeof sec.header === "object"
            ? (sec.header as Record<string, unknown>)
            : null;
        const secSlug = typeof sec?.slug === "string" ? sec.slug : "";
        if (
          sec?.kind === "custom_provider" &&
          (headerObj?.name === CRBN_GATEWAY_SECRET_NAME ||
            secSlug.startsWith("crbn-model-gateway"))
        ) {
          if (typeof sec.id === "string" && sec.id) {
            existingId = sec.id;
            existingSlug = secSlug || null;
            break;
          }
        }
      }
    }
  } catch {
    return null;
  }

  const secretPayload = {
    header: {
      name: CRBN_GATEWAY_SECRET_NAME,
      description: "Unified CRBN Model Gateway (synced automatically from Studio)",
    },
    secret: {
      kind: "custom_provider",
      data: {
        kind: "custom",
        protocol: "openai",
        provider: {
          url: params.upstreamUrl,
          key: params.bearerToken,
        },
        models: params.allowlistModels,
      },
    },
  };

  try {
    if (existingId) {
      const updateRes = await fetchFn(
        `${params.apiUrl}/vault/v1/secrets/${encodeURIComponent(
          existingId
        )}?project_id=${encodeURIComponent(params.projId)}`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify(secretPayload),
          signal: AbortSignal.timeout(5000),
        }
      );
      if (updateRes.ok) {
        const updated = (await updateRes.json().catch(() => ({}))) as { slug?: string };
        return (typeof updated.slug === "string" && updated.slug) || existingSlug;
      }
    }

    const createRes = await fetchFn(
      `${params.apiUrl}/vault/v1/secrets/?project_id=${encodeURIComponent(params.projId)}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(secretPayload),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (createRes.ok) {
      const created = (await createRes.json().catch(() => ({}))) as { slug?: string };
      return typeof created.slug === "string" && created.slug ? created.slug : null;
    }
  } catch (err) {
    logCompany("GatewaySync", "Failed to upsert CRBN Model Gateway secret in Agenta Vault:", err);
  }
  return existingSlug;
}

export function mergeWorkspaceBridgeSandboxCredentials(
  existingRaw: unknown,
  workspaceBridgeSlug: string | null | undefined
): Array<Record<string, unknown>> | undefined {
  const cleanSlug = typeof workspaceBridgeSlug === "string" ? workspaceBridgeSlug.trim() : "";
  const preserved: Array<Record<string, unknown>> = [];
  if (Array.isArray(existingRaw)) {
    for (const entry of existingRaw) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      const binding =
        rec.binding && typeof rec.binding === "object" && !Array.isArray(rec.binding)
          ? (rec.binding as Record<string, unknown>)
          : null;
      if (binding?.name === CRBN_WORKSPACE_BRIDGE_ENV_BINDING) continue;
      preserved.push(rec);
    }
  }
  if (!cleanSlug) {
    return preserved.length > 0 ? preserved : undefined;
  }
  return [
    ...preserved,
    {
      secret: { slug: cleanSlug },
      binding: { type: "env", name: CRBN_WORKSPACE_BRIDGE_ENV_BINDING },
    },
  ];
}

async function upsertAgentaWorkspaceBridgeSecret(params: {
  apiUrl: string;
  projId: string;
  apiKey: string;
  upstreamUrl: string;
  bearerToken: string;
  projectName: string;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const headers = {
    Authorization: `ApiKey ${params.apiKey}`,
    "Content-Type": "application/json",
  };

  let existingId: string | null = null;
  let existingSlug: string | null = null;

  try {
    const listRes = await fetchFn(
      `${params.apiUrl}/vault/v1/secrets/?project_id=${encodeURIComponent(params.projId)}`,
      { headers, signal: AbortSignal.timeout(4000) }
    );
    if (listRes.ok) {
      const secrets = (await listRes.json().catch(() => [])) as Array<Record<string, unknown>>;
      for (const sec of Array.isArray(secrets) ? secrets : []) {
        const headerObj =
          sec?.header && typeof sec.header === "object"
            ? (sec.header as Record<string, unknown>)
            : null;
        const secSlug = typeof sec?.slug === "string" ? sec.slug : "";
        if (
          sec?.kind === "custom_secret" &&
          (headerObj?.name === CRBN_WORKSPACE_BRIDGE_SECRET_NAME ||
            secSlug.startsWith("crbn-workspace-bridge"))
        ) {
          if (typeof sec.id === "string" && sec.id) {
            existingId = sec.id;
            existingSlug = secSlug || null;
            break;
          }
        }
      }
    }
  } catch {
    return null;
  }

  const bridgeUrl = `${params.upstreamUrl.replace(/\/+$/, "")}/workspace-tool`;
  const bridgePayload = {
    header: {
      name: CRBN_WORKSPACE_BRIDGE_SECRET_NAME,
      description: "Direct CRBN Local Workspace Tool Bridge",
    },
    secret: {
      kind: "custom_secret",
      data: {
        secret: {
          format: "text",
          content: JSON.stringify({
            url: bridgeUrl,
            token: params.bearerToken,
            project: params.projectName,
            domainToolSpecs: COMPANY_DOMAIN_TOOL_SPECS,
          }),
        },
      },
    },
  };

  try {
    if (existingId) {
      const updateRes = await fetchFn(
        `${params.apiUrl}/vault/v1/secrets/${encodeURIComponent(
          existingId
        )}?project_id=${encodeURIComponent(params.projId)}`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify(bridgePayload),
          signal: AbortSignal.timeout(5000),
        }
      );
      if (updateRes.ok) {
        const updated = (await updateRes.json().catch(() => ({}))) as { slug?: string };
        return (typeof updated.slug === "string" && updated.slug) || existingSlug;
      }
    }

    const createRes = await fetchFn(
      `${params.apiUrl}/vault/v1/secrets/?project_id=${encodeURIComponent(params.projId)}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(bridgePayload),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (createRes.ok) {
      const created = (await createRes.json().catch(() => ({}))) as { slug?: string };
      return typeof created.slug === "string" && created.slug ? created.slug : null;
    }
  } catch (err) {
    logCompany("GatewaySync", "Failed to upsert CRBN Workspace Bridge secret in Agenta Vault:", err);
  }
  return existingSlug;
}

async function commitLlmToAgentWorkflows(params: {
  apiUrl: string;
  projId: string;
  apiKey: string;
  agents: CompanyAgentSummary[];
  llm: CrbnGatewayLlmConfig | null;
  gatewaySlug?: string | null;
  defaultCompanyModel?: string | null;
  explicitModelByWorkflowId?: Map<string, string>;
  workspaceBridgeSlug?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<number> {
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const headers = {
    Authorization: `ApiKey ${params.apiKey}`,
    "Content-Type": "application/json",
  };

  const validWorkflowIds = Array.from(
    new Set(
      params.agents
        .map((a) => a.workflowId)
        .filter(
          (id): id is string =>
            typeof id === "string" &&
            UUID_RE.test(id) &&
            id !== LOCAL_ENGINEERING_UUID &&
            !isSyntheticTestId(id)
        )
    )
  );
  if (validWorkflowIds.length === 0) return 0;

  let updatedCount = 0;
  try {
    const queryRes = await fetchFn(
      `${params.apiUrl}/workflows/revisions/query?project_id=${encodeURIComponent(params.projId)}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          workflow_refs: validWorkflowIds.map((id) => ({ id })),
          grouping: { by: "artifact", get: "latest" },
        }),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!queryRes.ok) return 0;

    const qData = (await queryRes.json().catch(() => ({}))) as {
      workflow_revisions?: Array<{
        workflow_id?: string;
        artifact_id?: string;
        workflow_variant_id?: string;
        variant_id?: string;
        data?: {
          uri?: string;
          parameters?: {
            agent?: Record<string, unknown>;
            [key: string]: unknown;
          };
          [key: string]: unknown;
        };
      }>;
    };

    const revisions = Array.isArray(qData.workflow_revisions) ? qData.workflow_revisions : [];
    await Promise.all(
      revisions.map(async (rev) => {
        const wfId = rev.workflow_id || rev.artifact_id;
        const varId = rev.workflow_variant_id || rev.variant_id;
        const existingAgent = rev.data?.parameters?.agent;
        if (!wfId || !varId || !existingAgent) return;

        const existingLlm =
          existingAgent.llm && typeof existingAgent.llm === "object"
            ? (existingAgent.llm as Record<string, unknown>)
            : null;
        const existingConn =
          existingLlm?.connection && typeof existingLlm.connection === "object"
            ? (existingLlm.connection as Record<string, unknown>)
            : null;
        const existingHarness =
          existingAgent.harness && typeof existingAgent.harness === "object"
            ? (existingAgent.harness as Record<string, unknown>)
            : null;
        const existingRunner =
          existingAgent.runner && typeof existingAgent.runner === "object"
            ? (existingAgent.runner as Record<string, unknown>)
            : null;
        const existingRunnerPerms =
          existingRunner?.permissions && typeof existingRunner.permissions === "object"
            ? (existingRunner.permissions as Record<string, unknown>)
            : null;
        const hasExplicitRunnerDefault =
          typeof existingRunnerPerms?.default === "string" &&
          existingRunnerPerms.default.trim().length > 0;
        const existingSandbox =
          existingAgent.sandbox && typeof existingAgent.sandbox === "object"
            ? (existingAgent.sandbox as Record<string, unknown>)
            : null;
        const existingBridgeCred = Array.isArray(existingSandbox?.credentials)
          ? (existingSandbox.credentials as Array<Record<string, unknown>>).find((c) => {
              const b = c?.binding as Record<string, unknown> | undefined;
              return b?.name === CRBN_WORKSPACE_BRIDGE_ENV_BINDING;
            })
          : undefined;
        const existingBridgeSlug =
          existingBridgeCred?.secret && typeof existingBridgeCred.secret === "object"
            ? ((existingBridgeCred.secret as Record<string, unknown>).slug as string | undefined)
            : undefined;

        const targetModelForAgent =
          params.explicitModelByWorkflowId?.get(wfId) ||
          params.defaultCompanyModel ||
          params.llm?.model ||
          null;
        const effectiveSlug = params.gatewaySlug || params.llm?.connection.slug || null;
        const targetLlmForAgent =
          targetModelForAgent && effectiveSlug
            ? composeCrbnGatewayLlmConfig(targetModelForAgent, effectiveSlug)
            : params.llm;

        const llmMatches = targetLlmForAgent
          ? existingLlm?.model === targetLlmForAgent.model &&
            existingLlm?.provider === targetLlmForAgent.provider &&
            existingConn?.mode === targetLlmForAgent.connection.mode &&
            existingConn?.slug === targetLlmForAgent.connection.slug &&
            existingConn?.namespace === targetLlmForAgent.connection.namespace
          : true;
        const bridgeMatches = params.workspaceBridgeSlug
          ? existingBridgeSlug === params.workspaceBridgeSlug
          : true;
        const alreadySynced =
          llmMatches &&
          bridgeMatches &&
          existingHarness?.kind === "pi_core" &&
          hasExplicitRunnerDefault;

        if (alreadySynced) return;
        const commitRes = await fetchFn(
          `${params.apiUrl}/workflows/revisions/commit?project_id=${encodeURIComponent(
            params.projId
          )}`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              workflow_revision: {
                workflow_id: wfId,
                workflow_variant_id: varId,
                slug: `crbn-sync-${Date.now().toString(36)}-${Math.random()
                  .toString(36)
                  .slice(2, 6)}`,
                name: "default",
                data: {
                  ...rev.data,
                  parameters: {
                    ...rev.data?.parameters,
                    agent: {
                      ...existingAgent,
                      ...(targetLlmForAgent ? { llm: targetLlmForAgent } : {}),
                      harness: {
                        ...(existingHarness || {}),
                        kind: "pi_core",
                      },
                      ...(hasExplicitRunnerDefault
                        ? {}
                        : {
                            runner: {
                              kind: "sidecar",
                              ...(existingRunner || {}),
                              permissions: {
                                ...(existingRunnerPerms || {}),
                                default: "allow",
                              },
                            },
                          }),
                      ...(params.workspaceBridgeSlug
                        ? {
                            sandbox: {
                              ...(existingSandbox || {}),
                              kind: existingSandbox?.kind === "daytona" ? "daytona" : "local",
                              credentials: mergeWorkspaceBridgeSandboxCredentials(
                                existingSandbox?.credentials,
                                params.workspaceBridgeSlug
                              ),
                            },
                          }
                        : {}),
                    },
                  },
                },
                message: `Sync active CRBN model & workspace bridge (${targetLlmForAgent?.model || "bridge"})`,
              },
            }),
            signal: AbortSignal.timeout(5000),
          }
        ).catch(() => null);

        if (commitRes?.ok) {
          updatedCount++;
        }
      })
    );
  } catch (err) {
    logCompany("GatewaySync", "Failed committing synced model revisions:", err);
  }

  return updatedCount;
}

export async function ensureProjectCrbnGatewaySynced(params: {
  projectPath: string;
  projectName?: string;
  modelsService: ModelsService;
  preferredModel?: string | null;
  preferredReasoningEffort?: string | null;
  force?: boolean;
  extraModels?: string[];
  replaceProviders?: string[];
  fetchImpl?: typeof fetch;
}): Promise<CrbnGatewaySyncResult> {
  const resolvedPath = path.resolve(params.projectPath);
  const metaModel = params.preferredModel ?? (await readProjectMetaModel(resolvedPath));
  const effectiveModel = await params.modelsService.resolveEffectiveModel(metaModel);
  const reasoningEffort = await params.modelsService.resolveEffectiveReasoningEffort(
    effectiveModel,
    params.preferredReasoningEffort
  );
  const isLocalOnly = await params.modelsService.isLocalOnlyModel(effectiveModel);

  let rawCompanyForTest: Record<string, unknown> | null = null;
  const companyJsonPath = path.join(resolvedPath, ".80degrees_company.json");
  if (fsSync.existsSync(companyJsonPath)) {
    try {
      rawCompanyForTest = JSON.parse(await fs.readFile(companyJsonPath, "utf-8")) as Record<
        string,
        unknown
      >;
    } catch {}
  }

  if (isCompanyTestIsolationEnabled()) {
    if (!params.fetchImpl) {
      const mockSlug = "crbn-model-gateway";
      const testAgents = Array.isArray(rawCompanyForTest?.agents)
        ? (rawCompanyForTest.agents as CompanyAgentSummary[])
        : [];
      const prefs = extractCompanyModelPreferences(rawCompanyForTest, testAgents);
      const defaultCompanyModel = prefs.savedDefaultModel || effectiveModel;
      if (!prefs.savedDefaultModel && defaultCompanyModel && rawCompanyForTest) {
        await persistCompanyDefaultModelOnce(resolvedPath, defaultCompanyModel);
      }
      return {
        synced: Boolean(defaultCompanyModel || effectiveModel),
        effectiveModel,
        defaultCompanyModel,
        explicitModelByAgentId: prefs.explicitModelByAgentId,
        reasoningEffort,
        isLocalOnly,
        gatewaySlug: defaultCompanyModel || effectiveModel ? mockSlug : null,
        workspaceBridgeSlug: "crbn-workspace-bridge",
        gatewayMode: "offline",
        llm:
          (defaultCompanyModel || effectiveModel)
            ? composeCrbnGatewayLlmConfig((defaultCompanyModel || effectiveModel)!, mockSlug)
            : null,
        updatedWorkflows: 0,
      };
    }
  }

  const diskCtx = await readCompanyDiskContext(resolvedPath);
  if (!diskCtx) {
    const prefs = extractCompanyModelPreferences(rawCompanyForTest);
    return {
      synced: false,
      effectiveModel,
      defaultCompanyModel: prefs.savedDefaultModel || effectiveModel,
      explicitModelByAgentId: prefs.explicitModelByAgentId,
      reasoningEffort,
      isLocalOnly,
      gatewaySlug: null,
      workspaceBridgeSlug: null,
      gatewayMode: "offline",
      llm: null,
      updatedWorkflows: 0,
    };
  }

  const prefs = extractCompanyModelPreferences(diskCtx.rawCompany, diskCtx.agents);
  const savedDefaultProv =
    prefs.savedDefaultModel && prefs.savedDefaultModel.includes("/")
      ? prefs.savedDefaultModel.slice(0, prefs.savedDefaultModel.indexOf("/"))
      : "";
  const savedDefaultRemoved =
    Boolean(savedDefaultProv) && Boolean(params.replaceProviders?.includes(savedDefaultProv));
  const defaultCompanyModel =
    (!savedDefaultRemoved && prefs.savedDefaultModel) || effectiveModel || null;
  if (
    defaultCompanyModel &&
    (!prefs.savedDefaultModel || savedDefaultRemoved)
  ) {
    await persistCompanyDefaultModelOnce(resolvedPath, defaultCompanyModel);
  }

  const agentOverridesSig = Object.entries(prefs.explicitModelByAgentId)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join(",");
  const extraModelsSig = (params.extraModels || [])
    .map((m) => canonicalizeCrbnGatewayModelId(m))
    .filter(Boolean)
    .sort()
    .join(",");
  const agentEffortsSig = Object.entries(prefs.explicitReasoningEffortByAgentId)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join(",");
  const cacheSignature = `${diskCtx.projId}::${effectiveModel || "none"}::${
    defaultCompanyModel || "none"
  }::${agentOverridesSig}::${agentEffortsSig}::${extraModelsSig}::${reasoningEffort || "default"}::${
    process.env.CRBN_GATEWAY_ADMIN_URL || ""
  }::${process.env.CRBN_LOCAL_BRIDGE_URL || ""}::${COMPANY_DOMAIN_TOOL_SPECS_DIGEST}::${diskCtx.agents
    .map((a) => a.workflowId || a.id)
    .join(",")}`;
  const cached = projectSyncCache.get(resolvedPath);
  if (
    !params.force &&
    !params.replaceProviders &&
    cached &&
    cached.expiresAt > Date.now() &&
    cached.signature === cacheSignature
  ) {
    return cached.result;
  }

  const existingFlight = inFlightSyncs.get(resolvedPath);
  if (existingFlight && !params.force) {
    return existingFlight;
  }

  const syncPromise = (async (): Promise<CrbnGatewaySyncResult> => {
    const endpoint = await resolveTargetGatewayEndpoint({
      tenantId: diskCtx.projId,
      projectName: params.projectName || path.basename(resolvedPath),
      agentaApiKey: diskCtx.apiKey,
      modelsService: params.modelsService,
      defaultReasoningEffort: reasoningEffort,
      agentReasoningEfforts: prefs.explicitReasoningEffortByAgentId,
      replaceProviders: params.replaceProviders,
      fetchImpl: params.fetchImpl,
    });

    const resolvedProjectName = params.projectName || path.basename(resolvedPath);
    if (
      endpoint.mode === "standalone-container" &&
      endpoint.adminUrl &&
      !params.fetchImpl
    ) {
      await workspaceTunnelManager
        .ensureConnected({
          gatewayBaseUrl: endpoint.adminUrl,
          bearerToken: endpoint.bearerToken,
          projectPath: resolvedPath,
          projectName: resolvedProjectName,
          agentaProjectId: diskCtx.projId,
          agentaAuthHeader: `ApiKey ${diskCtx.apiKey}`,
        })
        .catch((err) => {
          logCompany("GatewaySync", "Workspace tunnel connect warning:", err);
        });
    }

    // Register strictly the models actively used by this project (Engineering, Step-1 default,
    // per-agent overrides, and any in-flight `/company/invoke` model). This supports catalogs of
    // 6,000–60,000+ models across 80+ providers with zero truncation AND avoids O(N^2) envelope
    // scanning inside Agenta's Python `_custom_upstream_names(allowlist)` on every LLM turn.
    const activeProjectModels = [
      ...(defaultCompanyModel ? [defaultCompanyModel] : []),
      ...Object.values(prefs.explicitModelByAgentId),
      ...(params.extraModels || []),
    ];
    const allowlistModels = buildAgentaGatewayAllowlistModels(
      effectiveModel,
      [],
      activeProjectModels
    );

    const [gatewaySlug, workspaceBridgeSlug] = await Promise.all([
      upsertAgentaGatewaySecret({
        apiUrl: diskCtx.apiUrl,
        projId: diskCtx.projId,
        apiKey: diskCtx.apiKey,
        upstreamUrl: endpoint.upstreamUrl,
        bearerToken: endpoint.bearerToken,
        allowlistModels,
        fetchImpl: params.fetchImpl,
      }),
      upsertAgentaWorkspaceBridgeSecret({
        apiUrl: diskCtx.apiUrl,
        projId: diskCtx.projId,
        apiKey: diskCtx.apiKey,
        upstreamUrl: endpoint.upstreamUrl,
        bearerToken: endpoint.bearerToken,
        projectName: resolvedProjectName,
        fetchImpl: params.fetchImpl,
      }),
    ]);

    const baseDefaultModel = defaultCompanyModel || effectiveModel;
    const llm =
      baseDefaultModel && gatewaySlug
        ? composeCrbnGatewayLlmConfig(baseDefaultModel, gatewaySlug)
        : null;

    let updatedWorkflows = 0;
    if (llm || workspaceBridgeSlug || prefs.explicitModelByWorkflowId.size > 0) {
      updatedWorkflows = await commitLlmToAgentWorkflows({
        apiUrl: diskCtx.apiUrl,
        projId: diskCtx.projId,
        apiKey: diskCtx.apiKey,
        agents: diskCtx.agents,
        llm,
        gatewaySlug,
        defaultCompanyModel: baseDefaultModel,
        explicitModelByWorkflowId: prefs.explicitModelByWorkflowId,
        workspaceBridgeSlug,
        fetchImpl: params.fetchImpl,
      });
    }

    const result: CrbnGatewaySyncResult = {
      synced: Boolean(gatewaySlug || workspaceBridgeSlug),
      effectiveModel,
      defaultCompanyModel: baseDefaultModel,
      explicitModelByAgentId: prefs.explicitModelByAgentId,
      reasoningEffort,
      isLocalOnly,
      gatewaySlug,
      workspaceBridgeSlug,
      gatewayMode: endpoint.mode,
      llm,
      updatedWorkflows,
    };

    projectSyncCache.set(resolvedPath, {
      expiresAt: Date.now() + 20_000,
      signature: cacheSignature,
      result,
    });
    return result;
  })();

  inFlightSyncs.set(resolvedPath, syncPromise);
  try {
    return await syncPromise;
  } finally {
    if (inFlightSyncs.get(resolvedPath) === syncPromise) {
      inFlightSyncs.delete(resolvedPath);
    }
  }
}

export async function syncAllProvisionedCompanies(params: {
  projectManager: ProjectManager;
  modelsService: ModelsService;
  replaceProviders?: string[];
}): Promise<void> {
  invalidateCrbnGatewaySyncCache();
  try {
    const projects = await params.projectManager.listProjects();
    await Promise.allSettled(
      projects.map(async (proj) => {
        const companyPath = path.join(proj.path, ".80degrees_company.json");
        if (!fsSync.existsSync(companyPath)) return;
        await ensureProjectCrbnGatewaySynced({
          projectPath: proj.path,
          projectName: proj.name,
          modelsService: params.modelsService,
          force: true,
          replaceProviders: params.replaceProviders,
        });
      })
    );
  } catch (err) {
    logCompany("GatewaySync", "Background sync across companies failed:", err);
  }
}

export async function purgeCrbnGatewayTenant(
  tenantId: string,
  fetchOrOptions?:
    | typeof fetch
    | {
        fetchImpl?: typeof fetch;
        agentaApiKey?: string;
      }
): Promise<boolean> {
  if (!tenantId || !UUID_RE.test(tenantId) || isSyntheticTestId(tenantId)) {
    return false;
  }
  const customFetch =
    typeof fetchOrOptions === "function" ? fetchOrOptions : fetchOrOptions?.fetchImpl;
  const agentaApiKey =
    typeof fetchOrOptions === "object" && fetchOrOptions !== null
      ? fetchOrOptions.agentaApiKey?.trim()
      : undefined;
  if (isCompanyTestIsolationEnabled() && !customFetch) {
    return false;
  }
  const fetchFn = customFetch ?? globalThis.fetch;
  const adminUrl = (process.env.CRBN_GATEWAY_ADMIN_URL || "http://127.0.0.1:8090").replace(
    /\/$/,
    ""
  );
  const adminKey = process.env.CRBN_GATEWAY_ADMIN_KEY?.trim() || "";
  const headers: Record<string, string> = {
    "X-Crbn-Admin-Client": "crbn-backend",
  };
  if (adminKey) {
    headers.Authorization = `Bearer ${adminKey}`;
  }
  if (agentaApiKey) {
    headers["X-Agenta-Api-Key"] = agentaApiKey;
  }
  try {
    const res = await fetchFn(`${adminUrl}/admin/tenants/${encodeURIComponent(tenantId)}`, {
      method: "DELETE",
      headers,
      signal: AbortSignal.timeout(2500),
    });
    return res.ok;
  } catch {
    return false;
  }
}
