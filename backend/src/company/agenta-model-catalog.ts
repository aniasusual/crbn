import type { ModelCatalogEntry, ProviderMetadata } from "../models-service";
import { isCompanyTestIsolationEnabled } from "./company-runtime-config";

export interface AgentaModelPricing {
  input_per_mtok?: number | null;
  output_per_mtok?: number | null;
  cache_read_per_mtok?: number | null;
  cache_write_per_mtok?: number | null;
  currency?: string;
}

export interface AgentaModelRatings {
  intelligence?: number;
  speed?: number;
  cost?: number;
}

export type AgentaHarnessKey = "pi_core" | "claude" | "codex";

export interface AgentaCatalogModelItem {
  id: string;
  bareId: string;
  provider: string;
  harness: AgentaHarnessKey;
  name: string;
  label: string;
  description?: string | null;
  contextWindow?: number | null;
  contextLabel?: string;
  modalities?: string[];
  pricing?: AgentaModelPricing | null;
  ratings?: AgentaModelRatings | null;
  isDefault?: boolean;
}

export interface AgentaProviderFieldSpec {
  key: string;
  label: string;
  placeholder: string;
  note?: string;
  required?: boolean;
  type?: "text" | "password" | "url" | "json" | "select";
  options?: Array<{ value: string; label: string }>;
}

export interface AgentaProviderCatalogItem {
  kind: string;
  title: string;
  subtitle?: string;
  secretKind: "provider_key" | "custom_provider" | "subscription_provider";
  envVar: string | null;
  mono: string;
  color: string;
  harnesses: AgentaHarnessKey[];
  hasAuth: boolean;
  authType?: string;
  keyPreview?: string;
  vaultSlug?: string;
  isCustom?: boolean;
  fields: AgentaProviderFieldSpec[];
  defaultModels: string[];
  models: AgentaCatalogModelItem[];
}

export interface AgentaLiveHarnessEntry {
  key?: string;
  capabilities?: {
    providers?: string[];
    deployments?: string[];
    model_selection?: string;
    default_models?: Record<string, string[]>;
    models?: Record<string, string[]>;
    model_catalog?: Array<{
      id?: string;
      provider?: string;
      name?: string | null;
      label?: string | null;
      description?: string | null;
      context_window?: number | null;
      modalities?: string[];
      pricing?: AgentaModelPricing | null;
      ratings?: AgentaModelRatings | null;
    }>;
  };
}

export const AGENTA_HARNESS_META = {
  pi_core: {
    key: "pi_core",
    label: "Pi",
    short: "Pi",
    color: "#6b5bd6",
    domain: "pi.dev",
    model_selection: "provider/id",
  },
  claude: {
    key: "claude",
    label: "Claude Code",
    short: "CC",
    color: "#d97757",
    model_selection: "alias",
  },
  codex: {
    key: "codex",
    label: "Codex",
    short: "Cx",
    color: "#10a37f",
    model_selection: "provider/id",
  },
} as const;

interface AgentaProviderDef {
  kind: string;
  crbnAliases: string[];
  title: string;
  subtitle?: string;
  secretKind: "provider_key" | "custom_provider" | "subscription_provider";
  envVar: string | null;
  mono: string;
  color: string;
  harnesses: AgentaHarnessKey[];
  fields: AgentaProviderFieldSpec[];
}

const API_KEY_FIELD: AgentaProviderFieldSpec = {
  key: "apiKey",
  label: "API key",
  placeholder: "Enter API key",
  note: "This secret will be encrypted in transit and at rest.",
  required: true,
  type: "password",
};

/**
 * Provider credential definitions matching Agenta's `PROVIDER_CATALOG` (`providerCatalog.ts`).
 * Contains only provider UI metadata and credential form fields — zero hardcoded model IDs.
 */
