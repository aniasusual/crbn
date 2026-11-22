import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import type { ModelsService } from "../models-service";
import type { ProjectManager } from "../project-manager";
import { companyService, type CompanyAgentSummary } from "./company-service";
import { agentaProvisioner } from "./agenta-provisioner";
import { ensureProjectCrbnGatewaySynced } from "./crbn-gateway-sync";
import { primaryDashboardForAgentId } from "./dashboard-schema";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MOCK_TEST_PROJECT_ID = "00000000-0000-0000-0000-000000000001";
const DEFAULT_AGENTA_AUTH_KEY =
  process.env.AGENTA_AUTH_KEY ||
  "6755f8222e0a982a6a1d1d129529abcdab5ac5c45c1dc11fe32e6be52c71fb33";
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

function broadcastAgentChanged(projectPath: string, agentId: string, workflowId?: string): void {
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
    };
    const projId = typeof raw.agentaProjectId === "string" ? raw.agentaProjectId.trim() : "";
    const apiKey =
      (typeof raw.agentaApiKey === "string" && raw.agentaApiKey.trim()) ||
      process.env.AGENTA_AUTH_KEY ||
      "";
    if (!projId || !UUID_RE.test(projId) || projId === MOCK_TEST_PROJECT_ID || !apiKey) {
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
    };
  } catch {
    return null;
  }
}

