import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as yaml from "yaml";
import {
  AuthStorage,
  REMOTE_REFRESH_SENTINEL,
  type AuthCredential,
} from "../../pi-harness/packages/ai/src/auth-storage";
import { AuthBrokerRefresher } from "../../pi-harness/packages/ai/src/auth-broker/refresher";
import {
  createAuthGatewayRouter,
  timingSafeEqual,
  type AuthGatewayRouter,
  type ModelResolveOptions,
} from "../../pi-harness/packages/ai/src/auth-gateway/index";
import type { Api, FetchImpl, Model } from "../../pi-harness/packages/ai/src/types";
import { Effort } from "../../pi-harness/packages/catalog/src/effort";
import { clampThinkingLevelForModel } from "../../pi-harness/packages/catalog/src/model-thinking";
import { ModelRegistry } from "../../pi-harness/packages/coding-agent/src/index";

export interface SyncedCredentialItem {
  provider: string;
  credential: AuthCredential;
}

export interface TenantSyncInput {
  credentials: SyncedCredentialItem[];
  customProviders?: Record<string, Record<string, unknown>>;
  replaceProviders?: string[];
  defaultReasoningEffort?: string | null;
}

export interface TenantSyncResult {
  tenantId: string;
  bearerToken: string;
  availableModels: string[];
  authenticatedProviders: string[];
  refreshedOAuth: SyncedCredentialItem[];
  defaultReasoningEffort: string | null;
}

interface TenantMetaFile {
  tenantId: string;
  bearerToken: string;
  tokenSha256: string;
  defaultReasoningEffort?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TenantRuntime {
  readonly tenantId: string;
  readonly tenantDir: string;
  readonly bearerToken: string;
  readonly tokenSha256: string;
  defaultReasoningEffort: string | null;
  readonly storage: AuthStorage;
  readonly registry: ModelRegistry;
  readonly refresher: AuthBrokerRefresher;
  readonly router: AuthGatewayRouter;
  close(): void;
}
const TOKEN_ENCODER = new TextEncoder();

export function sanitizeTenantId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 80);
  return cleaned || "default";
}

/**
 * Dynamic, zero-hardcode model resolver shared by standalone `crbn-gateway` and
 * in-process `/api/llm-proxy/v1`.
 *
 * Resolution priority:
 * 1. Exact `<provider>/<id>` or `canonical_id` match in `registry.getAvailable()`.
 * 2. When the incoming ID has no `/` (for example, Agenta's Pi runner strips a leading
 *    `openai/` prefix on OpenAI-compatible custom connections), prefer `openai/<id>`
 *    when `openai` has concrete auth so an OpenAI selection never collides with a
 *    same-named bare ID on another provider.
 * 3. Exact bare `id` match in `registry.getAvailable()`.
 * 4. Stripped `<id>` match if caller sent an alias prefix.
 */
const GEMINI_NO_MINIMAL_RE = /^(?:models\/)?gemini-(?:[4-9]|\d{2,}|3\.(?:[7-9]|\d{2,}))(?:\b|-)/i;

const KNOWN_EFFORTS: Record<string, true> = {
  [Effort.Minimal]: true,
  [Effort.Low]: true,
  [Effort.Medium]: true,
  [Effort.High]: true,
  [Effort.XHigh]: true,
  [Effort.Max]: true,
};

/**
 * Ensures dynamically discovered Gemini 3.7+ / Gemini 4+ `google-level` models never retain
 * `Effort.Minimal` (which Google's Gemini API rejects with HTTP 400 `Thinking level MINIMAL is
 * not supported for this model` before static KDL census updates land).
 */
