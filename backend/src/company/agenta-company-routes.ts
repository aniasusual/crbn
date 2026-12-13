import { signWorkspaceAgentIdentity } from "./workspace-identity-auth";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import type { ModelsService } from "../models-service";
import type { ProjectManager } from "../project-manager";
import { companyService, type CompanyAgentSummary } from "./company-service";
import {
  agentaProvisioner,
  resolveEffectiveAgentaAdminKey,
  type AgentaSessionHint,
} from "./agenta-provisioner";
import {
  canonicalizeCrbnGatewayModelId,
  composeCrbnGatewayLlmConfig,
  ensureProjectCrbnGatewaySynced,
  mergeWorkspaceBridgeSandboxCredentials,
} from "./crbn-gateway-sync";
import { primaryDashboardForAgentId } from "./dashboard-schema";
import {
  BASELINE_COMPANY_AGENTS,
  getDefaultSubagentIdsForParent,
  ROLE_ALIASES,
} from "./templates";
import { mergeDefaultAgentSkills } from "./company-skills";
import {
  buildProjectContextBundle,
  mergeCompanyContextIntoAgentsMd,
} from "./project-context";
import {
  agentaUpstreamCircuitBreaker,
  isUpstreamGatewayFailureStatus,
} from "./agenta-circuit-breaker";
import {
  isCompanyTestIsolationEnabled,
  isSyntheticTestId,
} from "./company-runtime-config";
import { resolveAgentAllowedDomainTools } from "./company-tools-domain";
import { estimateLlmCostUsd, isFreeLocalLlmModel } from "./governance-service";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CRBN_TO_AGENTA_PROVIDER: Record<string, { kind: string; title: string }> = {
  google: { kind: "gemini", title: "Gemini" },
  gemini: { kind: "gemini", title: "Gemini" },
  openai: { kind: "openai", title: "OpenAI" },
  anthropic: { kind: "anthropic", title: "Anthropic" },
  groq: { kind: "groq", title: "Groq" },
  mistral: { kind: "mistral", title: "Mistral" },
  openrouter: { kind: "openrouter", title: "OpenRouter" },
  together: { kind: "together_ai", title: "Together AI" },
  together_ai: { kind: "together_ai", title: "Together AI" },
  xai: { kind: "xai", title: "xAI" },
  deepinfra: { kind: "deepinfra", title: "DeepInfra" },
  cohere: { kind: "cohere", title: "Cohere" },
  perplexity: { kind: "perplexityai", title: "Perplexity" },
  perplexityai: { kind: "perplexityai", title: "Perplexity" },
  minimax: { kind: "minimax", title: "MiniMax" },
  anyscale: { kind: "anyscale", title: "Anyscale" },
};

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function toPlainObject(value: unknown): Record<string, unknown> {
  return asPlainObject(value) ?? {};
}

interface LiveAgentaProjectContext {
  projId: string;
  apiKey: string;
  apiUrl: string;
  webUrl: string;
  agents: CompanyAgentSummary[];
  agentSpecs?: Record<string, Record<string, unknown>>;
}

const vaultSyncCache = new Map<
  string,
  { expiresAt: number; slugByKind: Map<string, string> }
>();
const buildKitOverlayCache = new Map<
  string,
  { expiresAt: number; overlay: Record<string, unknown> | null }
>();
const projectWatchListeners = new Map<string, Set<(frame: string) => void>>();
const workflowVariantCache = new Map<
  string,
  {
    expiresAt: number;
    variantId: string | null;
    revisionId: string | null;
    agentsMd: string | null;
    committedAgent: Record<string, unknown> | null;
  }
>();

const CONTEXT_START_MARKER = "<!-- 80DEGREES_COMPANY_CONTEXT_START -->";
const CONTEXT_END_MARKER = "<!-- 80DEGREES_COMPANY_CONTEXT_END -->";

function extractCompanyContextBlock(agentsMd: string | null | undefined): string | null {
  if (typeof agentsMd !== "string") return null;
  const sIdx = agentsMd.indexOf(CONTEXT_START_MARKER);
  const eIdx = agentsMd.indexOf(CONTEXT_END_MARKER);
  if (sIdx < 0 || eIdx < sIdx) return null;
  return agentsMd.slice(sIdx, eIdx + CONTEXT_END_MARKER.length).trim();
}

async function resolveLatestWorkflowVariantAndRevision(
  liveCtx: LiveAgentaProjectContext,
  workflowId: string
): Promise<{
  variantId: string | null;
  revisionId: string | null;
  agentsMd: string | null;
  committedAgent: Record<string, unknown> | null;
}> {
  const cacheKey = `${liveCtx.projId}:${workflowId}`;
  const cached = workflowVariantCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() && cached.variantId) {
    return {
      variantId: cached.variantId,
      revisionId: cached.revisionId,
      agentsMd: cached.agentsMd,
      committedAgent: cached.committedAgent,
    };
  }
  let variantId: string | null = null;
  let revisionId: string | null = null;
  let agentsMd: string | null = null;
  let committedAgent: Record<string, unknown> | null = null;
  try {
    const revRes = await fetch(
      `${liveCtx.apiUrl}/workflows/revisions/query?project_id=${encodeURIComponent(
        liveCtx.projId
      )}`,
      {
        method: "POST",
        headers: {
          Authorization: `ApiKey ${liveCtx.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          workflow_refs: [{ id: workflowId }],
          grouping: { by: "artifact", get: "latest" },
        }),
        signal: AbortSignal.timeout(3000),
      }
    );
    if (revRes.ok) {
      const revData = (await revRes.json().catch(() => ({}))) as {
        workflow_revisions?: Array<{
          id?: string;
          workflow_variant_id?: string;
          variant_id?: string;
          data?: { parameters?: { agent?: Record<string, unknown> } };
        }>;
      };
      const latest = revData.workflow_revisions?.[0];
      if (typeof latest?.workflow_variant_id === "string" && latest.workflow_variant_id) {
        variantId = latest.workflow_variant_id;
      } else if (typeof latest?.variant_id === "string" && latest.variant_id) {
        variantId = latest.variant_id;
      }
      if (typeof latest?.id === "string" && latest.id) {
        revisionId = latest.id;
      }
      const latestAgent = asPlainObject(latest?.data?.parameters?.agent);
      if (latestAgent) {
        committedAgent = latestAgent;
      }
      const rawMd = asPlainObject(latestAgent?.instructions)?.agents_md;
      if (typeof rawMd === "string" && rawMd.trim()) {
        agentsMd = rawMd;
      }
    }
  } catch {}

  if (!variantId) {
    try {
      const varRes = await fetch(
        `${liveCtx.apiUrl}/workflows/variants/query?project_id=${encodeURIComponent(
          liveCtx.projId
        )}`,
        {
          method: "POST",
          headers: {
            Authorization: `ApiKey ${liveCtx.apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            workflow_refs: [{ id: workflowId }],
            windowing: { limit: 1, order: "descending" },
          }),
          signal: AbortSignal.timeout(3000),
        }
      );
      if (varRes.ok) {
        const varData = (await varRes.json().catch(() => ({}))) as {
          workflow_variants?: Array<{ id?: string }>;
        };
        const firstVar = varData.workflow_variants?.[0];
        if (typeof firstVar?.id === "string" && firstVar.id) {
          variantId = firstVar.id;
        }
      }
    } catch {}
  }

  // Only cache positive lookups so a transient failure never poisons subsequent turns
  if (variantId) {
    workflowVariantCache.set(cacheKey, {
      expiresAt: Date.now() + 30_000,
      variantId,
      revisionId,
      agentsMd,
      committedAgent,
    });
  }
  return { variantId, revisionId, agentsMd, committedAgent };
}

function subscribeLocalProjectWatch(
  projectPath: string,
  listener: (frame: string) => void
): () => void {
  const key = path.resolve(projectPath);
  let set = projectWatchListeners.get(key);
  if (!set) {
    set = new Set();
    projectWatchListeners.set(key, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      projectWatchListeners.delete(key);
    }
  };
}