export const AGENTA_CANONICAL_PROVIDERS: AgentaProviderDef[] = [
  {
    kind: "openai",
    crbnAliases: ["openai"],
    title: "OpenAI",
    secretKind: "provider_key",
    envVar: "OPENAI_API_KEY",
    mono: "OA",
    color: "#10A37F",
    harnesses: ["pi_core", "codex"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "anthropic",
    crbnAliases: ["anthropic"],
    title: "Anthropic",
    secretKind: "provider_key",
    envVar: "ANTHROPIC_API_KEY",
    mono: "AN",
    color: "#D97757",
    harnesses: ["pi_core", "claude"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "gemini",
    crbnAliases: ["google", "gemini"],
    title: "Google Gemini",
    secretKind: "provider_key",
    envVar: "GEMINI_API_KEY",
    mono: "GM",
    color: "#2563EB",
    harnesses: ["pi_core"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "mistral",
    crbnAliases: ["mistral", "mistralai"],
    title: "Mistral AI",
    secretKind: "provider_key",
    envVar: "MISTRAL_API_KEY",
    mono: "MI",
    color: "#F97316",
    harnesses: ["pi_core"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "cohere",
    crbnAliases: ["cohere"],
    title: "Cohere",
    secretKind: "provider_key",
    envVar: "COHERE_API_KEY",
    mono: "CO",
    color: "#39594D",
    harnesses: ["pi_core"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "groq",
    crbnAliases: ["groq"],
    title: "Groq",
    secretKind: "provider_key",
    envVar: "GROQ_API_KEY",
    mono: "GQ",
    color: "#EA580C",
    harnesses: ["pi_core"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "openrouter",
    crbnAliases: ["openrouter"],
    title: "OpenRouter",
    secretKind: "provider_key",
    envVar: "OPENROUTER_API_KEY",
    mono: "OR",
    color: "#6366F1",
    harnesses: ["pi_core"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "together_ai",
    crbnAliases: ["together_ai", "together", "togetherai"],
    title: "Together AI",
    secretKind: "provider_key",
    envVar: "TOGETHERAI_API_KEY",
    mono: "TG",
    color: "#0EA5E9",
    harnesses: ["pi_core"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "deepinfra",
    crbnAliases: ["deepinfra"],
    title: "DeepInfra",
    secretKind: "provider_key",
    envVar: "DEEPINFRA_API_KEY",
    mono: "DI",
    color: "#4F46E5",
    harnesses: ["pi_core"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "perplexityai",
    crbnAliases: ["perplexityai", "perplexity"],
    title: "Perplexity AI",
    secretKind: "provider_key",
    envVar: "PERPLEXITYAI_API_KEY",
    mono: "PX",
    color: "#0D9488",
    harnesses: ["pi_core"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "anyscale",
    crbnAliases: ["anyscale"],
    title: "Anyscale",
    secretKind: "provider_key",
    envVar: "ANYSCALE_API_KEY",
    mono: "AS",
    color: "#0284C7",
    harnesses: ["pi_core"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "minimax",
    crbnAliases: ["minimax"],
    title: "MiniMax",
    secretKind: "provider_key",
    envVar: "MINIMAX_API_KEY",
    mono: "MM",
    color: "#EC4899",
    harnesses: ["pi_core"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "xai",
    crbnAliases: ["xai"],
    title: "xAI",
    secretKind: "provider_key",
    envVar: "XAI_API_KEY",
    mono: "XA",
    color: "#3F3F46",
    harnesses: ["pi_core"],
    fields: [API_KEY_FIELD],
  },
  {
    kind: "openai-codex",
    crbnAliases: ["openai-codex", "chatgpt"],
    title: "ChatGPT Subscription",
    subtitle: "OpenAI Codex & Pi subscription login",
    secretKind: "subscription_provider",
    envVar: null,
    mono: "CG",
    color: "#10A37F",
    harnesses: ["pi_core", "codex"],
    fields: [
      {
        key: "apiKey",
        label: "Subscription OAuth token",
        placeholder: "Paste ChatGPT / Codex session token",
        required: true,
        type: "password",
      },
    ],
  },
  {
    kind: "claude-subscription",
    crbnAliases: ["claude-subscription"],
    title: "Claude Subscription",
    subtitle: "Claude Code subscription login",
    secretKind: "subscription_provider",
    envVar: null,
    mono: "CC",
    color: "#D97757",
    harnesses: ["claude", "pi_core"],
    fields: [
      {
        key: "apiKey",
        label: "Claude subscription token",
        placeholder: "Paste Claude OAuth token",
        required: true,
        type: "password",
      },
    ],
  },
  {
    kind: "bedrock",
    crbnAliases: ["bedrock", "aws-bedrock"],
    title: "AWS Bedrock",
    secretKind: "custom_provider",
    envVar: "AWS_BEARER_TOKEN_BEDROCK",
    mono: "BD",
    color: "#D97706",
    harnesses: ["claude", "pi_core"],
    fields: [
      {
        key: "region",
        label: "AWS region",
        placeholder: "Enter AWS region (e.g. us-east-1)",
        required: true,
        type: "text",
      },
      {
        key: "bearerToken",
        label: "Bedrock API key",
        placeholder: "Enter Bedrock API key",
        note: "Use a Bedrock API key, or an access key ID + secret access key below.",
        type: "password",
      },
      {
        key: "accessKeyId",
        label: "Access key ID",
        placeholder: "Enter access key ID",
        type: "password",
      },
      {
        key: "accessKey",
        label: "Secret Access Key",
        placeholder: "Enter secret access key",
        type: "password",
      },
    ],
  },
  {
    kind: "azure",
    crbnAliases: ["azure", "azure-openai"],
    title: "Azure OpenAI",
    secretKind: "custom_provider",
    envVar: "AZURE_OPENAI_API_KEY",
    mono: "AZ",
    color: "#0078D4",
    harnesses: ["pi_core", "codex"],
    fields: [
      {
        key: "apiKey",
        label: "API key",
        placeholder: "Enter API key",
        required: true,
        type: "password",
      },
      {
        key: "apiBaseUrl",
        label: "API base URL",
        placeholder: "https://YOUR-RESOURCE.openai.azure.com",
        note: "Your resource endpoint, e.g. https://YOUR-RESOURCE.openai.azure.com",
        required: true,
        type: "url",
      },
      {
        key: "version",
        label: "API version",
        placeholder: "Enter API version (e.g. 2024-10-21)",
        required: true,
        type: "text",
      },
    ],
  },
  {
    kind: "vertex_ai",
    crbnAliases: ["vertex_ai", "google-vertex"],
    title: "Google Vertex AI",
    secretKind: "custom_provider",
    envVar: "GOOGLE_APPLICATION_CREDENTIALS",
    mono: "VX",
    color: "#4285F4",
    harnesses: ["claude", "pi_core"],
    fields: [
      {
        key: "vertexProject",
        label: "Vertex project",
        placeholder: "Enter Vertex project",
        required: true,
        type: "text",
      },
      {
        key: "vertexLocation",
        label: "Vertex location",
        placeholder: "Enter Vertex location (e.g. us-central1)",
        required: true,
        type: "text",
      },
      {
        key: "vertexCredentials",
        label: "Vertex credentials (JSON)",
        placeholder: "Paste service account JSON credentials",
        required: true,
        type: "json",
      },
    ],
  },
  {
    kind: "custom",
    crbnAliases: ["custom"],
    title: "OpenAI-compatible endpoint",
    subtitle: "Self-hosted or proxied models that speak the OpenAI API",
    secretKind: "custom_provider",
    envVar: null,
    mono: "CU",
    color: "#52525B",
    harnesses: ["pi_core", "codex", "claude"],
    fields: [
      {
        key: "apiBaseUrl",
        label: "API base URL",
        placeholder: "Enter API base URL (include /v1)",
        note: "Include the version path, e.g. /v1.",
        required: true,
        type: "url",
      },
      {
        key: "apiKey",
        label: "API key — if the endpoint requires one",
        placeholder: "Enter API key",
        required: false,
        type: "password",
      },
      {
        key: "protocol",
        label: "Protocol",
        placeholder: "Select protocol",
        type: "select",
        options: [
          { value: "openai", label: "OpenAI-compatible" },
          { value: "anthropic", label: "Anthropic Messages" },
        ],
      },
    ],
  },
];

function formatContextWindow(tokens?: number | null): string | undefined {
  if (!tokens || tokens <= 0) return undefined;
  if (tokens >= 1_000_000) {
    const m = (tokens / 1_000_000).toFixed(1).replace(/\.0$/, "");
    return `${m}M`;
  }
  return `${Math.round(tokens / 1000)}k`;
}

function stripProviderPrefix(id: string, provider: string): string {
  if (id.startsWith(`${provider}/`)) {
    return id.slice(provider.length + 1);
  }
  return id;
}

let cachedLiveHarnesses: {
  expiresAt: number;
  harnesses: AgentaLiveHarnessEntry[];
} | null = null;

/**
 * Fetches Agenta's live harness & model catalog dynamically from `/api/workflows/catalog/harnesses/`.
 */
export async function fetchLiveAgentaHarnesses(
  apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, ""),
  authOrApiKey?: string
): Promise<AgentaLiveHarnessEntry[]> {
  if (cachedLiveHarnesses && cachedLiveHarnesses.expiresAt > Date.now()) {
    return cachedLiveHarnesses.harnesses;
  }
  if (isCompanyTestIsolationEnabled()) {
    return [];
  }

  const headers: Record<string, string> = {};
  const trimmedAuth = authOrApiKey?.trim() || "";
  if (
    trimmedAuth.startsWith("Bearer ") ||
    trimmedAuth.startsWith("ApiKey ") ||
    trimmedAuth.startsWith("Access ")
  ) {
    headers.Authorization = trimmedAuth;
  } else if (trimmedAuth) {
    headers.Authorization = `ApiKey ${trimmedAuth}`;
  } else if (process.env.AGENTA_AUTH_KEY) {
    headers.Authorization = `Access ${process.env.AGENTA_AUTH_KEY}`;
  }
  try {
    const res = await fetch(`${apiUrl}/workflows/catalog/harnesses/`, {
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return cachedLiveHarnesses?.harnesses ?? [];
    const data = (await res.json().catch(() => null)) as {
      harnesses?: AgentaLiveHarnessEntry[];
    } | null;
    const list = Array.isArray(data?.harnesses) ? data.harnesses : [];
    if (list.length > 0) {
      cachedLiveHarnesses = {
        expiresAt: Date.now() + 300_000,
        harnesses: list,
      };
    }
    return list;
  } catch {
    return cachedLiveHarnesses?.harnesses ?? [];
  }
}

function isHarnessKey(key: unknown): key is AgentaHarnessKey {
  return key === "pi_core" || key === "claude" || key === "codex";
}

export function buildCompleteAgentaModelCatalog(
  crbnCatalog: {
    providers: ProviderMetadata[];
    models: ModelCatalogEntry[];
  },
  vaultSlugsByKind?: ReadonlyMap<string, string>,
  liveHarnesses: AgentaLiveHarnessEntry[] = []
): {
  harnesses: typeof AGENTA_HARNESS_META;
  providers: AgentaProviderCatalogItem[];
} {
  const crbnProviders = Array.isArray(crbnCatalog.providers) ? crbnCatalog.providers : [];
  const harnessByKey = new Map<AgentaHarnessKey, AgentaLiveHarnessEntry>();
  for (const h of liveHarnesses) {
    if (isHarnessKey(h?.key)) {
      harnessByKey.set(h.key, h);
    }
  }

  const resultProviders: AgentaProviderCatalogItem[] = [];

  for (const def of AGENTA_CANONICAL_PROVIDERS) {
    const matchedCrbn = crbnProviders.find(
      (cp) => def.crbnAliases.includes(cp.id) || cp.id === def.kind
    );
    const vaultSlug = vaultSlugsByKind?.get(def.kind);

    const providerModels: AgentaCatalogModelItem[] = [];
    const defaultModels: string[] = [];
    const seenKeys = new Set<string>();

    const pushModel = (item: AgentaCatalogModelItem) => {
      const key = `${item.harness}:${item.id}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      providerModels.push(item);
      if (item.isDefault && !defaultModels.includes(item.id)) {
        defaultModels.push(item.id);
      }
    };

    for (const hKey of def.harnesses) {
      const harnessEntry = harnessByKey.get(hKey);
      const caps = harnessEntry?.capabilities;
      if (!caps) continue;

      const catalogById = new Map<
        string,
        NonNullable<AgentaLiveHarnessEntry["capabilities"]>["model_catalog"] extends
          | Array<infer Item>
          | undefined
          ? Item
          : never
      >();
      for (const item of caps.model_catalog || []) {
        if (item?.id) {
          catalogById.set(item.id, item);
          if (item.provider && !item.id.includes("/")) {
            catalogById.set(`${item.provider}/${item.id}`, item);
          }
        }
      }

      // Map deployment/subscription provider kinds to the harness's upstream model family key
      const familyKey =
        hKey === "claude"
          ? "anthropic"
          : hKey === "codex"
          ? "openai"
          : def.kind;

      const rawDefaultList = caps.default_models?.[def.kind] || caps.default_models?.[familyKey] || [];
      const defaultSet = new Set(
        rawDefaultList.flatMap((id) => [
          id,
          `${def.kind}/${stripProviderPrefix(id, familyKey)}`,
          stripProviderPrefix(id, def.kind),
        ])
      );

      const listedIds = caps.models?.[def.kind] || (hKey !== "pi_core" ? caps.models?.[familyKey] : undefined) || [];
      for (const rawId of listedIds) {
        const fullId =
          hKey === "pi_core" && !rawId.includes("/") ? `${def.kind}/${rawId}` : rawId;
        const bare = stripProviderPrefix(fullId, def.kind);
        const meta =
          catalogById.get(fullId) ||
          catalogById.get(rawId) ||
          catalogById.get(`${familyKey}/${bare}`);
        pushModel({
          id: fullId,
          bareId: bare,
          provider: def.kind,
          harness: hKey,
          name: meta?.name || meta?.label || bare,
          label: meta?.label || meta?.name || bare,
          description: meta?.description || null,
          contextWindow: meta?.context_window ?? null,
          contextLabel: formatContextWindow(meta?.context_window),
          modalities: meta?.modalities || ["text"],
          pricing: meta?.pricing || null,
          ratings: meta?.ratings || null,
          isDefault: defaultSet.has(fullId) || defaultSet.has(rawId) || defaultSet.has(bare),
        });
      }

      // Also include any model_catalog entries tagged directly with def.kind not already in caps.models
      if (hKey === "pi_core") {
        for (const catItem of caps.model_catalog || []) {
          if (catItem.provider !== def.kind || !catItem.id) continue;
          const fullId = catItem.id.includes("/") ? catItem.id : `${def.kind}/${catItem.id}`;
          const bare = stripProviderPrefix(fullId, def.kind);
          pushModel({
            id: fullId,
            bareId: bare,
            provider: def.kind,
            harness: "pi_core",
            name: catItem.name || catItem.label || bare,
            label: catItem.label || catItem.name || bare,
            description: catItem.description || null,
            contextWindow: catItem.context_window ?? null,
            contextLabel: formatContextWindow(catItem.context_window),
            modalities: catItem.modalities || ["text"],
            pricing: catItem.pricing || null,
            ratings: catItem.ratings || null,
            isDefault: defaultSet.has(fullId) || defaultSet.has(bare),
          });
        }
      }
    }

    providerModels.sort((a, b) => {
      if (a.harness !== b.harness) return 0;
      if (Boolean(a.isDefault) !== Boolean(b.isDefault)) {
        return a.isDefault ? -1 : 1;
      }
      return 0;
    });

    resultProviders.push({
      kind: def.kind,
      title: def.title,
      subtitle: def.subtitle,
      secretKind: def.secretKind,
      envVar: def.envVar,
      mono: def.mono,
      color: def.color,
      harnesses: def.harnesses,
      hasAuth: Boolean(matchedCrbn?.has_auth || vaultSlug),
      authType: matchedCrbn?.auth_type || (vaultSlug ? "vault" : undefined),
      keyPreview: matchedCrbn?.api_key_preview || (vaultSlug ? "Configured in Vault" : undefined),
      ...(vaultSlug ? { vaultSlug } : {}),
      isCustom: Boolean(matchedCrbn?.is_custom),
      fields: def.fields,
      defaultModels,
      models: providerModels,
    });
  }

  return {
    harnesses: AGENTA_HARNESS_META,
    providers: resultProviders,
  };
}