export async function resolveLiveAgentaContext(
  projectPath: string,
  projectName?: string
): Promise<LiveAgentaProjectContext | null> {
  if (process.env.NODE_ENV === "test" || process.env.BUN_ENV === "test") {
    return null;
  }
  const existing = await readCompanyContextFromDisk(projectPath);
  if (existing) return existing;

  const inferredName = projectName?.trim() || path.basename(projectPath);
  if (!inferredName) return null;

  try {
    await companyService.initializeCompany(projectPath, inferredName, {});
    let provisioned = await readCompanyContextFromDisk(projectPath);
    if (!provisioned) {
      await companyService.ensureCompanyProvisioned(projectPath, inferredName);
      provisioned = await readCompanyContextFromDisk(projectPath);
    }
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
  projectName?: string
): Promise<{ apiUrl: string; authHeader?: string }> {
  const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
  if (process.env.NODE_ENV === "test" || process.env.BUN_ENV === "test") {
    return { apiUrl };
  }

  if (projectPath) {
    const diskCtx = await readCompanyContextFromDisk(projectPath);
    if (diskCtx?.apiKey) {
      return { apiUrl: diskCtx.apiUrl, authHeader: `ApiKey ${diskCtx.apiKey}` };
    }
    // Kick off single-flight Company provisioning in the background without blocking catalog load
    void resolveLiveAgentaContext(projectPath, projectName);
  }

  if (cachedCatalogAuthHeader && cachedCatalogAuthHeader.expiresAt > Date.now()) {
    return { apiUrl, authHeader: cachedCatalogAuthHeader.authHeader };
  }

  try {
    const tenant = await agentaProvisioner.resolveActiveTenant();
    if (tenant?.accessToken) {
      const authHeader = `Bearer ${tenant.accessToken}`;
      cachedCatalogAuthHeader = { expiresAt: Date.now() + 300_000, authHeader };
      return { apiUrl, authHeader };
    }
    if (tenant?.userId) {
      let targetProjId = tenant.projects?.find((p) => Boolean(p.project_id))?.project_id;
      if (!targetProjId && tenant.orgId) {
        const createRes = await fetch(`${apiUrl}/admin/simple/accounts/projects/`, {
          method: "POST",
          headers: {
            Authorization: `Access ${DEFAULT_AGENTA_AUTH_KEY}`,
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
            Authorization: `Access ${DEFAULT_AGENTA_AUTH_KEY}`,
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
  if (process.env.NODE_ENV === "test" || process.env.BUN_ENV === "test") {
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

function applyRealAgentaBuildKitOverlay(
  agentParams: Record<string, unknown>,
  overlay: Record<string, unknown> | null,
  buildKitUiState: Record<string, unknown> | null
): Record<string, unknown> {
  const enabled = buildKitUiState ? buildKitUiState.enabled !== false : true;
  const cleanAgent = { ...agentParams };
  delete cleanAgent.build_kit;
  if (!enabled || !overlay) return cleanAgent;

  const disabledSet = new Set<string>(
    Array.isArray(buildKitUiState?.disabledOps)
      ? buildKitUiState.disabledOps.filter((x): x is string => typeof x === "string")
      : []
  );
  const overrides = toPlainObject(buildKitUiState?.permissionOverrides);

  const overlayTools = (Array.isArray(overlay.tools) ? overlay.tools : [])
    .filter((entry) => {
      const rec = asPlainObject(entry);
      if (!rec) return false;
      if (rec.type === "platform" && typeof rec.op === "string" && disabledSet.has(rec.op)) {
        return false;
      }
      const emb = embedWorkflowSlug(rec);
      if (emb && disabledSet.has(emb)) return false;
      return true;
    })
    .map((entry) => {
      const rec = asPlainObject(entry);
      if (
        rec &&
        rec.type === "platform" &&
        typeof rec.op === "string" &&
        (overrides[rec.op] === "allow" || overrides[rec.op] === "ask")
      ) {
        return { ...rec, permission: overrides[rec.op] };
      }
      return entry;
    });

  const baseTools = Array.isArray(cleanAgent.tools) ? cleanAgent.tools : [];
  const baseSkills = Array.isArray(cleanAgent.skills) ? cleanAgent.skills : [];
  const overlaySkills = Array.isArray(overlay.skills) ? overlay.skills : [];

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
      const liveCtx = await resolveLiveAgentaContext(project.path, project.name);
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
      const matchedAgent = liveCtx.agents.find(
        (a) =>
          a.id === queryAgentId ||
          a.workflowId === queryAppId ||
          a.workflowId === appRefObj.id ||
          a.slug === queryAgentId
      );
      const workflowId =
        (UUID_RE.test(queryAppId) ? queryAppId : "") ||
        (typeof appRefObj.id === "string" && UUID_RE.test(appRefObj.id) ? appRefObj.id : "") ||
        (matchedAgent?.workflowId && UUID_RE.test(matchedAgent.workflowId)
          ? matchedAgent.workflowId
          : "");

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

      const [gatewaySync, slugByKind, overlay] = await Promise.all([
        ensureProjectCrbnGatewaySynced({
          projectPath: project.path,
          projectName: project.name,
          modelsService,
        }),
        ensureAgentaVaultSecretsSynced(liveCtx, modelsService),
        fetchAgentaBuildKitOverlay(liveCtx),
      ]);
      companyService.scheduleContextSync(project.path, project.name, undefined, 100);

      const dataObj = toPlainObject(requestBody.data);
      const paramsObj = toPlainObject(dataObj.parameters);
      const rawAgentObj = toPlainObject(paramsObj.agent);
      const rawBuildKit = asPlainObject(rawAgentObj.build_kit);
      const rawLlmObj = toPlainObject(rawAgentObj.llm);
      const effectiveOutboundLlm = gatewaySync.llm
        ? { ...rawLlmObj, ...gatewaySync.llm }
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
      const rawToolsArr = Array.isArray(rawAgentObj.tools) ? rawAgentObj.tools : [];
      const mappedTools = rawToolsArr.flatMap((t) => {
        const rec = asPlainObject(t);
        if (!rec) return [];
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
      const mappedMcps = (Array.isArray(rawAgentObj.mcps) ? rawAgentObj.mcps : []).filter((m) => {
        if (!validMcpSlugs) return true;
        const conn = asPlainObject(asPlainObject(m)?.connection);
        return typeof conn?.slug === "string" && validMcpSlugs.has(conn.slug);
      });

      const normalizedAgent = applyRealAgentaBuildKitOverlay(
        {
          ...rawAgentObj,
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
          sandbox: {
            ...toPlainObject(rawAgentObj.sandbox),
            kind:
              asPlainObject(rawAgentObj.sandbox)?.kind === "daytona" ? "daytona" : "local",
          },
        },
        overlay,
        rawBuildKit
      );

      // Strip any `workflow*` or `evaluator*` reference keys so Agenta's continuation
      // dispatcher sees strictly the `application` reference family.
      const normalizedReferences: Record<string, unknown> = {
        application: { id: workflowId },
      };
      if (asPlainObject(refsObj.application_variant)) {
        normalizedReferences.application_variant = refsObj.application_variant;
      }
      if (asPlainObject(refsObj.application_revision)) {
        normalizedReferences.application_revision = refsObj.application_revision;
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

      const upstreamRes = await fetch(invokeUrl, {
        method: "POST",
        headers: forwardHeaders,
        body: JSON.stringify(outboundInvokeBody),
        signal: req.signal,
      }).catch((err) => {
        throw new Error(
          `Could not reach Agenta agent runner: ${err instanceof Error ? err.message : String(err)}`
        );
      });

      const outHeaders = new Headers(upstreamRes.headers);
      for (const [k, v] of Object.entries(corsHeaders)) {
        outHeaders.set(k, v);
      }

      const activeAgentKey = matchedAgent?.id || queryAgentId || "ops";
      const ownedDashboardDept = primaryDashboardForAgentId(activeAgentKey);

      if (!upstreamRes.ok || !upstreamRes.body) {
        return new Response(upstreamRes.body, {
          status: upstreamRes.status,
          headers: outHeaders,
        });
      }

      companyService.emitAgentStatus(project.name, activeAgentKey, "running");
      const monitoredStream = upstreamRes.body.pipeThrough(
        new TransformStream({
          flush() {
            companyService.emitAgentStatus(project.name, activeAgentKey, "idle");
            if (ownedDashboardDept) {
              void companyService.refreshAndBroadcastDashboard(
                project.path,
                project.name,
                ownedDashboardDept
              );
            }
          },
        })
      );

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

  const liveSessionsCtx = await resolveLiveAgentaContext(project.path, project.name);
  if (!liveSessionsCtx) {
    if (subPath === "/query" && req.method === "POST") {
      return Response.json({ count: 0, sessions: [] }, { headers: corsHeaders });
    }
    if (subPath === "/streams/query" && req.method === "POST") {
      return Response.json({ count: 0, streams: [] }, { headers: corsHeaders });
    }
    if (subPath === "/watch" && req.method === "GET") {
      const encoder = new TextEncoder();
      let closed = false;
      const localStream = new ReadableStream<Uint8Array>({
        start(controller) {
          const sendRaw = (frame: string) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(frame));
            } catch {}
          };
          const unsub = subscribeLocalProjectWatch(project.path, sendRaw);
          const hb = setInterval(() => sendRaw(": heartbeat\n\n"), 5_000);
          const teardown = () => {
            if (closed) return;
            closed = true;
            clearInterval(hb);
            unsub();
            try {
              controller.close();
            } catch {}
          };
          req.signal?.addEventListener("abort", teardown, { once: true });
        },
      });
      return new Response(localStream, {
        status: 200,
        headers: {
          ...corsHeaders,
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      });
    }
    return Response.json(
      {
        detail: {
          code: "agenta_unavailable",
          message: "Agenta sessions service is not connected for this project.",
        },
      },
      { status: 503, headers: corsHeaders }
    );
  }

  try {
    const forwardQuery = new URLSearchParams(url.searchParams);
    forwardQuery.set("project_id", liveSessionsCtx.projId);
    const targetSessionsUrl = `${liveSessionsCtx.apiUrl}/sessions${rawSub}?${forwardQuery.toString()}`;

    const isSseWatch =
      req.method === "GET" &&
      (subPath === "/watch" ||
        subPath === "/streams/watch" ||
        /^\/[^/]+\/events$/.test(subPath));

    if (isSseWatch) {
      const sseUpstream = await fetch(targetSessionsUrl, {
        method: "GET",
        headers: {
          Authorization: `ApiKey ${liveSessionsCtx.apiKey}`,
          Accept: "text/event-stream",
        },
        signal: req.signal,
      });
      if (!sseUpstream.ok || !sseUpstream.body) {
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
          });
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

    // Enrich `/query` and `/streams/query` with `agent_id` & `workflow_id` mapped from Agenta `references`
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
    return Response.json(
      { detail: err instanceof Error ? err.message : String(err) },
      { status: 502, headers: corsHeaders }
    );
  }
}