export function broadcastAgentChanged(projectPath: string, agentId: string, workflowId?: string): void {
  workflowVariantCache.clear();
  const listeners = projectWatchListeners.get(path.resolve(projectPath));
  if (!listeners || listeners.size === 0) return;
  const payload = {
    type: "agent_changed",
    entity: "workflow",
    id: workflowId || agentId,
    agent_id: agentId,
    timestamp: new Date().toISOString(),
  };
  const frame = `event: agent_changed\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const send of listeners) {
    try {
      send(frame);
    } catch {}
  }
}

export function invalidateAgentaVaultCache(projId?: string): void {
  if (projId) {
    vaultSyncCache.delete(projId);
  } else {
    vaultSyncCache.clear();
  }
}

let cachedCatalogAuthHeader: { expiresAt: number; authHeader: string } | null = null;

async function readCompanyContextFromDisk(
  projectPath: string
): Promise<LiveAgentaProjectContext | null> {
  const companyFilePath = path.join(projectPath, ".80degrees_company.json");
  if (!fsSync.existsSync(companyFilePath)) return null;
  try {
    const raw = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as {
      agentaProjectId?: string;
      agentaApiKey?: string;
      agents?: CompanyAgentSummary[];
      agentSpecs?: Record<string, Record<string, unknown>>;
    };
    const projId = typeof raw.agentaProjectId === "string" ? raw.agentaProjectId.trim() : "";
    const apiKey =
      (typeof raw.agentaApiKey === "string" && raw.agentaApiKey.trim()) ||
      process.env.AGENTA_AUTH_KEY ||
      "";
    if (!projId || !UUID_RE.test(projId) || isSyntheticTestId(projId) || !apiKey) {
      return null;
    }
    const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
    const webUrl = (process.env.AGENTA_WEB_URL || "http://localhost").replace(/\/$/, "");
    return {
      projId,
      apiKey,
      apiUrl,
      webUrl,
      agents: Array.isArray(raw.agents) ? raw.agents : [],
      agentSpecs:
        raw.agentSpecs && typeof raw.agentSpecs === "object" && !Array.isArray(raw.agentSpecs)
          ? raw.agentSpecs
          : undefined,
    };
  } catch {
    return null;
  }
}

export async function resolveLiveAgentaContext(
  projectPath: string,
  projectName?: string
): Promise<LiveAgentaProjectContext | null> {
  const existing = await readCompanyContextFromDisk(projectPath);
  if (existing) return existing;
  if (isCompanyTestIsolationEnabled()) return null;

  // Never auto-create a company on an unlocked project; ONLY complete provisioning if .80degrees_company.json already exists.
  const companyFilePath = path.join(projectPath, ".80degrees_company.json");
  if (!fsSync.existsSync(companyFilePath)) {
    return null;
  }
  const inferredName = projectName?.trim() || path.basename(projectPath);
  if (!inferredName) return null;
  try {
    await companyService.ensureCompanyProvisioned(projectPath, inferredName);
    const provisioned = await readCompanyContextFromDisk(projectPath);
    if (provisioned) {
      broadcastAgentChanged(projectPath, "ops");
    }
    return provisioned;
  } catch {
    return null;
  }
}

export async function resolveAgentaCatalogAuth(
  projectPath?: string,
  projectName?: string,
  sessionHint?: AgentaSessionHint
): Promise<{ apiUrl: string; authHeader?: string }> {
  const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
  if (isCompanyTestIsolationEnabled()) {
    return { apiUrl };
  }

  if (projectPath) {
    const diskCtx = await readCompanyContextFromDisk(projectPath);
    if (diskCtx?.apiKey) {
      return { apiUrl: diskCtx.apiUrl, authHeader: `ApiKey ${diskCtx.apiKey}` };
    }
  }

  if (cachedCatalogAuthHeader && cachedCatalogAuthHeader.expiresAt > Date.now()) {
    return { apiUrl, authHeader: cachedCatalogAuthHeader.authHeader };
  }

  try {
    const tenant = await agentaProvisioner.resolveActiveTenant(sessionHint);
    if (tenant?.accessToken) {
      const authHeader = `Bearer ${tenant.accessToken}`;
      cachedCatalogAuthHeader = { expiresAt: Date.now() + 300_000, authHeader };
      return { apiUrl, authHeader };
    }
    const adminKey = resolveEffectiveAgentaAdminKey(apiUrl);
    if (tenant?.userId && adminKey) {
      let targetProjId = tenant.projects?.find((p) => Boolean(p.project_id))?.project_id;
      if (!targetProjId && tenant.orgId) {
        const createRes = await fetch(`${apiUrl}/admin/simple/accounts/projects/`, {
          method: "POST",
          headers: {
            Authorization: `Access ${adminKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            options: { create_api_keys: true, return_api_keys: true },
            project: {
              organization_ref: { id: tenant.orgId },
              workspace_ref: { id: tenant.orgId },
              name: "Workspace",
            },
          }),
          signal: AbortSignal.timeout(4000),
        }).catch(() => null);
        if (createRes?.ok) {
          const prjData = (await createRes.json().catch(() => null)) as {
            accounts?: Array<{ projects?: Record<string, { id?: string }> }>;
          } | null;
          const projectsMap = prjData?.accounts?.[0]?.projects;
          if (projectsMap) {
            targetProjId = Object.values(projectsMap)[0]?.id;
          }
        }
      }
      if (targetProjId) {
        const keyRes = await fetch(`${apiUrl}/admin/simple/accounts/api-keys/`, {
          method: "POST",
          headers: {
            Authorization: `Access ${adminKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            options: { return_api_keys: true },
            api_key: {
              user_ref: { id: tenant.userId },
              project_ref: { id: targetProjId },
            },
          }),
          signal: AbortSignal.timeout(4000),
        }).catch(() => null);
        if (keyRes?.ok) {
          const keyData = (await keyRes.json().catch(() => null)) as {
            accounts?: Array<{ api_keys?: { key?: { value?: string } } }>;
          } | null;
          const rawKey = keyData?.accounts?.[0]?.api_keys?.key?.value;
          if (rawKey) {
            const authHeader = `ApiKey ${rawKey}`;
            cachedCatalogAuthHeader = { expiresAt: Date.now() + 300_000, authHeader };
            return { apiUrl, authHeader };
          }
        }
      }
    }
  } catch {}

  return { apiUrl };
}

export async function ensureAgentaVaultSecretsSynced(
  ctx: LiveAgentaProjectContext,
  modelsService: ModelsService
): Promise<Map<string, string>> {
  const cached = vaultSyncCache.get(ctx.projId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.slugByKind;
  }

  const slugByKind = new Map<string, string>();
  try {
    const authHeaders = {
      Authorization: `ApiKey ${ctx.apiKey}`,
      "Content-Type": "application/json",
    };
    const listRes = await fetch(
      `${ctx.apiUrl}/vault/v1/secrets/?project_id=${encodeURIComponent(ctx.projId)}`,
      { headers: authHeaders, signal: AbortSignal.timeout(5000) }
    );
    if (!listRes.ok) return slugByKind;
    const existing = (await listRes.json().catch(() => [])) as Array<Record<string, unknown>>;
    if (Array.isArray(existing)) {
      for (const sec of existing) {
        if (
          (sec?.kind === "provider_key" || sec?.kind === "custom_provider") &&
          asPlainObject(sec.data)
        ) {
          const dataObj = asPlainObject(sec.data)!;
          const kind = typeof dataObj.kind === "string" ? dataObj.kind : "";
          const slug = typeof sec.slug === "string" && sec.slug ? sec.slug : kind;
          const valStatus = toPlainObject(sec.value_status);
          if (kind && valStatus.configured !== false) {
            slugByKind.set(kind, slug);
          }
        }
      }
    }

    const authStorage = await modelsService.getAuthStorage();
    for (const [crbnProv, mapping] of Object.entries(CRBN_TO_AGENTA_PROVIDER)) {
      if (slugByKind.has(mapping.kind)) continue;
      const keyVal = await authStorage.getApiKey(crbnProv).catch(() => undefined);
      if (!keyVal || !keyVal.trim()) continue;
      const createRes = await fetch(
        `${ctx.apiUrl}/vault/v1/secrets/?project_id=${encodeURIComponent(ctx.projId)}`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            header: { name: mapping.title },
            secret: {
              kind: "provider_key",
              data: {
                kind: mapping.kind,
                provider: { key: keyVal.trim() },
              },
            },
          }),
          signal: AbortSignal.timeout(5000),
        }
      ).catch(() => null);
      if (createRes?.ok) {
        const created = toPlainObject(await createRes.json().catch(() => null));
        const slug =
          typeof created.slug === "string" && created.slug ? created.slug : mapping.kind;
        slugByKind.set(mapping.kind, slug);
      }
    }

    vaultSyncCache.set(ctx.projId, {
      expiresAt: Date.now() + 30_000,
      slugByKind,
    });
  } catch {}
  return slugByKind;
}

export async function getProjectAgentaVaultSlugs(
  projectPath: string,
  modelsService: ModelsService
): Promise<Map<string, string>> {
  if (isCompanyTestIsolationEnabled()) {
    return new Map();
  }
  const ctx = await readCompanyContextFromDisk(projectPath);
  if (ctx) {
    return ensureAgentaVaultSecretsSynced(ctx, modelsService);
  }
  // While initial Company provisioning runs in the background, reflect local provider auth keys
  const localSlugs = new Map<string, string>();
  try {
    const authStorage = await modelsService.getAuthStorage();
    for (const [crbnProv, mapping] of Object.entries(CRBN_TO_AGENTA_PROVIDER)) {
      if (localSlugs.has(mapping.kind)) continue;
      const keyVal = await authStorage.getApiKey(crbnProv).catch(() => undefined);
      if (keyVal && keyVal.trim()) {
        localSlugs.set(mapping.kind, mapping.kind);
      }
    }
  } catch {}
  return localSlugs;
}

async function fetchAgentaBuildKitOverlay(
  ctx: LiveAgentaProjectContext
): Promise<Record<string, unknown> | null> {
  const cached = buildKitOverlayCache.get(ctx.projId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.overlay;
  }
  try {
    const res = await fetch(
      `${ctx.apiUrl}/workflows/revisions/retrieve?project_id=${encodeURIComponent(ctx.projId)}`,
      {
        method: "POST",
        headers: {
          Authorization: `ApiKey ${ctx.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ workflow_ref: { slug: "__ag__build_kit" } }),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      workflow_revision?: { data?: { parameters?: { agent?: Record<string, unknown> } } };
    } | null;
    const overlay = data?.workflow_revision?.data?.parameters?.agent ?? null;
    buildKitOverlayCache.set(ctx.projId, {
      expiresAt: Date.now() + 300_000,
      overlay,
    });
    return overlay;
  } catch {
    return null;
  }
}

