import * as crypto from "node:crypto";
import {
  getBundledModels,
  getBundledProviders,
} from "../../../pi-harness/packages/catalog/src/models";
import {
  dbGetSpendRowsForDate,
  dbInsertSpendRow,
} from "./company-state-db";
import { readLocalVaultFile } from "./company-vault";
export type PolicyTier = "green" | "yellow" | "red";

export type SpendCategory = "llm" | "media" | "ads";

export interface CompanyPolicyConfig {
  yellow_budget_reallocation_pct: number;
  daily_spend_cap_usd: number;
  daily_llm_spend_cap_usd?: number;
  daily_media_spend_cap_usd?: number;
  source: "policies_md" | "default";
}

export interface SpendLedgerEntry {
  id: string;
  date: string; // YYYY-MM-DD (UTC)
  agent_id: string;
  category: SpendCategory;
  amount_usd: number;
  tokens?: number;
  detail?: string;
  timestamp: string;
}

export interface DailySpendSummary {
  date: string;
  total_usd: number;
  engineering_usd: number;
  company_llm_usd: number;
  by_category: Record<SpendCategory, number>;
  by_agent: Record<string, number>;
}

export interface PolicyEvaluationResult {
  action: string;
  tier: PolicyTier;
  upgraded_to_red: boolean;
  allowed_autonomous: boolean;
  reason: string;
}

const DEFAULT_POLICY: CompanyPolicyConfig = {
  yellow_budget_reallocation_pct: 15,
  daily_spend_cap_usd: 50,
  source: "default",
};
const RED_ACTIONS: Record<string, true> = {
  publish_post: true,
  publish_release: true,
  publish_content: true,
  send_campaign: true,
  send_proposal: true,
  launch_ad_campaign: true,
  ad_spend_change: true,
  deploy_prod: true,
  refund: true,
  billing_mutation: true,
  legal_commitment: true,
  mutate_charter: true,
  mutate_pricing: true,
};

const YELLOW_ACTIONS: Record<string, true> = {
  media_proxy: true,
  ad_kill_switch_pause: true,
  budget_reallocation: true,
  onboarding_template_send: true,
  dunning_reminder: true,
  commit_signed_prd: true,
};

