import * as crypto from "node:crypto";
import {
  getBundledModels,
  getBundledProviders,
} from "../../../pi-harness/packages/catalog/src/models";
import {
  dbGetCircuitBreakerForDate,
  dbGetSpendRowsForDate,
  dbInsertSpendRow,
  dbUpsertCircuitBreakerForDate,
} from "./company-state-db";
import { readLocalVaultFile } from "./company-vault";
import { emitCompanyEvent } from "./company-events";

export type PolicyTier = "green" | "yellow" | "red";

export type SpendCategory = "llm" | "media" | "ads";

export interface CompanyPolicyConfig {
  daily_cap_usd: number;
  daily_media_cap_usd: number;
  daily_ad_cap_usd: number;
  yellow_budget_reallocation_pct: number;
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
  by_category: Record<SpendCategory, number>;
  by_agent: Record<string, number>;
  daily_cap_usd: number;
  daily_media_cap_usd: number;
  daily_ad_cap_usd: number;
  pct_used: number;
  threshold_80_reached: boolean;
  circuit_breaker_tripped: boolean;
  paused_schedule_ids: string[];
}

export interface PolicyEvaluationResult {
  action: string;
  tier: PolicyTier;
  upgraded_to_red: boolean;
  allowed_autonomous: boolean;
  reason: string;
}

const DEFAULT_POLICY: CompanyPolicyConfig = {
  daily_cap_usd: 20,
  daily_media_cap_usd: 5,
  daily_ad_cap_usd: 20,
  yellow_budget_reallocation_pct: 15,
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
  const readNum = (key: string, fallback: number): number => {
    const m = markdown.match(new RegExp(`\\b${key}\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)`, "i"));
    if (!m?.[1]) return fallback;
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    daily_cap_usd: readNum("daily_cap_usd", DEFAULT_POLICY.daily_cap_usd),
    daily_media_cap_usd: readNum("daily_media_cap_usd", DEFAULT_POLICY.daily_media_cap_usd),
    daily_ad_cap_usd: readNum("daily_ad_cap_usd", DEFAULT_POLICY.daily_ad_cap_usd),
    yellow_budget_reallocation_pct: readNum(
      "yellow_budget_reallocation_pct",
      DEFAULT_POLICY.yellow_budget_reallocation_pct
    ),
    source: "policies_md",
  };
}

export async function loadProjectPolicyConfig(projectPath: string): Promise<CompanyPolicyConfig> {
  const md = await readLocalVaultFile(projectPath, "00-charter/POLICIES.md");
  return parsePoliciesMarkdown(md);
}