function embedWorkflowSlug(entry: unknown): string | undefined {
  const obj = asPlainObject(entry);
  const embed = asPlainObject(obj?.["@ag.embed"]);
  const refs = asPlainObject(embed?.["@ag.references"]);
  const wf = asPlainObject(refs?.workflow);
  return typeof wf?.slug === "string" ? wf.slug : undefined;
}

function getToolIdentity(entry: unknown): string | undefined {
  const obj = asPlainObject(entry);
  if (!obj) return undefined;
  const embedSlug = embedWorkflowSlug(obj);
  if (embedSlug) return `embed:${embedSlug}`;
  if (obj.type === "platform" && typeof obj.op === "string") return `platform:${obj.op}`;
  if (obj.type === "reference" && typeof obj.slug === "string") return `reference:${obj.slug}`;
  if (obj.type === "gateway_connection") {
    const conn = asPlainObject(obj.connection);
    if (typeof conn?.integration === "string") {
      return `gateway:${conn.provider || "composio"}:${conn.integration}:${conn.slug || ""}`;
    }
  }
  return undefined;
}

function getSkillIdentity(entry: unknown): string | undefined {
  const embedSlug = embedWorkflowSlug(entry);
  if (embedSlug) return `embed:${embedSlug}`;
  const obj = asPlainObject(entry);
  return typeof obj?.name === "string" ? `inline:${obj.name}` : undefined;
}

function identityMerge(
  base: unknown[],
  overlay: unknown[],
  getIdentity: (entry: unknown) => string | undefined
): unknown[] {
  const result = [...base];
  const indexById = new Map<string, number>();
  result.forEach((item, idx) => {
    const id = getIdentity(item);
    if (id) indexById.set(id, idx);
  });
  for (const item of overlay) {
    const id = getIdentity(item);
    if (id && indexById.has(id)) continue;
    if (id) indexById.set(id, result.length);
    result.push(item);
  }
  return result;
}

const READ_ONLY_BUILD_KIT_OPS: Record<string, true> = {
  get_current_session: true,
  read_config: true,
  check_skill_updates: true,
  discover_triggers: true,
  list_schedules: true,
  list_subscriptions: true,
  list_deliveries: true,
  discover_tools: true,
  search_skills: true,
  list_starters: true,
  validate_template: true,
};

const UNSUPPORTED_SHARED_DRIVE_SKILL_SLUGS: Record<string, true> = {
  __ag__agenta_apps: true,
  __ag__create_template: true,
};

const OPTION_A_DEFAULT_OVERLAY_OPS: Record<string, true> = {
  discover_tools: true,
  discover_triggers: true,
  create_schedule: true,
  list_schedules: true,
  remove_schedule: true,
};

const OPTION_A_DEFAULT_EMBED_SLUGS: Record<string, true> = {
  __ag__request_connection: true,
  __ag__request_input: true,
  __ag__request_secret: true,
};

export function applyRealAgentaBuildKitOverlay(
  agentParams: Record<string, unknown>,
  overlay: Record<string, unknown> | null,
  buildKitUiState: Record<string, unknown> | null
): Record<string, unknown> {
  const fullBuildKitEnabled = buildKitUiState?.enabled === true;
  const cleanAgent = { ...agentParams };
  delete cleanAgent.build_kit;
  if (!overlay) return cleanAgent;

  // S3-drive-only ops & skills (`create_app`, `list_starters`, `validate_template`, `__ag__agenta_apps`,
  // `__ag__create_template`) target Agenta's internal S3 mount rather than the shared local CRBN workspace.
  const UNSUPPORTED_SHARED_DRIVE_OPS = ["create_app", "list_starters", "validate_template"];
  const disabledSet = new Set<string>([
    ...UNSUPPORTED_SHARED_DRIVE_OPS,
    ...(Array.isArray(buildKitUiState?.disabledOps)
      ? buildKitUiState.disabledOps.filter((x): x is string => typeof x === "string")
      : []),
  ]);

  const runnerPerms = asPlainObject(asPlainObject(cleanAgent.runner)?.permissions);
  const runnerDefault =
    runnerPerms?.default === "ask" ||
    runnerPerms?.default === "allow_reads" ||
    runnerPerms?.default === "allow"
      ? runnerPerms.default
      : "allow";

  const permDefault = fullBuildKitEnabled
    ? buildKitUiState?.permissionDefault === "ask" ||
      buildKitUiState?.permissionDefault === "allow_reads" ||
      buildKitUiState?.permissionDefault === "allow"
      ? buildKitUiState.permissionDefault
      : runnerDefault
    : runnerDefault;
  const overrides = fullBuildKitEnabled ? toPlainObject(buildKitUiState?.permissionOverrides) : {};

  const baseTools = Array.isArray(cleanAgent.tools) ? cleanAgent.tools : [];
  const existingAgentaToolsOps = new Set<string>();
  for (const item of baseTools) {
    const rec = asPlainObject(item);
    if (rec?.type === "agenta_tools" && asPlainObject(rec.tools)) {
      for (const k of Object.keys(rec.tools as Record<string, unknown>)) {
        existingAgentaToolsOps.add(k);
      }
    }
  }

  const overlayTools = (Array.isArray(overlay.tools) ? overlay.tools : [])
    .filter((entry) => {
      const rec = asPlainObject(entry);
      if (!rec) return false;
      if (rec.type === "platform" && typeof rec.op === "string") {
        if (disabledSet.has(rec.op)) return false;
        if (existingAgentaToolsOps.has(rec.op)) return false;
        if (!fullBuildKitEnabled && !OPTION_A_DEFAULT_OVERLAY_OPS[rec.op]) return false;
        return true;
      }
      const emb = embedWorkflowSlug(rec);
      if (emb) {
        if (disabledSet.has(emb)) return false;
        if (!fullBuildKitEnabled && !OPTION_A_DEFAULT_EMBED_SLUGS[emb]) return false;
        return true;
      }
      return fullBuildKitEnabled;
    })
    .map((entry) => {
      const rec = asPlainObject(entry);
      if (rec && rec.type === "platform" && typeof rec.op === "string") {
        const explicit = overrides[rec.op];
        const effectivePerm =
          explicit === "allow" || explicit === "ask"
            ? explicit
            : permDefault === "ask"
            ? "ask"
            : permDefault === "allow_reads"
            ? READ_ONLY_BUILD_KIT_OPS[rec.op]
              ? "allow"
              : "ask"
            : "allow";
        return { ...rec, permission: effectivePerm };
      }
      return entry;
    });

  if (!fullBuildKitEnabled) {
    return {
      ...cleanAgent,
      tools: identityMerge(baseTools, overlayTools, getToolIdentity),
    };
  }

  const baseSkills = Array.isArray(cleanAgent.skills) ? cleanAgent.skills : [];
  const overlaySkills = (Array.isArray(overlay.skills) ? overlay.skills : []).filter((s) => {
    const slug = embedWorkflowSlug(s);
    return !(slug && UNSUPPORTED_SHARED_DRIVE_SKILL_SLUGS[slug]);
  });

  return {
    ...cleanAgent,
    tools: identityMerge(baseTools, overlayTools, getToolIdentity),
    skills: identityMerge(baseSkills, overlaySkills, getSkillIdentity),
  };
}

export function normalizeLlmForRealAgenta(
  rawLlm: Record<string, unknown>,
  slugByKind: ReadonlyMap<string, string>
): Record<string, unknown> {
  const existingConn = asPlainObject(rawLlm.connection);
  const existingSlug =
    existingConn && typeof existingConn.slug === "string" ? existingConn.slug.trim() : "";
  const existingNamespace =
    existingConn && typeof existingConn.namespace === "string"
      ? existingConn.namespace.trim()
      : "";

  // Unified CRBN Gateway custom_provider connection: preserve exact CRBN `<provider>/<id>` model ID verbatim
  if (existingNamespace === "custom" && existingSlug) {
    const rawModel = typeof rawLlm.model === "string" ? rawLlm.model.trim() : "";
    return {
      ...rawLlm,
      model: rawModel,
      provider: "openai",
      connection: {
        mode: "agenta",
        slug: existingSlug,
        namespace: "custom",
      },
    };
  }

  let modelStr = typeof rawLlm.model === "string" ? rawLlm.model.trim() : "";
  let provStr = typeof rawLlm.provider === "string" ? rawLlm.provider.trim().toLowerCase() : "";

  if (!provStr && modelStr.includes("/")) {
    provStr = modelStr.split("/")[0].toLowerCase();
  }
  if (provStr === "google") provStr = "gemini";
  if (modelStr.startsWith("google/")) {
    modelStr = `gemini/${modelStr.slice("google/".length)}`;
  } else if (provStr && modelStr && !modelStr.includes("/")) {
    modelStr = `${provStr}/${modelStr}`;
  }

  const allValidSlugs = new Set<string>(slugByKind.values());
  const vaultSlug = provStr ? slugByKind.get(provStr) : undefined;
  const connection =
    existingSlug && allValidSlugs.has(existingSlug)
      ? existingConn
      : vaultSlug
      ? { mode: "agenta", slug: vaultSlug, namespace: "standard" }
      : existingConn;

  return {
    ...rawLlm,
    model: modelStr,
    ...(provStr ? { provider: provStr } : {}),
    ...(connection ? { connection } : {}),
  };
}