export function sanitizeResolvedGatewayModel<T extends {
  id: string;
  reasoning?: boolean;
  thinking?: {
    mode?: string;
    efforts: readonly Effort[];
    defaultLevel?: Effort;
    requiresEffort?: boolean;
    suppressWhenOff?: boolean;
    unverified?: boolean;
  };
}>(model: T): T {
  if (
    model.thinking?.mode === "google-level" &&
    GEMINI_NO_MINIMAL_RE.test(model.id) &&
    (model.thinking.efforts.includes(Effort.Minimal) || model.thinking.suppressWhenOff)
  ) {
    const filtered = model.thinking.efforts.filter((e) => e !== Effort.Minimal);
    const efforts =
      filtered.length > 0 ? filtered : [Effort.Low, Effort.Medium, Effort.High];
    const middleEffort = efforts[Math.floor(efforts.length / 2)] ?? efforts[0];
    const defaultLevel =
      model.thinking.defaultLevel && model.thinking.defaultLevel !== Effort.Minimal
        ? model.thinking.defaultLevel
        : middleEffort;
    return {
      ...model,
      thinking: {
        ...model.thinking,
        efforts,
        defaultLevel,
        suppressWhenOff: false,
      },
    };
  }
  return model;
}

export interface DerivedModelThinkingMeta {
  supportsThinking: boolean;
  requiresEffort: boolean;
  thinkingEfforts: string[];
  defaultEffort: string | null;
}

/**
 * Derives the exact dynamic reasoning-effort options supported by a model from its `pi-harness`
 * metadata — zero hardcoded effort defaults.
 */
export function deriveModelThinkingMetadata(rawModel: {
  id: string;
  reasoning?: boolean;
  thinking?: {
    mode?: string;
    efforts: readonly Effort[];
    defaultLevel?: Effort;
    requiresEffort?: boolean;
    suppressWhenOff?: boolean;
    unverified?: boolean;
  };
}): DerivedModelThinkingMeta {
  const model = sanitizeResolvedGatewayModel(rawModel);
  const supportsThinking = Boolean(model.reasoning);
  const rawEfforts: string[] =
    supportsThinking && Array.isArray(model.thinking?.efforts) && model.thinking.efforts.length > 0
      ? [...model.thinking.efforts]
      : [];

  if (!supportsThinking || rawEfforts.length === 0) {
    return {
      supportsThinking,
      requiresEffort: false,
      thinkingEfforts: [],
      defaultEffort: null,
    };
  }

  const requiresEffort = Boolean(model.thinking?.requiresEffort);
  const thinkingEfforts = requiresEffort ? rawEfforts : ["off", ...rawEfforts];
  const middleEffort = rawEfforts[Math.floor(rawEfforts.length / 2)] ?? rawEfforts[0] ?? null;
  const defaultEffort = model.thinking?.unverified
    ? null
    : model.thinking?.defaultLevel && rawEfforts.includes(model.thinking.defaultLevel)
    ? model.thinking.defaultLevel
    : middleEffort;

  return {
    supportsThinking,
    requiresEffort,
    thinkingEfforts,
    defaultEffort,
  };
}

/**
 * Resolves the OpenAI-wire `reasoning_effort` value for `model` given the user's configured
 * CRBN reasoning effort (`configuredEffort`), clamping cleanly to the model's supported ladder.
 */
export function resolveWireReasoningEffortForModel(
  model: Model<Api>,
  configuredEffort?: string | null
): string | undefined {
  const meta = deriveModelThinkingMetadata(model);
  if (!meta.supportsThinking || meta.thinkingEfforts.length === 0) return undefined;

  const clean = (configuredEffort || "").trim().toLowerCase();
  if (clean === "off" || clean === "none") {
    if (!meta.requiresEffort) return "none";
    return meta.defaultEffort ?? undefined;
  }

  if (KNOWN_EFFORTS[clean]) {
    const clamped = clampThinkingLevelForModel(model, clean as Effort);
    return clamped ?? meta.defaultEffort ?? undefined;
  }

  // Respect `thinking.unverified` (custom OpenAI-compatible gateways): omit effort unless user explicitly chose one
  if (model.thinking?.unverified) return undefined;

  return meta.defaultEffort ?? undefined;
}

/**
 * Applies the user's configured CRBN reasoning effort (or the model's own catalog default when
 * unset) onto inbound `/v1/chat/completions` requests that omit `reasoning_effort`.
 */
