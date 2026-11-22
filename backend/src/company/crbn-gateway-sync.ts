import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ModelsService } from "../models-service";
import type { ProjectManager } from "../project-manager";
import type { CompanyAgentSummary } from "./company-service";
import { logCompany } from "./logger";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MOCK_TEST_PROJECT_ID = "00000000-0000-0000-0000-000000000001";
const CRBN_GATEWAY_SECRET_NAME = "CRBN Model Gateway";
const MAX_ALLOWLIST_MODELS = 400;

let localProxyBearerToken: string | null = null;

export function getLocalProxyBearerToken(): string {
  if (process.env.CRBN_LLM_PROXY_TOKEN?.trim()) {
    return process.env.CRBN_LLM_PROXY_TOKEN.trim();
  }
  if (!localProxyBearerToken) {
    localProxyBearerToken = `crbnlocal_${crypto.randomBytes(24).toString("hex")}`;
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
  isLocalOnly: boolean;
  reasoningEffort: string | null;
  gatewaySlug: string | null;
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

export function composeCrbnGatewayLlmConfig(
  effectiveModel: string,
  gatewaySlug: string
): CrbnGatewayLlmConfig {
  return {
    model: effectiveModel.trim(),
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
  availableModels: string[]
): Array<{ slug: string }> {
  const ordered = new Set<string>();

  const addModelSlug = (rawId: string) => {
    const clean = rawId.trim();
    if (!clean) return;
    ordered.add(clean);
    if (clean.startsWith("openai/")) {
      const bare = clean.slice("openai/".length).trim();
      if (bare) ordered.add(bare);
    }
  };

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

  // Agenta requires at least 1 model entry on a custom_provider secret to keep it valid before selection
  if (ordered.size === 0) {
    ordered.add("crbn/pending-model-selection");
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
    if (!projId || !UUID_RE.test(projId) || projId === MOCK_TEST_PROJECT_ID || !apiKey) {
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

async function resolveTargetGatewayEndpoint(params: {
  tenantId: string;
  modelsService: ModelsService;
  replaceProviders?: string[];
  defaultReasoningEffort?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<{
  mode: "standalone-container" | "local-bridge";
  upstreamUrl: string;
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
    const syncHeaders: Record<string, string> = { "Content-Type": "application/json" };
    if (adminKey) {
      syncHeaders.Authorization = `Bearer ${adminKey}`;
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

        const upstreamUrl = internalGatewayBase.endsWith("/v1")
          ? internalGatewayBase
          : `${internalGatewayBase}/v1`;
        return {
          mode: "standalone-container",
          upstreamUrl,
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

  // 2. Local desktop fallback (`http://host.docker.internal:<PORT>/api/llm-proxy/v1`)
  const localPort = Number(process.env.BACKEND_PORT || process.env.PORT || 8000);
  const localBridgeUrl = (
    process.env.CRBN_LOCAL_BRIDGE_URL ||
    `http://host.docker.internal:${localPort}/api/llm-proxy/v1`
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

async function commitLlmToAgentWorkflows(params: {
  apiUrl: string;
  projId: string;
  apiKey: string;
  agents: CompanyAgentSummary[];
  llm: CrbnGatewayLlmConfig;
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
            !id.startsWith("00000000-0000-")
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

        const alreadySynced =
          existingLlm?.model === params.llm.model &&
          existingLlm?.provider === params.llm.provider &&
          existingConn?.mode === params.llm.connection.mode &&
          existingConn?.slug === params.llm.connection.slug &&
          existingConn?.namespace === params.llm.connection.namespace &&
          existingHarness?.kind === "pi_core";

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
                      llm: params.llm,
                      harness: {
                        ...(existingHarness || {}),
                        kind: "pi_core",
                      },
                    },
                  },
                },
                message: `Sync active CRBN model (${params.llm.model})`,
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

  if (process.env.NODE_ENV === "test" || process.env.BUN_ENV === "test") {
    if (!params.fetchImpl) {
      const mockSlug = "crbn-model-gateway";
      return {
        synced: Boolean(effectiveModel),
        effectiveModel,
        reasoningEffort,
        isLocalOnly,
        gatewaySlug: effectiveModel ? mockSlug : null,
        gatewayMode: "offline",
        llm: effectiveModel ? composeCrbnGatewayLlmConfig(effectiveModel, mockSlug) : null,
        updatedWorkflows: 0,
      };
    }
  }

  const diskCtx = await readCompanyDiskContext(resolvedPath);
  if (!diskCtx) {
    return {
      synced: false,
      effectiveModel,
      reasoningEffort,
      isLocalOnly,
      gatewaySlug: null,
      gatewayMode: "offline",
      llm: null,
      updatedWorkflows: 0,
    };
  }

  const cacheSignature = `${diskCtx.projId}::${effectiveModel || "none"}::${
    reasoningEffort || "default"
  }::${diskCtx.agents.map((a) => a.workflowId || a.id).join(",")}`;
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
      modelsService: params.modelsService,
      defaultReasoningEffort: reasoningEffort,
      replaceProviders: params.replaceProviders,
      fetchImpl: params.fetchImpl,
    });

    const allowlistModels = buildAgentaGatewayAllowlistModels(
      effectiveModel,
      endpoint.availableModels
    );

    const gatewaySlug = await upsertAgentaGatewaySecret({
      apiUrl: diskCtx.apiUrl,
      projId: diskCtx.projId,
      apiKey: diskCtx.apiKey,
      upstreamUrl: endpoint.upstreamUrl,
      bearerToken: endpoint.bearerToken,
      allowlistModels,
      fetchImpl: params.fetchImpl,
    });

    const llm =
      effectiveModel && gatewaySlug
        ? composeCrbnGatewayLlmConfig(effectiveModel, gatewaySlug)
        : null;

    let updatedWorkflows = 0;
    if (llm) {
      updatedWorkflows = await commitLlmToAgentWorkflows({
        apiUrl: diskCtx.apiUrl,
        projId: diskCtx.projId,
        apiKey: diskCtx.apiKey,
        agents: diskCtx.agents,
        llm,
        fetchImpl: params.fetchImpl,
      });
    }

    const result: CrbnGatewaySyncResult = {
      synced: Boolean(gatewaySlug),
      effectiveModel,
      reasoningEffort,
      isLocalOnly,
      gatewaySlug,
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