function enrichSessionRowsWithAgentIds(
  rows: unknown[],
  agents: CompanyAgentSummary[]
): Array<Record<string, unknown>> {
  const wfToAgentId = new Map<string, string>();
  for (const ag of agents) {
    if (ag.workflowId && ag.id) {
      wfToAgentId.set(ag.workflowId, ag.id);
    }
  }
  return rows.map((rawRow) => {
    const row = toPlainObject(rawRow);
    if (row.agent_id && row.workflow_id) return row;

    let wfId = typeof row.workflow_id === "string" ? row.workflow_id : "";
    if (!wfId && Array.isArray(row.references)) {
      for (const ref of row.references) {
        const refObj = asPlainObject(ref);
        if (
          refObj &&
          typeof refObj.id === "string" &&
          (refObj.key === "workflow" || refObj.key === "application" || !refObj.key)
        ) {
          wfId = refObj.id;
          break;
        }
      }
    }
    if (!wfId) {
      const refsObj = asPlainObject(row.references);
      const appId = asPlainObject(refsObj?.application)?.id;
      const workflowRefId = asPlainObject(refsObj?.workflow)?.id;
      wfId =
        (typeof appId === "string" && appId) ||
        (typeof workflowRefId === "string" && workflowRefId) ||
        "";
    }
    const mappedAgentId = wfId ? wfToAgentId.get(wfId) : undefined;
    return {
      ...row,
      ...(wfId && !row.workflow_id ? { workflow_id: wfId } : {}),
      ...(mappedAgentId && !row.agent_id ? { agent_id: mappedAgentId } : {}),
    };
  });
}