export async function prepareStudioParityGatewayRequest(
  req: Request,
  registry: ModelRegistry,
  configuredEffort?: string | null
): Promise<Request> {
  if (req.method !== "POST") return req;
  const url = new URL(req.url);
  if (url.pathname !== "/v1/chat/completions") return req;

  let rawText: string;
  try {
    rawText = await req.text();
  } catch {
    return req;
  }
  if (!rawText) return req;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return new Request(req.url, {
      method: req.method,
      headers: req.headers,
      body: rawText,
      signal: req.signal,
    });
  }

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const hasExplicitReasoning =
      "reasoning_effort" in parsed && parsed.reasoning_effort !== undefined;
    const rawModelField = "model" in parsed ? parsed.model : undefined;
    if (!hasExplicitReasoning && typeof rawModelField === "string") {
      const resolved = resolveDynamicRegistryModel(registry, rawModelField);
      if (resolved) {
        const targetEffort = resolveWireReasoningEffortForModel(resolved, configuredEffort);
        if (targetEffort) {
          const updatedBody = { ...parsed, reasoning_effort: targetEffort };
          return new Request(req.url, {
            method: req.method,
            headers: req.headers,
            body: JSON.stringify(updatedBody),
            signal: req.signal,
          });
        }
      }
    }
  }

  return new Request(req.url, {
    method: req.method,
    headers: req.headers,
    body: rawText,
    signal: req.signal,
  });
}

export function resolveDynamicRegistryModel(
  registry: ModelRegistry,
  modelId: string,
  options?: ModelResolveOptions
): Model<Api> | undefined {
  const clean = (modelId || "").trim();
  if (!clean) return undefined;

  const available = registry.getAvailable("all");
  const accepts = (m: Model<Api>): boolean => !options?.accepts || options.accepts(m);

  // 1. Exact provider/id match (also normalizing legacy Agenta `gemini/<id>` to `google/<id>`)
  const normalizedClean = clean.startsWith("gemini/")
    ? `google/${clean.slice("gemini/".length)}`
    : clean;
  const exactProviderId = available.find((m) => {
    const canonical =
      "canonical_id" in m && typeof m.canonical_id === "string" ? m.canonical_id : undefined;
    const full = `${m.provider}/${m.id}`;
    return (
      (full === clean || full === normalizedClean || canonical === clean || canonical === normalizedClean) &&
      accepts(m)
    );
  });
  if (exactProviderId) return sanitizeResolvedGatewayModel(exactProviderId);

  // 2. Bare model ID handling (Agenta's pi-model-config strips `openai/` when provider === `openai`)
  if (!clean.includes("/")) {
    const openAiExact = available.find(
      (m) => m.provider === "openai" && m.id === clean && accepts(m)
    );
    if (openAiExact) return sanitizeResolvedGatewayModel(openAiExact);

    const bareMatch = available.find((m) => m.id === clean && accepts(m));
    if (bareMatch) return sanitizeResolvedGatewayModel(bareMatch);
    return undefined;
  }

  // 3. Prefix-stripped fallback only when explicit `<provider>/<id>` was wrapped by a gateway slug
  const slashIdx = clean.indexOf("/");
  const prefix = clean.slice(0, slashIdx);
  const rest = clean.slice(slashIdx + 1);

  // If the prefix itself is a known provider in registry (e.g. unauthenticated), do NOT cross-route
  const knownProviderIds = new Set(registry.getAll("all").map((m) => m.provider));
  if (knownProviderIds.has(prefix)) {
    return undefined;
  }

  // Otherwise `prefix` may be an external connection slug (`<slug>/<provider>/<id>` or `<slug>/<id>`)
  const nestedExact = available.find(
    (m) => (`${m.provider}/${m.id}` === rest || m.id === rest) && accepts(m)
  );
  return nestedExact ? sanitizeResolvedGatewayModel(nestedExact) : undefined;
}

export interface TenantGatewayManagerOptions {
  dataDir?: string;
  refreshIntervalMs?: number;
  enableRefresher?: boolean;
  fetch?: FetchImpl;
}