export function evaluatePolicyGate(params: {
  action: string;
  policy: CompanyPolicyConfig;
  dailySpend?: DailySpendSummary;
  estimatedCostUsd?: number;
  reallocationPct?: number;
}): PolicyEvaluationResult {
  const action = String(params.action || "").trim().toLowerCase();
  const est = typeof params.estimatedCostUsd === "number" ? Math.max(0, params.estimatedCostUsd) : 0;

  if (RED_ACTIONS[action]) {
    return {
      action,
      tier: "red",
      upgraded_to_red: false,
      allowed_autonomous: false,
      reason: `Action "${action}" requires explicit Founder Red-Gate approval.`,
    };
  }

  if (YELLOW_ACTIONS[action]) {
    if (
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

    if (params.dailySpend) {
      const projectedTotal = params.dailySpend.total_usd + est;
      if (projectedTotal > params.policy.daily_cap_usd) {
        return {
          action,
          tier: "red",
          upgraded_to_red: true,
          allowed_autonomous: false,
          reason: `Projected daily spend ($${projectedTotal.toFixed(2)}) exceeds daily_cap_usd ($${params.policy.daily_cap_usd.toFixed(2)}); upgraded to Red-Gate.`,
        };
      }
      if (
        action === "media_proxy" &&
        params.dailySpend.by_category.media + est > params.policy.daily_media_cap_usd
      ) {
        return {
          action,
          tier: "red",
          upgraded_to_red: true,
          allowed_autonomous: false,
          reason: `Projected media spend exceeds daily_media_cap_usd ($${params.policy.daily_media_cap_usd.toFixed(2)}); upgraded to Red-Gate.`,
        };
      }
    }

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
  const policy = await loadProjectPolicyConfig(projectPath);
  const date = todayUtcKey(dateOverride);
  const ledger = dbGetSpendRowsForDate(projectPath, date);

  let total = 0;
  const byCategory: Record<SpendCategory, number> = { llm: 0, media: 0, ads: 0 };
  const byAgent: Record<string, number> = {};

  for (const row of ledger) {
    if (!row || row.date !== date) continue;
    const amt = typeof row.amount_usd === "number" && Number.isFinite(row.amount_usd) ? row.amount_usd : 0;
    total += amt;
    if (row.category === "llm" || row.category === "media" || row.category === "ads") {
      byCategory[row.category] += amt;
    }
    const ag = row.agent_id || "unknown";
    byAgent[ag] = (byAgent[ag] || 0) + amt;
  }

  const pctUsed =
    policy.daily_cap_usd > 0 ? Number(((total / policy.daily_cap_usd) * 100).toFixed(2)) : 0;
  const breaker = dbGetCircuitBreakerForDate(projectPath, date);
  const pausedIds = breaker ? breaker.pausedScheduleIds : [];

  return {
    date,
    total_usd: Number(total.toFixed(4)),
    by_category: {
      llm: Number(byCategory.llm.toFixed(4)),
      media: Number(byCategory.media.toFixed(4)),
      ads: Number(byCategory.ads.toFixed(4)),
    },
    by_agent: Object.fromEntries(
      Object.entries(byAgent).map(([k, v]) => [k, Number(v.toFixed(4))])
    ),
    daily_cap_usd: policy.daily_cap_usd,
    daily_media_cap_usd: policy.daily_media_cap_usd,
    daily_ad_cap_usd: policy.daily_ad_cap_usd,
    pct_used: pctUsed,
    threshold_80_reached: total >= policy.daily_cap_usd * 0.8,
    circuit_breaker_tripped: total >= policy.daily_cap_usd,
    paused_schedule_ids: pausedIds,
  };
}

export interface RecordSpendOptions {
  agentId: string;
  category: SpendCategory;
  amountUsd: number;
  tokens?: number;
  detail?: string;
  date?: string;
  pauseSchedulesCallback?: () => Promise<string[]>;
  onBreakerTripped?: (summary: DailySpendSummary) => Promise<void> | void;
}

export async function recordSpendEntry(
  projectPath: string,
  options: RecordSpendOptions
): Promise<{
  entry: SpendLedgerEntry;
  summary: DailySpendSummary;
  justCrossed80: boolean;
  justTrippedBreaker: boolean;
}> {
  const before = await getDailySpendSummary(projectPath, options.date);
  const date = before.date;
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

  let after = await getDailySpendSummary(projectPath, date);
  const justCrossed80 = !before.threshold_80_reached && after.threshold_80_reached;
  const justTrippedBreaker = !before.circuit_breaker_tripped && after.circuit_breaker_tripped;

  if (justCrossed80) {
    await emitCompanyEvent(projectPath, {
      topic: "budget.threshold_80",
      producer: "spend_ledger",
      payload: {
        date,
        total_usd: after.total_usd,
        daily_cap_usd: after.daily_cap_usd,
        pct_used: after.pct_used,
      },
    }).catch(() => {});
  }

  if (justTrippedBreaker) {
    let pausedScheduleIds: string[] = [];
    if (options.pauseSchedulesCallback) {
      pausedScheduleIds = await options.pauseSchedulesCallback().catch(() => []);
    }
    dbUpsertCircuitBreakerForDate(projectPath, date, {
      tripped_at: new Date().toISOString(),
      total_usd: after.total_usd,
      daily_cap_usd: after.daily_cap_usd,
      pausedScheduleIds,
    });
    after = {
      ...after,
      paused_schedule_ids: pausedScheduleIds,
    };

    await emitCompanyEvent(projectPath, {
      topic: "margin.alert",
      producer: "spend_ledger",
      payload: {
        date,
        reason: "daily_cap_usd_breached",
        total_usd: after.total_usd,
        daily_cap_usd: after.daily_cap_usd,
        paused_schedule_ids: pausedScheduleIds,
      },
    }).catch(() => {});

    if (options.onBreakerTripped) {
      await options.onBreakerTripped(after);
    }
  }

  return { entry, summary: after, justCrossed80, justTrippedBreaker };
}

export interface LlmTokenUsage {
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

let cachedBundledModelCosts: Map<string, { input: number; output: number }> | null = null;

function getBundledModelCostsMap(): Map<string, { input: number; output: number }> {
  if (cachedBundledModelCosts) return cachedBundledModelCosts;
  const map = new Map<string, { input: number; output: number }>();
  try {
    for (const provider of getBundledProviders()) {
      for (const m of getBundledModels(provider)) {
        if (m.cost && typeof m.cost.input === "number" && typeof m.cost.output === "number") {
          const rate = { input: m.cost.input, output: m.cost.output };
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
 * Computes USD spend from real `pi-harness` ModelRegistry per-1M token rates (`$0` for local Ollama/LMStudio models).
 */
export function estimateLlmCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number
): number {
  const raw = String(model || "").trim().toLowerCase();
  if (!raw || raw.startsWith("ollama/") || raw.startsWith("local/") || raw.startsWith("lmstudio/")) {
    return 0;
  }
  const strippedCrbn = raw.replace(/^crbn\//, "");
  const bareModel = strippedCrbn.includes("/") ? strippedCrbn.split("/").slice(1).join("/") : strippedCrbn;
  const catalogMap = getBundledModelCostsMap();
  const exact = catalogMap.get(strippedCrbn) || catalogMap.get(bareModel);
  if (exact) {
    const cost =
      (Math.max(0, promptTokens) / 1_000_000) * exact.input +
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
    (Math.max(0, promptTokens) / 1_000_000) * inPer1M +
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
  const promptTokens = Number(usageRaw.prompt_tokens ?? usageRaw.input_tokens ?? 0) || 0;
  const completionTokens = Number(usageRaw.completion_tokens ?? usageRaw.output_tokens ?? 0) || 0;
  const totalTokens =
    Number(usageRaw.total_tokens ?? promptTokens + completionTokens) ||
    promptTokens + completionTokens;
  if (totalTokens <= 0) return null;
  const model = typeof obj.model === "string" ? obj.model : "unknown";
  return { model, promptTokens, completionTokens, totalTokens };
}