export function parsePoliciesMarkdown(markdown?: string | null): CompanyPolicyConfig {
  if (!markdown || !markdown.trim()) {
    return { ...DEFAULT_POLICY };
  }
  const readPositiveNum = (key: string, fallback: number): number => {
    const m = markdown.match(new RegExp(`\\b${key}\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)`, "i"));
    if (!m?.[1]) return fallback;
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const readNonNegativeNum = (key: string, fallback: number): number => {
    const m = markdown.match(new RegExp(`\\b${key}\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)`, "i"));
    if (!m?.[1]) return fallback;
    const n = Number(m[1]);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const readOptionalPositiveNum = (key: string): number | undefined => {
    const m = markdown.match(new RegExp(`\\b${key}\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)`, "i"));
    if (!m?.[1]) return undefined;
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const llmCap = readOptionalPositiveNum("daily_llm_spend_cap_usd");
  const mediaCap = readOptionalPositiveNum("daily_media_spend_cap_usd");
  return {
    yellow_budget_reallocation_pct: readPositiveNum(
      "yellow_budget_reallocation_pct",
      DEFAULT_POLICY.yellow_budget_reallocation_pct
    ),
    daily_spend_cap_usd: readNonNegativeNum(
      "daily_spend_cap_usd",
      DEFAULT_POLICY.daily_spend_cap_usd
    ),
    ...(llmCap !== undefined ? { daily_llm_spend_cap_usd: llmCap } : {}),
    ...(mediaCap !== undefined ? { daily_media_spend_cap_usd: mediaCap } : {}),
    source: "policies_md",
  };
}

export async function loadProjectPolicyConfig(projectPath: string): Promise<CompanyPolicyConfig> {
  const md = await readLocalVaultFile(projectPath, "00-charter/POLICIES.md");
  return parsePoliciesMarkdown(md);
}

const FREE_LOCAL_PROVIDER_SET = new Set([
  "ollama",
  "local",
  "lmstudio",
  "lm-studio",
  "llama.cpp",
  "apple",
  "web",
]);

const OAUTH_SUBSCRIPTION_ONLY_PROVIDERS = new Set([
  "openai-codex",
  "github-copilot",
  "google-antigravity",
  "google-gemini-cli",
  "claude-code",
  "cursor",
]);

export function isFreeLocalLlmModel(model?: string | null): boolean {
  const raw = String(model || "").trim().toLowerCase();
  if (!raw) return false;
  const stripped = raw.replace(/^crbn[^/]*\//, "");
  const checkPrefix = (val: string) => {
    const slash = val.indexOf("/");
    if (slash <= 0) return false;
    const prov = val.slice(0, slash);
    return FREE_LOCAL_PROVIDER_SET.has(prov) || OAUTH_SUBSCRIPTION_ONLY_PROVIDERS.has(prov);
  };
  return checkPrefix(raw) || checkPrefix(stripped);
}

export interface MinimalAuthStorageLike {
  keys?: {
    keyless?: (provider: string) => boolean;
    source?: (
      provider: string,
      options?: { env?: "dedicated" | "aliases" | "none" }
    ) => { kind: string; concrete: boolean } | undefined;
  };
  credentials?: {
    list?: () => Array<{
      id?: number;
      provider: string;
      credential: { type: string; key?: string };
    }>;
  };
}

/**
 * Returns true strictly when `provider` is authenticated using the user's own paid API key
 * (excluding flat-rate OAuth subscriptions and free/keyless local model engines).
 */
export function isUserApiKeyBackedProvider(
  storage: MinimalAuthStorageLike | null | undefined,
  provider?: string | null,
  options?: { credentialId?: number; isKeylessCustom?: boolean }
): boolean {
  const p = String(provider || "").trim().toLowerCase();
  if (!p) return !options?.isKeylessCustom;
  if (FREE_LOCAL_PROVIDER_SET.has(p) || OAUTH_SUBSCRIPTION_ONLY_PROVIDERS.has(p)) {
    return false;
  }
  if (options?.isKeylessCustom) {
    return false;
  }
  if (!storage) {
    return true;
  }
  if (storage.keys?.keyless?.(p)) {
    return false;
  }
  if (typeof options?.credentialId === "number" && typeof storage.credentials?.list === "function") {
    const matched = storage.credentials.list().find((row) => row.id === options.credentialId);
    if (matched) {
      if (matched.credential.type === "oauth") return false;
      if (matched.credential.type === "api_key") return Boolean(matched.credential.key);
    }
  }
  if (typeof storage.keys?.source === "function") {
    const src = storage.keys.source(p, { env: "aliases" });
    if (!src || !src.concrete) return false;
    if (src.kind === "oauth") return false;
    return (
      src.kind === "api_key" ||
      src.kind === "runtime" ||
      src.kind === "config" ||
      src.kind === "env"
    );
  }
  return true;
}

export function evaluatePolicyGate(params: {
  action: string;
  policy: CompanyPolicyConfig;
  dailySpend?: DailySpendSummary;
  estimatedCostUsd?: number;
  reallocationPct?: number;
}): PolicyEvaluationResult {
  const action = String(params.action || "").trim().toLowerCase();
  if (RED_ACTIONS[action]) {
    return {
      action,
      tier: "red",
      upgraded_to_red: false,
      allowed_autonomous: false,
      reason: `Action "${action}" requires explicit Founder Red-Gate approval.`,
    };
  }

  const isYellow = Boolean(YELLOW_ACTIONS[action]);
  if (
    isYellow &&
    action === "budget_reallocation" &&
    typeof params.reallocationPct === "number" &&
    params.reallocationPct > params.policy.yellow_budget_reallocation_pct
  ) {
    return {
      action,
      tier: "red",
      upgraded_to_red: true,
      allowed_autonomous: false,
      reason: `Budget reallocation ${params.reallocationPct}% exceeds Yellow-Gate ceiling (${params.policy.yellow_budget_reallocation_pct}%); upgraded to Red-Gate.`,
    };
  }

  const est =
    typeof params.estimatedCostUsd === "number" && Number.isFinite(params.estimatedCostUsd)
      ? Math.max(0, params.estimatedCostUsd)
      : 0;
  const isCostGated =
    est > 0 || isYellow || action === "llm_inference" || action === "llm";

  if (isCostGated && (params.dailySpend !== undefined || est > 0)) {
    if (
      (action === "llm_inference" || action === "llm") &&
      typeof params.policy.daily_llm_spend_cap_usd === "number" &&
      params.policy.daily_llm_spend_cap_usd > 0
    ) {
      const currentLlm = params.dailySpend?.by_category.llm ?? 0;
      const projectedLlm = Number((currentLlm + est).toFixed(4));
      if (
        projectedLlm > params.policy.daily_llm_spend_cap_usd ||
        (est === 0 && currentLlm >= params.policy.daily_llm_spend_cap_usd)
      ) {
        return {
          action,
          tier: "red",
          upgraded_to_red: true,
          allowed_autonomous: false,
          reason: `Daily LLM spend $${projectedLlm.toFixed(2)} exceeds daily_llm_spend_cap_usd ($${params.policy.daily_llm_spend_cap_usd.toFixed(2)}); upgraded to Red-Gate.`,
        };
      }
    }

    if (
      action === "media_proxy" &&
      typeof params.policy.daily_media_spend_cap_usd === "number" &&
      params.policy.daily_media_spend_cap_usd > 0
    ) {
      const currentMedia = params.dailySpend?.by_category.media ?? 0;
      const projectedMedia = Number((currentMedia + est).toFixed(4));
      if (
        projectedMedia > params.policy.daily_media_spend_cap_usd ||
        (est === 0 && currentMedia >= params.policy.daily_media_spend_cap_usd)
      ) {
        return {
          action,
          tier: "red",
          upgraded_to_red: true,
          allowed_autonomous: false,
          reason: `Daily media spend $${projectedMedia.toFixed(2)} exceeds daily_media_spend_cap_usd ($${params.policy.daily_media_spend_cap_usd.toFixed(2)}); upgraded to Red-Gate.`,
        };
      }
    }

    const totalCap =
      typeof params.policy.daily_spend_cap_usd === "number"
        ? params.policy.daily_spend_cap_usd
        : DEFAULT_POLICY.daily_spend_cap_usd;
    if (totalCap > 0) {
      const currentTotal = params.dailySpend?.total_usd ?? 0;
      const projectedTotal = Number((currentTotal + est).toFixed(4));
      if (projectedTotal > totalCap || (est === 0 && currentTotal >= totalCap)) {
        return {
          action,
          tier: "red",
          upgraded_to_red: true,
          allowed_autonomous: false,
          reason: `Daily company spend $${projectedTotal.toFixed(2)} exceeds daily_spend_cap_usd ($${totalCap.toFixed(2)}); upgraded to Red-Gate.`,
        };
      }
    }
  }

  if (isYellow) {
    return {
      action,
      tier: "yellow",
      upgraded_to_red: false,
      allowed_autonomous: true,
      reason: `Action "${action}" permitted under Yellow-Gate bounds.`,
    };
  }

  return {
    action,
    tier: "green",
    upgraded_to_red: false,
    allowed_autonomous: true,
    reason: `Action "${action}" permitted autonomously under Green-Gate.`,
  };
}

function todayUtcKey(dateOverride?: string): string {
  if (dateOverride && /^\d{4}-\d{2}-\d{2}$/.test(dateOverride)) {
    return dateOverride;
  }
  return new Date().toISOString().slice(0, 10);
}

export async function getDailySpendSummary(
  projectPath: string,
  dateOverride?: string
): Promise<DailySpendSummary> {
  const date = todayUtcKey(dateOverride);
  const ledger = dbGetSpendRowsForDate(projectPath, date);

  let total = 0;
  let engineeringUsd = 0;
  let companyLlmUsd = 0;
  const byCategory: Record<SpendCategory, number> = { llm: 0, media: 0, ads: 0 };
  const byAgent: Record<string, number> = {};

  for (const row of ledger) {
    if (!row || row.date !== date) continue;
    const amt = typeof row.amount_usd === "number" && Number.isFinite(row.amount_usd) ? row.amount_usd : 0;
    if (row.category === "llm" || row.category === "media" || row.category === "ads") {
      byCategory[row.category] += amt;
    }
    if (row.category === "ads") continue;
    total += amt;
    const ag = row.agent_id || "unknown";
    byAgent[ag] = (byAgent[ag] || 0) + amt;
    if (row.category === "llm") {
      if (ag === "engineering") {
        engineeringUsd += amt;
      } else {
        companyLlmUsd += amt;
      }
    }
  }

  return {
    date,
    total_usd: Number(total.toFixed(4)),
    engineering_usd: Number(engineeringUsd.toFixed(4)),
    company_llm_usd: Number(companyLlmUsd.toFixed(4)),
    by_category: {
      llm: Number(byCategory.llm.toFixed(4)),
      media: Number(byCategory.media.toFixed(4)),
      ads: Number(byCategory.ads.toFixed(4)),
    },
    by_agent: Object.fromEntries(
      Object.entries(byAgent).map(([k, v]) => [k, Number(v.toFixed(4))])
    ),
  };
}

export interface RecordSpendOptions {
  agentId: string;
  category: SpendCategory;
  amountUsd: number;
  tokens?: number;
  detail?: string;
  date?: string;
}

export async function recordSpendEntry(
  projectPath: string,
  options: RecordSpendOptions
): Promise<{
  entry: SpendLedgerEntry;
  summary: DailySpendSummary;
}> {
  const date = todayUtcKey(options.date);
  const entry: SpendLedgerEntry = {
    id: `sp_${crypto.randomBytes(6).toString("hex")}`,
    date,
    agent_id: options.agentId.trim() || "ops",
    category: options.category,
    amount_usd: Number(Math.max(0, options.amountUsd).toFixed(4)),
    ...(typeof options.tokens === "number" ? { tokens: options.tokens } : {}),
    ...(options.detail ? { detail: options.detail } : {}),
    timestamp: new Date().toISOString(),
  };

  dbInsertSpendRow(projectPath, entry, 2000);
  const summary = await getDailySpendSummary(projectPath, date);
  return { entry, summary };
}

export interface LlmTokenUsage {
  model: string;
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens: number;
}

interface BundledModelCostRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

let cachedBundledModelCosts: Map<string, BundledModelCostRates> | null = null;

function getBundledModelCostsMap(): Map<string, BundledModelCostRates> {
  if (cachedBundledModelCosts) return cachedBundledModelCosts;
  const map = new Map<string, BundledModelCostRates>();
  try {
    for (const provider of getBundledProviders()) {
      for (const m of getBundledModels(provider)) {
        if (m.cost && typeof m.cost.input === "number" && typeof m.cost.output === "number") {
          const rate: BundledModelCostRates = {
            input: m.cost.input,
            output: m.cost.output,
            cacheRead: typeof m.cost.cacheRead === "number" ? m.cost.cacheRead : m.cost.input,
            cacheWrite: typeof m.cost.cacheWrite === "number" ? m.cost.cacheWrite : m.cost.input,
          };
          const idLower = m.id.toLowerCase();
          map.set(`${provider.toLowerCase()}/${idLower}`, rate);
          if (!map.has(idLower) && (rate.input > 0 || rate.output > 0)) {
            map.set(idLower, rate);
          }
        }
      }
    }
  } catch {}
  cachedBundledModelCosts = map;
  return map;
}

/**
 * Computes USD spend from real `pi-harness` ModelRegistry per-1M token rates (`$0` for local/OAuth-only models).
 */
export function estimateLlmCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
  options?: { cacheReadTokens?: number; cacheWriteTokens?: number }
): number {
  const raw = String(model || "").trim().toLowerCase();
  if (!raw || isFreeLocalLlmModel(raw)) {
    return 0;
  }
  const strippedCrbn = raw.replace(/^crbn[^/]*\//, "");
  const bareModel = strippedCrbn.includes("/") ? strippedCrbn.split("/").slice(1).join("/") : strippedCrbn;
  const cacheRead = Math.max(0, Number(options?.cacheReadTokens ?? 0) || 0);
  const cacheWrite = Math.max(0, Number(options?.cacheWriteTokens ?? 0) || 0);
  const uncachedInput = Math.max(0, Math.max(0, promptTokens) - cacheRead - cacheWrite);

  const catalogMap = getBundledModelCostsMap();
  const exact = catalogMap.get(strippedCrbn) || catalogMap.get(bareModel);
  if (exact) {
    const cost =
      (uncachedInput / 1_000_000) * exact.input +
      (cacheRead / 1_000_000) * exact.cacheRead +
      (cacheWrite / 1_000_000) * exact.cacheWrite +
      (Math.max(0, completionTokens) / 1_000_000) * exact.output;
    return Number(cost.toFixed(6));
  }

  let inPer1M = 2.5;
  let outPer1M = 10.0;
  if (bareModel.includes("mini") || bareModel.includes("haiku") || bareModel.includes("flash")) {
    inPer1M = 0.3;
    outPer1M = 1.2;
  } else if (bareModel.includes("opus")) {
    inPer1M = 15.0;
    outPer1M = 75.0;
  } else if (bareModel.includes("sonnet")) {
    inPer1M = 3.0;
    outPer1M = 15.0;
  } else if (bareModel.includes("gpt-5") || bareModel.includes("o3") || bareModel.includes("o1")) {
    inPer1M = 5.0;
    outPer1M = 20.0;
  }
  const cost =
    (uncachedInput / 1_000_000) * inPer1M +
    (cacheRead / 1_000_000) * (inPer1M * 0.25) +
    (cacheWrite / 1_000_000) * inPer1M +
    (Math.max(0, completionTokens) / 1_000_000) * outPer1M;
  return Number(cost.toFixed(6));
}

export function extractLlmUsageFromPayload(payload: unknown): LlmTokenUsage | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const obj = payload as Record<string, unknown>;
  const usageRaw =
    (obj.usage && typeof obj.usage === "object" ? (obj.usage as Record<string, unknown>) : null) ||
    (obj.response &&
    typeof obj.response === "object" &&
    "usage" in obj.response &&
    obj.response.usage &&
    typeof obj.response.usage === "object"
      ? (obj.response.usage as Record<string, unknown>)
      : null);
  if (!usageRaw) return null;
  const promptDetails =
    usageRaw.prompt_tokens_details && typeof usageRaw.prompt_tokens_details === "object"
      ? (usageRaw.prompt_tokens_details as Record<string, unknown>)
      : usageRaw.input_token_details && typeof usageRaw.input_token_details === "object"
      ? (usageRaw.input_token_details as Record<string, unknown>)
      : null;
  const cacheReadTokens =
    Math.max(
      0,
      Number(promptDetails?.cached_tokens ?? usageRaw.cache_read_input_tokens ?? 0) || 0
    );
  const cacheWriteTokens = Math.max(0, Number(usageRaw.cache_creation_input_tokens ?? 0) || 0);
  const rawPrompt = Number(usageRaw.prompt_tokens ?? usageRaw.input_tokens ?? 0) || 0;
  const promptTokens =
    usageRaw.input_tokens !== undefined && usageRaw.prompt_tokens === undefined
      ? rawPrompt + cacheReadTokens + cacheWriteTokens
      : rawPrompt;
  const completionTokens = Number(usageRaw.completion_tokens ?? usageRaw.output_tokens ?? 0) || 0;
  const totalTokens =
    Number(usageRaw.total_tokens ?? promptTokens + completionTokens) ||
    promptTokens + completionTokens;
  if (totalTokens <= 0) return null;
  const model = typeof obj.model === "string" ? obj.model : "unknown";
  return {
    model,
    promptTokens,
    completionTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
    totalTokens,
  };
}