function relayUpstreamSse(
  req: Request,
  upstreamBody: ReadableStream<Uint8Array>,
  corsHeaders: Record<string, string>,
  projectPath?: string
): Response {
  const encoder = new TextEncoder();
  const reader = upstreamBody.getReader();

  const relayed = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const sendRaw = (frame: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(frame));
        } catch {
          closed = true;
        }
      };

      const unsubLocal = projectPath
        ? subscribeLocalProjectWatch(projectPath, sendRaw)
        : null;

      const hb = setInterval(() => {
        sendRaw(": heartbeat\n\n");
      }, 5_000);

      const teardown = () => {
        if (closed) return;
        closed = true;
        clearInterval(hb);
        unsubLocal?.();
        reader.cancel().catch(() => {});
      };

      req.signal?.addEventListener("abort", teardown, { once: true });

      (async () => {
        try {
          while (!closed) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) controller.enqueue(value);
          }
        } catch {} finally {
          teardown();
          try {
            controller.close();
          } catch {}
        }
      })();
    },
  });

  return new Response(relayed, {
    status: 200,
    headers: {
      ...corsHeaders,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

export async function handleAgentaCompanyRoute(params: {
  req: Request;
  url: URL;
  projectManager: ProjectManager;
  modelsService: ModelsService;
  corsHeaders: Record<string, string>;
}): Promise<Response | null> {
  const { req, url, projectManager, modelsService, corsHeaders } = params;
  const pathname = url.pathname;

  // 1. Vault Provider Credential Sync: POST / DELETE /api/projects/:name/company/vault/provider-key(/:kind)
  const vaultMatch = pathname.match(
    /^\/api\/projects\/([^/]+)\/company\/vault\/provider-key(?:\/([^/]+))?\/?$/
  );
  if (vaultMatch && (req.method === "POST" || req.method === "DELETE")) {
    const projectName = decodeURIComponent(vaultMatch[1]);
    try {
      const project = await projectManager.getProject(projectName);
      const liveCtx = await resolveLiveAgentaContext(project.path, project.name);
      invalidateAgentaVaultCache(liveCtx?.projId);
      if (!liveCtx) {
        return Response.json({ synced: false }, { headers: corsHeaders });
      }
      const authHeaders = {
        Authorization: `ApiKey ${liveCtx.apiKey}`,
        "Content-Type": "application/json",
      };

      if (req.method === "DELETE") {
        const targetKind = decodeURIComponent(vaultMatch[2] || "").trim().toLowerCase();
        const listRes = await fetch(
          `${liveCtx.apiUrl}/vault/v1/secrets/?project_id=${encodeURIComponent(liveCtx.projId)}`,
          { headers: authHeaders, signal: AbortSignal.timeout(5000) }
        );
        if (listRes.ok) {
          const list = (await listRes.json().catch(() => [])) as Array<Record<string, unknown>>;
          for (const sec of Array.isArray(list) ? list : []) {
            const secData = asPlainObject(sec.data);
            if (secData?.kind === targetKind && typeof sec.id === "string") {
              await fetch(
                `${liveCtx.apiUrl}/vault/v1/secrets/${encodeURIComponent(
                  sec.id
                )}?project_id=${encodeURIComponent(liveCtx.projId)}`,
                { method: "DELETE", headers: authHeaders, signal: AbortSignal.timeout(5000) }
              ).catch(() => {});
            }
          }
        }
        invalidateAgentaVaultCache(liveCtx.projId);
        return Response.json({ synced: true, deleted: targetKind }, { headers: corsHeaders });
      }

      const body = toPlainObject(await req.json().catch(() => ({})));
      const rawKind = typeof body.kind === "string" ? body.kind.trim().toLowerCase() : "";
      const mapped = CRBN_TO_AGENTA_PROVIDER[rawKind] || {
        kind: rawKind,
        title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : rawKind,
      };
      const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
      if (!mapped.kind || !apiKey) {
        return Response.json(
          { detail: "Provider kind and apiKey are required" },
          { status: 400, headers: corsHeaders }
        );
      }

      // Delete existing provider_key for this kind before creating updated one
      const listRes = await fetch(
        `${liveCtx.apiUrl}/vault/v1/secrets/?project_id=${encodeURIComponent(liveCtx.projId)}`,
        { headers: authHeaders, signal: AbortSignal.timeout(5000) }
      ).catch(() => null);
      if (listRes?.ok) {
        const list = (await listRes.json().catch(() => [])) as Array<Record<string, unknown>>;
        for (const sec of Array.isArray(list) ? list : []) {
          const secData = asPlainObject(sec.data);
          if (sec.kind === "provider_key" && secData?.kind === mapped.kind && typeof sec.id === "string") {
            await fetch(
              `${liveCtx.apiUrl}/vault/v1/secrets/${encodeURIComponent(
                sec.id
              )}?project_id=${encodeURIComponent(liveCtx.projId)}`,
              { method: "DELETE", headers: authHeaders, signal: AbortSignal.timeout(5000) }
            ).catch(() => {});
          }
        }
      }

      const createRes = await fetch(
        `${liveCtx.apiUrl}/vault/v1/secrets/?project_id=${encodeURIComponent(liveCtx.projId)}`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            header: { name: mapped.title },
            secret: {
              kind: "provider_key",
              data: {
                kind: mapped.kind,
                provider: { key: apiKey },
              },
            },
          }),
          signal: AbortSignal.timeout(5000),
        }
      );
      invalidateAgentaVaultCache(liveCtx.projId);
      const created = toPlainObject(await createRes.json().catch(() => ({})));
      return Response.json(
        {
          synced: createRes.ok,
          slug: typeof created.slug === "string" ? created.slug : mapped.kind,
        },
        { status: createRes.ok ? 200 : createRes.status, headers: corsHeaders }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: corsHeaders }
      );
    }
  }

  // 2. Agent Invoke Endpoint: POST /api/projects/:name/company/invoke -> Agenta /services/agent/v0/invoke
  const invokeMatch = pathname.match(/^\/api\/projects\/([^/]+)\/company\/invoke\/?$/);
  if (invokeMatch && req.method === "POST") {
    const projectName = decodeURIComponent(invokeMatch[1]);
    try {
      const project = await projectManager.getProject(projectName);
      const requestBody = toPlainObject(await req.json().catch(() => ({})));
      let liveCtx = await resolveLiveAgentaContext(project.path, project.name);
      if (!liveCtx) {
        return Response.json(
          {
            detail: {
              code: "agenta_unavailable",
              message:
                "Company workspace is not connected to an active Agenta project. Ensure Agenta is running.",
            },
          },
          { status: 503, headers: corsHeaders }
        );
      }

      const queryAgentId = url.searchParams.get("agent_id") || "";
      const queryAppId = url.searchParams.get("application_id") || "";
      const refsObj = toPlainObject(requestBody.references);
      const appRefObj = toPlainObject(refsObj.application);
      const resolveWorkflowForInvoke = (ctx: LiveAgentaProjectContext) => {
        const canonicalId = ROLE_ALIASES[queryAgentId.toLowerCase()] || queryAgentId;
        const matched = ctx.agents.find(
          (a) =>
            a.id === queryAgentId ||
            a.id === canonicalId ||
            a.workflowId === queryAppId ||
            a.workflowId === appRefObj.id ||
            a.slug === queryAgentId
        );
        const wf =
          (UUID_RE.test(queryAppId) ? queryAppId : "") ||
          (typeof appRefObj.id === "string" && UUID_RE.test(appRefObj.id) ? appRefObj.id : "") ||
          (matched?.workflowId && UUID_RE.test(matched.workflowId) ? matched.workflowId : "");
        return { matchedAgent: matched, workflowId: wf };
      };

      let { matchedAgent, workflowId } = resolveWorkflowForInvoke(liveCtx);

      // If an existing pre-WP1 project has not upgraded yet when user invokes @Product/@Finance/@Creative,
      // run ensureCompanyProvisioned once on the spot so the new baseline workflow exists immediately!
      if (!workflowId && queryAgentId) {
        const canonicalTarget = ROLE_ALIASES[queryAgentId.toLowerCase()] || queryAgentId.toLowerCase();
        const isKnownBaseline = BASELINE_COMPANY_AGENTS.some((b) => b.id === canonicalTarget);
        if (isKnownBaseline) {
          await companyService.ensureCompanyProvisioned(project.path, project.name).catch(() => null);
          const refreshedCtx = await readCompanyContextFromDisk(project.path);
          if (refreshedCtx) {
            liveCtx = refreshedCtx;
            ({ matchedAgent, workflowId } = resolveWorkflowForInvoke(liveCtx));
          }
        }
      }
      if (!workflowId) {
        return Response.json(
          {
            detail: {
              code: "workflow_not_found",
              message: `Agent "${queryAgentId || "unknown"}" does not have a provisioned Agenta workflow.`,
            },
          },
          { status: 404, headers: corsHeaders }
        );
      }

      const dataObj = toPlainObject(requestBody.data);
      const paramsObj = toPlainObject(dataObj.parameters);
      const rawAgentObj = toPlainObject(paramsObj.agent);
      const rawBuildKit = asPlainObject(rawAgentObj.build_kit);
      const rawLlmObj = toPlainObject(rawAgentObj.llm);
      const incomingAgentModel =
        typeof rawLlmObj.model === "string"
          ? canonicalizeCrbnGatewayModelId(rawLlmObj.model)
          : "";

      const [gatewaySync, slugByKind, overlay, resolvedVariantRef] = await Promise.all([
        ensureProjectCrbnGatewaySynced({
          projectPath: project.path,
          projectName: project.name,
          modelsService,
          ...(incomingAgentModel ? { extraModels: [incomingAgentModel] } : {}),
        }),
        ensureAgentaVaultSecretsSynced(liveCtx, modelsService),
        fetchAgentaBuildKitOverlay(liveCtx),
        resolveLatestWorkflowVariantAndRevision(liveCtx, workflowId),
      ]);
      const activeAgentKey = matchedAgent?.id || queryAgentId || "ops";
      const ownedDashboardDept = primaryDashboardForAgentId(activeAgentKey);
      const explicitSavedAgentModel =
        gatewaySync.explicitModelByAgentId?.[activeAgentKey] || "";
      const targetAgentModel = canonicalizeCrbnGatewayModelId(
        explicitSavedAgentModel ||
          incomingAgentModel ||
          gatewaySync.defaultCompanyModel ||
          gatewaySync.effectiveModel ||
          ""
      );
      const effectiveOutboundLlm =
        gatewaySync.gatewaySlug && targetAgentModel
          ? { ...rawLlmObj, ...composeCrbnGatewayLlmConfig(targetAgentModel, gatewaySync.gatewaySlug) }
          : gatewaySync.llm
          ? { ...rawLlmObj, ...gatewaySync.llm, ...(targetAgentModel ? { model: targetAgentModel } : {}) }
          : normalizeLlmForRealAgenta(rawLlmObj, slugByKind);
      if (!effectiveOutboundLlm.model) {
        return Response.json(
          {
            detail: {
              code: "model_not_selected",
              message:
                "Select a model in CRBN Studio first. All Company agents inherit your selected CRBN model automatically.",
            },
          },
          { status: 422, headers: corsHeaders }
        );
      }
      const committedAgent = resolvedVariantRef.committedAgent;
      const clientSentUnloadedSpec =
        !asPlainObject(rawAgentObj.instructions) &&
        Array.isArray(rawAgentObj.tools) &&
        rawAgentObj.tools.length === 0 &&
        Array.isArray(committedAgent?.tools) &&
        committedAgent.tools.length > 0;
      const rawToolsArr =
        Array.isArray(rawAgentObj.tools) && !clientSentUnloadedSpec
          ? rawAgentObj.tools
          : Array.isArray(committedAgent?.tools)
          ? committedAgent.tools
          : [];
      let mappedTools = rawToolsArr.flatMap((t) => {
        const rec = asPlainObject(t);
        if (!rec) return [];
        if ("@ag.embed" in rec) return [t];
        if (typeof rec.type !== "string") return [];
        if (rec.type === "reference" && typeof rec.slug === "string") {
          const s = rec.slug.trim().toLowerCase();
          const matched = liveCtx.agents.find(
            (ag) =>
              (ag.slug && ag.slug.toLowerCase() === s) ||
              ag.id.toLowerCase() === s ||
              (ag.templateKey && ag.templateKey.toLowerCase() === s)
          );
          if (!matched?.slug) return [];
          return [{ ...rec, slug: matched.slug }];
        }
        return [t];
      });

      // Guarantee parent orchestrators ("ops", "growth") never lose their attached subagent
      // `type: "reference"` tools when `/company/invoke` is called before `GET /spec` finishes
      // hydrating on the client (unless the user explicitly saved `subagents: []` in agentSpecs).
      const savedSpecForTools =
        (matchedAgent?.id && liveCtx.agentSpecs?.[matchedAgent.id]) ||
        liveCtx.agentSpecs?.[activeAgentKey] ||
        (workflowId ? liveCtx.agentSpecs?.[workflowId] : undefined);
      const userExplicitlyConfiguredSubagents = Array.isArray(savedSpecForTools?.subagents);
      const hasAnyReferenceTool = mappedTools.some(
        (t) => asPlainObject(t)?.type === "reference"
      );
      if (!hasAnyReferenceTool && !userExplicitlyConfiguredSubagents) {
        const defaultChildIds =
          getDefaultSubagentIdsForParent(matchedAgent?.id || activeAgentKey, liveCtx.agents) || [];
        if (defaultChildIds.length > 0) {
          const synthesizedRefs = defaultChildIds.flatMap((childId) => {
            const childLower = childId.toLowerCase();
            const targetAg = liveCtx.agents.find(
              (ag) => ag.id.toLowerCase() === childLower && Boolean(ag.slug)
            );
            if (!targetAg?.slug) return [];
            return [
              {
                type: "reference",
                slug: targetAg.slug,
                description:
                  targetAg.role ||
                  `Delegate specialized ${targetAg.name || targetAg.id} execution.`,
              },
            ];
          });
          if (synthesizedRefs.length > 0) {
            mappedTools = [...mappedTools, ...synthesizedRefs];
          }
        }
      }

      let validMcpSlugs: Set<string> | null = null;
      if (Array.isArray(rawAgentObj.mcps) && rawAgentObj.mcps.length > 0) {
        const mcpQuery = await fetch(
          `${liveCtx.apiUrl}/gateways/mcps/endpoints/query?project_id=${encodeURIComponent(
            liveCtx.projId
          )}`,
          {
            method: "POST",
            headers: {
              Authorization: `ApiKey ${liveCtx.apiKey}`,
              "Content-Type": "application/json",
            },
            body: "{}",
            signal: AbortSignal.timeout(4000),
          }
        ).catch(() => null);
        if (mcpQuery?.ok) {
          const mcpData = (await mcpQuery.json().catch(() => null)) as {
            endpoints?: Array<{ slug?: string }>;
          } | null;
          validMcpSlugs = new Set(
            (mcpData?.endpoints || [])
              .map((e) => e.slug)
              .filter((x): x is string => typeof x === "string")
          );
        }
      }
      const sourceMcps =
        Array.isArray(rawAgentObj.mcps) && !clientSentUnloadedSpec
          ? rawAgentObj.mcps
          : Array.isArray(committedAgent?.mcps)
          ? committedAgent.mcps
          : [];
      const mappedMcps = sourceMcps.filter((m) => {
        if (!validMcpSlugs) return true;
        const conn = asPlainObject(asPlainObject(m)?.connection);
        return typeof conn?.slug === "string" && validMcpSlugs.has(conn.slug);
      });

      // Re-attach the dynamic 80DEGREES_COMPANY_CONTEXT block when the client sends
      // the UI-stripped `agents_md` from `getAgentSpec()`, so runtime AGENTS.md always
      // includes BOTH user-edited Agent Settings instructions AND live company context!
      const rawInstructions = asPlainObject(rawAgentObj.instructions);
      let effectiveInstructions = rawInstructions ? { ...rawInstructions } : undefined;
      const incomingAgentsMd =
        typeof rawInstructions?.agents_md === "string" ? rawInstructions.agents_md : "";
      const liveSavedSpec =
        (matchedAgent?.id && liveCtx.agentSpecs?.[matchedAgent.id]) ||
        liveCtx.agentSpecs?.[activeAgentKey] ||
        (workflowId ? liveCtx.agentSpecs?.[workflowId] : undefined);
      const effectiveInvokeTools = resolveAgentAllowedDomainTools(
        matchedAgent?.id || activeAgentKey,
        liveSavedSpec?.workspaceTools,
        liveSavedSpec?.skills ?? rawAgentObj.skills
      );
      const effectiveRoleForSig = matchedAgent?.id || activeAgentKey;
      const stampIdentityTools = (md: string): string =>
        md.replace(
          /<!--\s*CRBN_AGENT_IDENTITY:\s*(\{[\s\S]*?\})\s*-->/,
          (_full, rawJson: string) => {
            try {
              const parsed = JSON.parse(rawJson) as Record<string, unknown>;
              const projForSig =
                typeof parsed.project === "string" && parsed.project.trim()
                  ? parsed.project.trim()
                  : project.name;
              const roleForSig =
                typeof parsed.role === "string" && parsed.role.trim()
                  ? parsed.role.trim()
                  : effectiveRoleForSig;
              return `<!-- CRBN_AGENT_IDENTITY: ${JSON.stringify({
                ...parsed,
                role: roleForSig,
                tools: effectiveInvokeTools,
                sig: signWorkspaceAgentIdentity({
                  project: projForSig,
                  role: roleForSig,
                }),
              })} -->`;
            } catch {
              return _full;
            }
          }
        );

      if (!incomingAgentsMd.includes(CONTEXT_START_MARKER)) {
        const committedContextBlock = extractCompanyContextBlock(resolvedVariantRef.agentsMd);
        if (committedContextBlock) {
          const refreshedBlock = stampIdentityTools(committedContextBlock);
          const mergedMd = incomingAgentsMd.trim()
            ? `${incomingAgentsMd.trim()}\n\n---\n\n${refreshedBlock}`
            : stampIdentityTools(resolvedVariantRef.agentsMd || refreshedBlock);
          effectiveInstructions = {
            ...(effectiveInstructions || {}),
            agents_md: mergedMd,
          };
        } else {
          const liveBundle = await buildProjectContextBundle(
            project.path,
            project.name,
            undefined,
            undefined,
            liveCtx.agents
          ).catch(() => null);
          if (liveBundle) {
            const baseUserMd = incomingAgentsMd.trim() || resolvedVariantRef.agentsMd || undefined;
            effectiveInstructions = {
              ...(effectiveInstructions || {}),
              agents_md: mergeCompanyContextIntoAgentsMd(
                {
                  id: activeAgentKey,
                  workflowId,
                  name: matchedAgent?.name || activeAgentKey,
                  role: matchedAgent?.role,
                  description: matchedAgent?.role,
                },
                liveBundle,
                baseUserMd,
                undefined,
                effectiveInvokeTools
              ),
            };
          } else if (!incomingAgentsMd.trim() && resolvedVariantRef.agentsMd) {
            effectiveInstructions = {
              ...(effectiveInstructions || {}),
              agents_md: stampIdentityTools(resolvedVariantRef.agentsMd),
            };
          }
        }
      } else if (effectiveInstructions && typeof effectiveInstructions.agents_md === "string") {
        effectiveInstructions = {
          ...effectiveInstructions,
          agents_md: stampIdentityTools(effectiveInstructions.agents_md),
        };
      }

      const committedRunner = asPlainObject(committedAgent?.runner);
      const committedPerms = asPlainObject(committedRunner?.permissions);
      const savedPermissionPolicy =
        typeof savedSpecForTools?.permissionPolicy === "string" &&
        savedSpecForTools.permissionPolicy.trim()
          ? savedSpecForTools.permissionPolicy.trim()
          : "";
      const fallbackRunner = {
        kind: "sidecar",
        ...(committedRunner || {}),
        permissions: {
          ...(committedPerms || {}),
          default:
            savedPermissionPolicy ||
            (typeof committedPerms?.default === "string" && committedPerms.default.trim()
              ? committedPerms.default.trim()
              : "allow"),
        },
      };
      const sourceSkills =
        Array.isArray(rawAgentObj.skills) && !clientSentUnloadedSpec
          ? rawAgentObj.skills
          : Array.isArray(committedAgent?.skills)
          ? committedAgent.skills
          : undefined;
      const normalizedAgent = applyRealAgentaBuildKitOverlay(
        {
          ...rawAgentObj,
          ...(!rawAgentObj.runner || clientSentUnloadedSpec
            ? { runner: fallbackRunner }
            : {}),
          ...(effectiveInstructions ? { instructions: effectiveInstructions } : {}),
          llm: effectiveOutboundLlm,
          ...(gatewaySync.llm
            ? {
                harness: {
                  ...(asPlainObject(rawAgentObj.harness) || {}),
                  kind: "pi_core",
                },
              }
            : {}),
          tools: mappedTools,
          mcps: mappedMcps,
          skills:
            savedSpecForTools?.customSkillsConfigured || Array.isArray(savedSpecForTools?.skills)
              ? sourceSkills ??
                (Array.isArray(savedSpecForTools?.skills) ? savedSpecForTools.skills : [])
              : mergeDefaultAgentSkills(
                  sourceSkills,
                  BASELINE_COMPANY_AGENTS.find((b) => b.id === activeAgentKey.toLowerCase())
                    ?.defaultSkills
                ),
          sandbox: (() => {
            const rawSandbox = toPlainObject(rawAgentObj.sandbox);
            const mergedCreds = mergeWorkspaceBridgeSandboxCredentials(
              rawSandbox.credentials,
              gatewaySync.workspaceBridgeSlug
            );
            return {
              ...rawSandbox,
              kind: rawSandbox.kind === "daytona" ? "daytona" : "local",
              ...(mergedCreds ? { credentials: mergedCreds } : {}),
            };
          })(),
        },
        overlay,
        rawBuildKit
      );

      // Strip any `workflow*` or `evaluator*` reference keys so Agenta's continuation
      // dispatcher sees strictly the `application` reference family.
      const normalizedReferences: Record<string, unknown> = {
        application: { id: workflowId },
      };
      const incomingVarRef = asPlainObject(refsObj.application_variant);
      if (incomingVarRef && typeof incomingVarRef.id === "string" && UUID_RE.test(incomingVarRef.id)) {
        normalizedReferences.application_variant = incomingVarRef;
      } else if (resolvedVariantRef.variantId) {
        normalizedReferences.application_variant = { id: resolvedVariantRef.variantId };
      }
      const incomingRevRef = asPlainObject(refsObj.application_revision);
      if (incomingRevRef && typeof incomingRevRef.id === "string" && UUID_RE.test(incomingRevRef.id)) {
        normalizedReferences.application_revision = incomingRevRef;
      } else if (resolvedVariantRef.revisionId) {
        normalizedReferences.application_revision = { id: resolvedVariantRef.revisionId };
      }
      const outboundInvokeBody = {
        ...requestBody,
        references: normalizedReferences,
        data: {
          ...dataObj,
          parameters: {
            ...paramsObj,
            agent: normalizedAgent,
          },
        },
      };

      const invokeUrl = `${liveCtx.webUrl}/services/agent/v0/invoke?application_id=${encodeURIComponent(
        workflowId
      )}&project_id=${encodeURIComponent(liveCtx.projId)}`;

      const idempotencyKey =
        req.headers.get("idempotency-key")?.trim() || `turn-${crypto.randomUUID()}`;

      const forwardHeaders: Record<string, string> = {
        Authorization: `ApiKey ${liveCtx.apiKey}`,
        "Content-Type": "application/json",
        Accept: req.headers.get("accept") || "text/event-stream",
        "x-ag-messages-format": req.headers.get("x-ag-messages-format") || "vercel",
        "Idempotency-Key": idempotencyKey,
      };
      const sharedHdr = req.headers.get("x-ag-session-response");
      if (sharedHdr) forwardHeaders["x-ag-session-response"] = sharedHdr;

      const releaseCloudTurn = await companyService.beginCloudAgentTurn(
        project.path,
        project.name,
        activeAgentKey
      );

      let upstreamRes: Response;
      try {
        upstreamRes = await fetch(invokeUrl, {
          method: "POST",
          headers: forwardHeaders,
          body: JSON.stringify(outboundInvokeBody),
          signal: req.signal,
        });
      } catch (err) {
        releaseCloudTurn();
        throw new Error(
          `Could not reach Agenta agent runner: ${err instanceof Error ? err.message : String(err)}`
        );
      }

      const outHeaders = new Headers(upstreamRes.headers);
      for (const [k, v] of Object.entries(corsHeaders)) {
        outHeaders.set(k, v);
      }

      if (!upstreamRes.ok || !upstreamRes.body) {
        releaseCloudTurn();
        return new Response(upstreamRes.body, {
          status: upstreamRes.status,
          headers: outHeaders,
        });
      }

      let turnSettled = false;
      let directVaultUsageRecorded = false;
      const outboundConnObj = asPlainObject(effectiveOutboundLlm.connection);
      const usedCrbnGateway = Boolean(
        (gatewaySync.gatewaySlug && outboundConnObj?.slug === gatewaySync.gatewaySlug) ||
          (typeof outboundConnObj?.slug === "string" &&
            outboundConnObj.slug.startsWith("crbn-model-gateway"))
      );
      const isDirectVaultApiKeyRun =
        !usedCrbnGateway &&
        outboundConnObj?.mode !== "runtime_provided" &&
        !isFreeLocalLlmModel(String(effectiveOutboundLlm.model || ""));
      const pendingStreamApprovalToolCalls = new Set<string>();
      let sseChunkCarry = "";
      const inspectSseChunkForApprovalPause = (chunk: Uint8Array) => {
        sseChunkCarry += new TextDecoder().decode(chunk, { stream: true });
        let nlIdx = sseChunkCarry.indexOf("\n");
        while (nlIdx !== -1) {
          const rawLine = sseChunkCarry.slice(0, nlIdx).trim();
          sseChunkCarry = sseChunkCarry.slice(nlIdx + 1);
          nlIdx = sseChunkCarry.indexOf("\n");
          if (!rawLine.startsWith("data:")) continue;
          const jsonPart = rawLine.slice(5).trim();
          if (!jsonPart || jsonPart === "[DONE]") continue;
          try {
            const frame = JSON.parse(jsonPart) as Record<string, unknown>;
            const fType = typeof frame.type === "string" ? frame.type : "";
            const tcId =
              typeof frame.toolCallId === "string" && frame.toolCallId
                ? frame.toolCallId
                : typeof frame.approvalId === "string" && frame.approvalId
                ? frame.approvalId
                : "";
            if (fType === "tool-approval-request" && tcId) {
              pendingStreamApprovalToolCalls.add(tcId);
            } else if (
              (fType === "tool-output-available" || fType === "tool-output-error") &&
              tcId
            ) {
              pendingStreamApprovalToolCalls.delete(tcId);
            }
            if (fType === "finish" && isDirectVaultApiKeyRun && !directVaultUsageRecorded) {
              const meta = asPlainObject(frame.messageMetadata);
              const u = asPlainObject(meta?.usage);
              if (u) {
                const inTok = Math.max(0, Number(u.input ?? u.prompt_tokens ?? 0) || 0);
                const outTok = Math.max(0, Number(u.output ?? u.completion_tokens ?? 0) || 0);
                const totTok = Math.max(0, Number(u.total ?? inTok + outTok) || 0);
                const rawCost = Number(u.cost ?? 0);
                const modelName = String(effectiveOutboundLlm.model || "unknown");
                const costUsd =
                  Number.isFinite(rawCost) && rawCost > 0
                    ? Number(rawCost.toFixed(6))
                    : estimateLlmCostUsd(modelName, inTok, outTok);
                if (costUsd > 0 && totTok > 0) {
                  directVaultUsageRecorded = true;
                  void companyService
                    .recordCompanySpend(project.path, project.name, {
                      agentId: activeAgentKey,
                      category: "llm",
                      amountUsd: costUsd,
                      tokens: totTok,
                      detail: `agenta-vault:${modelName}`,
                    })
                    .catch(() => {});
                }
              }
            }
          } catch {}
        }
      };
      const settleCloudTurn = (terminalStatus: "idle" | "awaiting_approval" = "idle") => {
        if (turnSettled) return;
        turnSettled = true;
        companyService.emitAgentStatus(project.name, activeAgentKey, terminalStatus);
        companyService.finishCloudAgentTurn(
          project.path,
          project.name,
          activeAgentKey,
          releaseCloudTurn
        );
        if (ownedDashboardDept) {
          void companyService.refreshAndBroadcastDashboard(
            project.path,
            project.name,
            ownedDashboardDept
          );
        }
      };
      req.signal?.addEventListener("abort", () => settleCloudTurn("idle"), { once: true });

      companyService.emitAgentStatus(project.name, activeAgentKey, "running");
      const upstreamReader = upstreamRes.body.getReader();
      const keepAliveBytes = new TextEncoder().encode(": keepalive\n\n");
      let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
      const clearKeepAlive = () => {
        if (keepAliveTimer !== null) {
          clearInterval(keepAliveTimer);
          keepAliveTimer = null;
        }
      };
      const monitoredStream = new ReadableStream<Uint8Array>({
        start(controller) {
          keepAliveTimer = setInterval(() => {
            try {
              controller.enqueue(keepAliveBytes);
            } catch {
              clearKeepAlive();
            }
          }, 20_000);
          void (async () => {
            try {
              while (true) {
                const { done, value } = await upstreamReader.read();
                if (done) break;
                if (value) {
                  inspectSseChunkForApprovalPause(value);
                  controller.enqueue(value);
                }
              }
              clearKeepAlive();
              settleCloudTurn(
                pendingStreamApprovalToolCalls.size > 0 && !req.signal?.aborted
                  ? "awaiting_approval"
                  : "idle"
              );
              try {
                controller.close();
              } catch {}
            } catch (streamErr) {
              clearKeepAlive();
              settleCloudTurn();
              try {
                controller.error(streamErr);
              } catch {}
            }
          })();
        },
        cancel(reason) {
          clearKeepAlive();
          settleCloudTurn();
          void upstreamReader.cancel(reason).catch(() => {});
        },
      });
      return new Response(monitoredStream, {
        status: upstreamRes.status,
        headers: outHeaders,
      });
    } catch (err) {
      return Response.json(
        {
          detail: {
            code: "agenta_invoke_failed",
            message: err instanceof Error ? err.message : String(err),
          },
        },
        { status: 502, headers: corsHeaders }
      );
    }
  }

  // 3. Agent CRUD Endpoints: POST /agents, PUT|PATCH|DELETE /agents/:agentId
  const createAgentMatch = pathname.match(/^\/api\/projects\/([^/]+)\/company\/agents\/?$/);
  if (createAgentMatch && req.method === "POST") {
    const projectName = decodeURIComponent(createAgentMatch[1]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = toPlainObject(await req.json().catch(() => ({})));
      const created = await companyService.createCustomCompanyAgent(
        project.path,
        project.name,
        {
          name: typeof body.name === "string" ? body.name : "Custom Specialist",
          role: typeof body.role === "string" ? body.role : undefined,
          category: typeof body.category === "string" ? body.category : undefined,
          color: typeof body.color === "string" ? body.color : undefined,
          initials: typeof body.initials === "string" ? body.initials : undefined,
          starterPrompts: Array.isArray(body.starterPrompts)
            ? body.starterPrompts.filter((x): x is string => typeof x === "string")
            : undefined,
          agentsMd: typeof body.agentsMd === "string" ? body.agentsMd : undefined,
          modelId: typeof body.modelId === "string" ? body.modelId : undefined,
          department: typeof body.department === "string" ? body.department : undefined,
          parentId: typeof body.parentId === "string" ? body.parentId : undefined,
        }
      );
      await ensureProjectCrbnGatewaySynced({
        projectPath: project.path,
        projectName: project.name,
        modelsService,
        force: true,
      });
      broadcastAgentChanged(project.path, created.id, created.workflowId);
      return Response.json({ success: true, agent: created }, { status: 201, headers: corsHeaders });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: corsHeaders }
      );
    }
  }

  const singleAgentMatch = pathname.match(
    /^\/api\/projects\/([^/]+)\/company\/agents\/([^/]+)\/?$/
  );
  if (
    singleAgentMatch &&
    (req.method === "PUT" || req.method === "PATCH" || req.method === "DELETE")
  ) {
    const projectName = decodeURIComponent(singleAgentMatch[1]);
    const agentId = decodeURIComponent(singleAgentMatch[2]);
    if (agentId !== "spec") {
      try {
        const project = await projectManager.getProject(projectName);
        if (req.method === "DELETE") {
          const out = await companyService.deleteCompanyAgent(project.path, agentId);
          broadcastAgentChanged(project.path, agentId);
          return Response.json(out, { headers: corsHeaders });
        }

        const body = toPlainObject(await req.json().catch(() => ({})));
        const updated = await companyService.updateCompanyAgentMetadata(
          project.path,
          project.name,
          agentId,
          {
            name: typeof body.name === "string" ? body.name : undefined,
            role: typeof body.role === "string" ? body.role : undefined,
            category: typeof body.category === "string" ? body.category : undefined,
            color: typeof body.color === "string" ? body.color : undefined,
            starterPrompts: Array.isArray(body.starterPrompts)
              ? body.starterPrompts.filter((x): x is string => typeof x === "string")
              : undefined,
          }
        );
        if (!updated) {
          return Response.json({ detail: "Agent not found" }, { status: 404, headers: corsHeaders });
        }
        broadcastAgentChanged(project.path, updated.id, updated.workflowId);
        return Response.json({ success: true, agent: updated }, { headers: corsHeaders });
      } catch (err) {
        return Response.json(
          { detail: err instanceof Error ? err.message : String(err) },
          { status: 500, headers: corsHeaders }
        );
      }
    }
  }

  // 4. Durable Sessions Proxy: /api/projects/:name/company/sessions/* -> Agenta /api/sessions/*
  const sessionsPrefixMatch = pathname.match(
    /^\/api\/projects\/([^/]+)\/company\/sessions(\/.*)?$/
  );
  if (!sessionsPrefixMatch) {
    return null;
  }

  const projectName = decodeURIComponent(sessionsPrefixMatch[1]);
  const rawSub = sessionsPrefixMatch[2] || "/";
  const subPath = rawSub.replace(/\/+$/, "") || "/";

  let project: { name: string; path: string };
  try {
    project = await projectManager.getProject(projectName);
  } catch (err) {
    return Response.json(
      { detail: err instanceof Error ? err.message : "Project not found" },
      { status: 404, headers: corsHeaders }
    );
  }

  const buildSessionsOfflineResponse = (message: string): Response =>
    Response.json(
      {
        offline: true,
        detail: {
          code: "agenta_sessions_offline",
          message,
        },
      },
      { status: 503, headers: corsHeaders }
    );

  const isSseWatch =
    req.method === "GET" &&
    (subPath === "/watch" ||
      subPath === "/streams/watch" ||
      /^\/[^/]+\/events$/.test(subPath));

  const liveSessionsCtx = await resolveLiveAgentaContext(project.path, project.name);
  if (!liveSessionsCtx) {
    return buildSessionsOfflineResponse(
      "Agenta sessions service is not connected for this project."
    );
  }
  try {
    const forwardQuery = new URLSearchParams(url.searchParams);
    forwardQuery.set("project_id", liveSessionsCtx.projId);
    const targetSessionsUrl = `${liveSessionsCtx.apiUrl}/sessions${rawSub}?${forwardQuery.toString()}`;

    if (isSseWatch) {
      if (!agentaUpstreamCircuitBreaker.canAttempt(liveSessionsCtx.apiUrl)) {
        return buildSessionsOfflineResponse("Agenta sessions SSE stream is currently offline.");
      }
      let sseUpstream: Response;
      const connectController = new AbortController();
      const connectTimer = setTimeout(() => {
        connectController.abort(new Error("Agenta SSE connect timeout"));
      }, 5_000);
      const forwardClientAbort = () => {
        connectController.abort(req.signal?.reason);
      };
      req.signal?.addEventListener("abort", forwardClientAbort, { once: true });
      try {
        sseUpstream = await fetch(targetSessionsUrl, {
          method: "GET",
          headers: {
            Authorization: `ApiKey ${liveSessionsCtx.apiKey}`,
            Accept: "text/event-stream",
          },
          signal: connectController.signal,
        });
      } catch {
        clearTimeout(connectTimer);
        req.signal?.removeEventListener("abort", forwardClientAbort);
        agentaUpstreamCircuitBreaker.recordNetworkFailure(liveSessionsCtx.apiUrl);
        return buildSessionsOfflineResponse("Could not connect to Agenta sessions SSE stream.");
      }
      // Clear the connect-only timer immediately once response headers arrive so the open SSE
      // stream is NEVER aborted after 4-5s while still honoring client disconnect via req.signal!
      clearTimeout(connectTimer);
      agentaUpstreamCircuitBreaker.recordStatus(liveSessionsCtx.apiUrl, sseUpstream.status);
      if (!sseUpstream.ok || !sseUpstream.body) {
        if (isUpstreamGatewayFailureStatus(sseUpstream.status) || sseUpstream.status >= 500) {
          return buildSessionsOfflineResponse(
            `Agenta sessions SSE stream is offline (HTTP ${sseUpstream.status}).`
          );
        }
        return Response.json(
          { detail: `Agenta SSE stream returned HTTP ${sseUpstream.status}` },
          { status: sseUpstream.status, headers: corsHeaders }
        );
      }
      return relayUpstreamSse(
        req,
        sseUpstream.body,
        corsHeaders,
        subPath === "/watch" ? project.path : undefined
      );
    }

    const contentType = req.headers.get("content-type") || "";
    const upstreamHeaders: Record<string, string> = {
      Authorization: `ApiKey ${liveSessionsCtx.apiKey}`,
    };
    const idemKey = req.headers.get("idempotency-key")?.trim();
    if (idemKey) {
      upstreamHeaders["Idempotency-Key"] = idemKey;
    } else if (req.method === "POST") {
      upstreamHeaders["Idempotency-Key"] = `sess-${crypto.randomUUID()}`;
    }


    let forwardBody: ArrayBuffer | string | undefined;
    if (req.method !== "GET" && req.method !== "HEAD") {
      if (contentType.includes("multipart/form-data")) {
        upstreamHeaders["Content-Type"] = contentType;
        forwardBody = await req.arrayBuffer();
      } else {
        upstreamHeaders["Content-Type"] = "application/json";
        const rawText = await req.text();
        const respondMatch = subPath.match(/^\/interactions\/([^/]+)\/respond$/);
        if (respondMatch && rawText) {
          const parsed = toPlainObject(JSON.parse(rawText));
          const interactionId = decodeURIComponent(respondMatch[1]);
          const hasBatchAnswers = Array.isArray(parsed.answers) && parsed.answers.length > 0;
          if (hasBatchAnswers) {
            forwardBody = JSON.stringify({
              answers: parsed.answers,
              ...(typeof parsed.expected_execution_id === "string"
                ? { expected_execution_id: parsed.expected_execution_id }
                : {}),
              ...(typeof parsed.delivery === "string" ? { delivery: parsed.delivery } : {}),
            });
          } else {
            const answerPayload =
              parsed.answer !== undefined
                ? parsed.answer
                : parsed.resolution !== undefined
                ? parsed.resolution
                : {
                    approved: Boolean(parsed.approved),
                    ...(typeof parsed.tool_call_id === "string"
                      ? { tool_call_id: parsed.tool_call_id }
                      : {}),
                    ...(typeof parsed.message === "string" ? { message: parsed.message } : {}),
                  };
            forwardBody = JSON.stringify({
              interaction_id: interactionId,
              answer: answerPayload,
              ...(typeof parsed.expected_execution_id === "string"
                ? { expected_execution_id: parsed.expected_execution_id }
                : {}),
              ...(typeof parsed.delivery === "string" ? { delivery: parsed.delivery } : {}),
            });
          }
        } else {
          forwardBody = rawText || "{}";
        }
      }
    }

    const upstream = await fetch(targetSessionsUrl, {
      method: req.method,
      headers: upstreamHeaders,
      body: forwardBody,
      signal: req.signal,
    });

    if (upstream.status === 204) {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    agentaUpstreamCircuitBreaker.recordStatus(liveSessionsCtx.apiUrl, upstream.status);
    if (isUpstreamGatewayFailureStatus(upstream.status)) {
      return buildSessionsOfflineResponse(
        `Agenta sessions service is offline (HTTP ${upstream.status}).`
      );
    }
    const respType = upstream.headers.get("content-type") || "";
    if (!respType.includes("application/json")) {
      const outHeaders = new Headers(upstream.headers);
      for (const [k, v] of Object.entries(corsHeaders)) {
        outHeaders.set(k, v);
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    }

    const jsonData = toPlainObject(await upstream.json().catch(() => ({})));

    if (subPath === "/query" && Array.isArray(jsonData.sessions)) {
      jsonData.sessions = enrichSessionRowsWithAgentIds(
        jsonData.sessions,
        liveSessionsCtx.agents
      );
    } else if (subPath === "/streams/query" && Array.isArray(jsonData.streams)) {
      jsonData.streams = enrichSessionRowsWithAgentIds(
        jsonData.streams,
        liveSessionsCtx.agents
      );
    }

    // Rewrite attachment download URL so browser fetches through `:8000`
    if (subPath === "/attachments" && req.method === "POST" && asPlainObject(jsonData.attachment)) {
      const att = asPlainObject(jsonData.attachment)!;
      const attId = att.attachment_id || att.id;
      const sessId = att.session_id || url.searchParams.get("session_id") || "";
      if (typeof attId === "string") {
        jsonData.attachment = {
          ...att,
          attachment_id: attId,
          url: `/api/projects/${encodeURIComponent(
            project.name
          )}/company/sessions/attachments/${encodeURIComponent(
            attId
          )}/content?session_id=${encodeURIComponent(String(sessId))}`,
        };
      }
    }

    return Response.json(jsonData, {
      status: upstream.status,
      headers: corsHeaders,
    });
  } catch (err) {
    agentaUpstreamCircuitBreaker.recordNetworkFailure(liveSessionsCtx.apiUrl);
    return buildSessionsOfflineResponse(
      err instanceof Error ? err.message : String(err)
    );
  }
}