export class TenantGatewayManager {
  readonly dataDir: string;
  private readonly tenants = new Map<string, Promise<TenantRuntime>>();
  private readonly resolvedTenants = new Map<string, TenantRuntime>();
  private readonly refreshIntervalMs: number;
  private readonly enableRefresher: boolean;
  private readonly fetchImpl: FetchImpl;

  constructor(options: TenantGatewayManagerOptions = {}) {
    this.dataDir =
      options.dataDir ||
      process.env.CRBN_GATEWAY_DATA_DIR ||
      path.join(os.homedir(), ".80degrees", "gateway-data");
    this.refreshIntervalMs = options.refreshIntervalMs ?? 60_000;
    this.enableRefresher = options.enableRefresher ?? true;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
  }

  async initExistingTenants(): Promise<void> {
    const tenantsRoot = path.join(this.dataDir, "tenants");
    if (!fsSync.existsSync(tenantsRoot)) return;
    const entries = await fs.readdir(tenantsRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await this.getOrCreateTenant(entry.name).catch(() => {});
      }
    }
  }

  async getOrCreateTenant(rawTenantId: string): Promise<TenantRuntime> {
    const tenantId = sanitizeTenantId(rawTenantId);
    const existing = this.tenants.get(tenantId);
    if (existing) return existing;

    const creation = this.#createTenantRuntime(tenantId);
    this.tenants.set(tenantId, creation);
    try {
      const runtime = await creation;
      this.resolvedTenants.set(tenantId, runtime);
      return runtime;
    } catch (err) {
      this.tenants.delete(tenantId);
      throw err;
    }
  }

  async #createTenantRuntime(tenantId: string): Promise<TenantRuntime> {
    const tenantDir = path.join(this.dataDir, "tenants", tenantId);
    await fs.mkdir(tenantDir, { recursive: true });

    const metaPath = path.join(tenantDir, "meta.json");
    let meta: TenantMetaFile | null = null;
    if (fsSync.existsSync(metaPath)) {
      try {
        meta = JSON.parse(await fs.readFile(metaPath, "utf-8")) as TenantMetaFile;
      } catch {
        meta = null;
      }
    }

    if (!meta?.bearerToken || !meta?.tokenSha256) {
      const bearerToken = `crbngw_${crypto.randomBytes(32).toString("hex")}`;
      const now = new Date().toISOString();
      meta = {
        tenantId,
        bearerToken,
        tokenSha256: crypto.createHash("sha256").update(bearerToken).digest("hex"),
        createdAt: now,
        updatedAt: now,
      };
      await fs.writeFile(metaPath, JSON.stringify(meta, null, 2), { mode: 0o600 });
    }

    const dbPath = path.join(tenantDir, "agent.db");
    const modelsPath = path.join(tenantDir, "models.yml");
    const cacheDbPath = path.join(tenantDir, "model-cache.db");

    if (!fsSync.existsSync(modelsPath)) {
      await fs.writeFile(modelsPath, yaml.stringify({ providers: {} }), "utf-8");
    }

    // Bun's global `typeof fetch` carries a required `.preconnect` helper omitted by injectable test `FetchImpl`s
    const bunCompatibleFetch = this.fetchImpl as unknown as typeof fetch;
    const storage = await AuthStorage.create(dbPath, {
      usageFetch: bunCompatibleFetch,
    });
    await storage.credentials.reload();

    const registry = new ModelRegistry(storage, modelsPath, {
      cacheDbPath,
      fetch: bunCompatibleFetch,
    });
    await registry.refresh("offline");

    const refresher = new AuthBrokerRefresher({
      storage,
      refreshIntervalMs: this.refreshIntervalMs,
    });
    if (this.enableRefresher) {
      refresher.start();
    }

    const router = createAuthGatewayRouter({
      storage,
      fetch: this.fetchImpl,
      resolveModel: (modelId, options) => resolveDynamicRegistryModel(registry, modelId, options),
      listModels: () => registry.getAvailable("all"),
    });

    const runtime: TenantRuntime = {
      tenantId,
      tenantDir,
      bearerToken: meta.bearerToken,
      tokenSha256: meta.tokenSha256,
      defaultReasoningEffort: meta.defaultReasoningEffort ?? null,
      storage,
      registry,
      refresher,
      router,
      close: () => {
        refresher.stop();
        storage.close();
      },
    };
    return runtime;
  }

  /**
   * Constant-time lookup of a tenant runtime by its presented bearer token.
   */
  findTenantByBearer(presentedToken: string | undefined): TenantRuntime | undefined {
    if (!presentedToken) return undefined;
    const digestBytes = TOKEN_ENCODER.encode(
      crypto.createHash("sha256").update(presentedToken).digest("hex")
    );
    let matched: TenantRuntime | undefined;
    for (const runtime of this.resolvedTenants.values()) {
      const expectedBytes = TOKEN_ENCODER.encode(runtime.tokenSha256);
      if (timingSafeEqual(digestBytes, expectedBytes)) {
        matched = runtime;
      }
    }
    return matched;
  }

  async syncTenant(rawTenantId: string, input: TenantSyncInput): Promise<TenantSyncResult> {
    const runtime = await this.getOrCreateTenant(rawTenantId);
    const { storage, registry, tenantDir } = runtime;
    await storage.credentials.reload();

    const existingRows = storage.credentials.list();
    const refreshedOAuth: SyncedCredentialItem[] = [];

    // Optional targeted removal when user explicitly logged out / deleted a provider in CRBN
    if (Array.isArray(input.replaceProviders)) {
      const incomingProviders = new Set(input.credentials.map((c) => c.provider));
      for (const prov of input.replaceProviders) {
        if (!incomingProviders.has(prov)) {
          await storage.credentials.remove(prov).catch(() => {});
          try {
            storage.keys.removeRuntime(prov);
          } catch {}
        }
      }
    }

    for (const item of input.credentials || []) {
      const provider = item?.provider?.trim();
      const cred = item?.credential;
      if (!provider || !cred || typeof cred !== "object") continue;

      if (cred.type === "api_key") {
        if (typeof cred.key === "string" && cred.key.trim()) {
          await storage.credentials.set(provider, {
            type: "api_key",
            key: cred.key.trim(),
            source: "login",
          });
          storage.keys.setRuntime(provider, cred.key.trim());
        }
        continue;
      }

      if (cred.type === "oauth") {
        // Never overwrite a real refresh token with a broker's `__remote__` sentinel
        const existingOAuth = existingRows.find(
          (r) =>
            r.provider === provider &&
            r.credential.type === "oauth" &&
            (r.credential.accountId ?? "") === (cred.accountId ?? "") &&
            (r.credential.email ?? "") === (cred.email ?? "")
        );

        if (cred.refresh === REMOTE_REFRESH_SENTINEL && existingOAuth?.credential.type === "oauth") {
          refreshedOAuth.push({ provider, credential: existingOAuth.credential });
          continue;
        }

        // If gateway refreshed this OAuth credential more recently overnight, keep the fresher one
        // and return it so the laptop stays in sync instead of clobbering rotated refresh tokens.
        if (
          existingOAuth?.credential.type === "oauth" &&
          typeof existingOAuth.credential.expires === "number" &&
          typeof cred.expires === "number" &&
          existingOAuth.credential.expires > cred.expires
        ) {
          refreshedOAuth.push({ provider, credential: existingOAuth.credential });
          continue;
        }

        if (cred.refresh && cred.refresh !== REMOTE_REFRESH_SENTINEL) {
          await storage.credentials.set(provider, cred);
        }
      }
    }

    if (input.customProviders && typeof input.customProviders === "object") {
      const modelsPath = path.join(tenantDir, "models.yml");
      let existingProviders: Record<string, Record<string, unknown>> = {};
      try {
        const parsed = yaml.parse(await fs.readFile(modelsPath, "utf-8")) as {
          providers?: Record<string, Record<string, unknown>>;
        } | null;
        if (parsed?.providers && typeof parsed.providers === "object") {
          existingProviders = { ...parsed.providers };
        }
      } catch {}
      for (const removed of input.replaceProviders || []) {
        delete existingProviders[removed];
      }
      const sanitizedProviders: Record<string, Record<string, unknown>> = {
        ...existingProviders,
      };
      for (const [provId, cfg] of Object.entries(input.customProviders)) {
        if (!cfg || typeof cfg !== "object") continue;
        const clone = { ...cfg };
        if (
          clone.discovery &&
          typeof clone.discovery === "object" &&
          "type" in clone.discovery &&
          clone.discovery.type === "none"
        ) {
          delete clone.discovery;
        }
        sanitizedProviders[provId] = clone;
      }
      await fs.writeFile(
        modelsPath,
        yaml.stringify({ providers: sanitizedProviders }),
        "utf-8"
      );
      const futureSec = Date.now() / 1000 + 1;
      await fs.utimes(modelsPath, futureSec, futureSec).catch(() => {});
      for (const [provId, cfg] of Object.entries(sanitizedProviders)) {
        if (cfg && typeof cfg.apiKey === "string" && cfg.apiKey.trim()) {
          await storage.credentials.set(provId, {
            type: "api_key",
            key: cfg.apiKey.trim(),
            source: "login",
          });
          storage.keys.setRuntime(provId, cfg.apiKey.trim());
        }
      }
    }

    await storage.credentials.reload();
    await registry.refresh("offline");

    // Refresh any custom discoverable providers configured in models.yml
    const discoverable = registry.getDiscoverableProviders();
    if (discoverable.length > 0) {
      await registry.refreshDiscoverableProviders(discoverable, "online").catch(() => {});
    }

    if (input.defaultReasoningEffort !== undefined) {
      const nextEffort =
        typeof input.defaultReasoningEffort === "string" && input.defaultReasoningEffort.trim()
          ? input.defaultReasoningEffort.trim().toLowerCase()
          : null;
      runtime.defaultReasoningEffort = nextEffort;
      const metaPath = path.join(tenantDir, "meta.json");
      try {
        const existingMeta = JSON.parse(await fs.readFile(metaPath, "utf-8")) as TenantMetaFile;
        await fs.writeFile(
          metaPath,
          JSON.stringify(
            {
              ...existingMeta,
              defaultReasoningEffort: nextEffort,
              updatedAt: new Date().toISOString(),
            },
            null,
            2
          ),
          { mode: 0o600 }
        );
      } catch {}
    }

    const available = registry.getAvailable("chat");
    const availableModels = Array.from(new Set(available.map((m) => `${m.provider}/${m.id}`)));
    const authenticatedProviders = Array.from(new Set(available.map((m) => m.provider)));

    return {
      tenantId: runtime.tenantId,
      bearerToken: runtime.bearerToken,
      availableModels,
      authenticatedProviders,
      refreshedOAuth,
      defaultReasoningEffort: runtime.defaultReasoningEffort,
    };
  }

  listTenantSummaries(): Array<{
    tenantId: string;
    authenticatedProviders: string[];
    availableModelCount: number;
  }> {
    return Array.from(this.resolvedTenants.values()).map((rt) => {
      const avail = rt.registry.getAvailable("chat");
      return {
        tenantId: rt.tenantId,
        authenticatedProviders: Array.from(new Set(avail.map((m) => m.provider))),
        availableModelCount: avail.length,
      };
    });
  }

  async deleteTenant(rawTenantId: string): Promise<boolean> {
    const tenantId = sanitizeTenantId(rawTenantId);
    const inflight = this.tenants.get(tenantId);
    if (inflight) {
      const rt = await inflight.catch(() => null);
      try {
        rt?.close();
      } catch {}
    } else {
      const existing = this.resolvedTenants.get(tenantId);
      try {
        existing?.close();
      } catch {}
    }
    this.resolvedTenants.delete(tenantId);
    this.tenants.delete(tenantId);
    const tenantDir = path.join(this.dataDir, "tenants", tenantId);
    if (fsSync.existsSync(tenantDir)) {
      await fs.rm(tenantDir, { recursive: true, force: true }).catch(() => {});
      return true;
    }
    return Boolean(inflight);
  }

  closeAll(): void {
    for (const rt of this.resolvedTenants.values()) {
      rt.close();
    }
    this.resolvedTenants.clear();
    this.tenants.clear();
  }
}
