import * as crypto from "node:crypto";
import {
  validateAgainstProductTruth,
  type ProductTruth,
} from "./product-truth";
import {
  dbInsertAdCampaign,
  dbListAllAdCampaigns,
  dbMutateAdCampaign,
} from "./company-state-db";
import { LOCAL_ENGINEERING_UUID } from "./templates";
import { emitCompanyEvent } from "./company-events";

export type AdPlatform =
  | "meta_ads"
  | "google_ads"
  | "tiktok_ads"
  | "linkedin_ads"
  | "x_ads";

export interface AdKillSwitchConfig {
  max_cpa_usd: number;
  min_ctr_pct_after_1000_impressions: number;
}

export interface AdCampaignPayload {
  name?: string;
  platform: AdPlatform;
  media_paths?: string[];
  headlines?: string[];
  primary_texts?: string[];
  destination_url: string;
  targeting_summary?: string;
  daily_budget_usd: number;
  kill_switch: AdKillSwitchConfig;
  variants?: Array<{ id?: string; name?: string; hook?: string; format?: string }>;
}

export interface PreAdPreflightCheckItem {
  id: string;
  passed: boolean;
  message: string;
}

export interface PreAdPreflightResult {
  passed: boolean;
  checks: PreAdPreflightCheckItem[];
  blockers: string[];
  engineeringWiringTask: {
    title: string;
    description: string;
    priority: "high";
    assignee_agent_id: string;
  } | null;
}

export interface AdVariantRecord {
  id: string;
  name: string;
  hook?: string;
  format?: string;
  status: "PAUSED" | "ACTIVE" | "AUTO_PAUSED";
  pause_reason?: string;
  paused_at?: string;
}

export interface StagedAdCampaignRecord {
  id: string;
  approval_id?: string;
  name: string;
  platform: AdPlatform;
  status: "PAUSED" | "ACTIVE" | "AUTO_PAUSED";
  destination_url: string;
  daily_budget_usd: number;
  kill_switch: AdKillSwitchConfig;
  media_paths: string[];
  headlines: string[];
  primary_texts: string[];
  targeting_summary?: string;
  variants: AdVariantRecord[];
  created_at: string;
  updated_at: string;
}

export interface AdVariantMetricsInput {
  variant_id: string;
  impressions: number;
  clicks: number;
  spend_usd: number;
  conversions: number;
}

export interface AdKillSwitchEvaluation {
  campaign_id: string;
  evaluated: number;
  auto_paused: Array<{
    variant_id: string;
    name: string;
    reason: string;
    ctr_pct: number;
    cpa_usd: number | null;
  }>;
  still_active: string[];
  campaign_status: "PAUSED" | "ACTIVE" | "AUTO_PAUSED";
}

const DEFAULT_DAILY_AD_BUDGET_CAP_USD = 20;

const REQUIRED_PIXEL_BY_PLATFORM: Record<AdPlatform, string> = {
  meta_ads: "meta_pixel",
  google_ads: "google_ads",
  tiktok_ads: "tiktok_pixel",
  linkedin_ads: "linkedin_insight",
  x_ads: "x_pixel",
};

export async function runPreAdPreflightCheck(params: {
  productTruth: ProductTruth;
  campaign: Partial<AdCampaignPayload>;
  maxDailyCapUsd?: number;
  fetchImpl?: typeof fetch;
}): Promise<PreAdPreflightResult> {
  const truth = params.productTruth;
  const campaign = params.campaign || {};
  const maxDailyCap =
    typeof params.maxDailyCapUsd === "number" && params.maxDailyCapUsd > 0
      ? params.maxDailyCapUsd
      : DEFAULT_DAILY_AD_BUDGET_CAP_USD;

  const checks: PreAdPreflightCheckItem[] = [];
  const missingEngineeringItems: string[] = [];

  // 1. Stage guard (cannot launch paid ads in idea_only stage)
  const stageOk = truth.stage !== "idea_only";
  checks.push({
    id: "product_stage",
    passed: stageOk,
    message: stageOk
      ? `Product stage is "${truth.stage}".`
      : `Cannot launch paid ads while product stage is "idea_only". Build and verify the app first.`,
  });

  // 2. Anti-slop & feature/pricing check on ad copy
  const combinedCopy = [
    ...(Array.isArray(campaign.headlines) ? campaign.headlines : []),
    ...(Array.isArray(campaign.primary_texts) ? campaign.primary_texts : []),
  ].join("\n");
  const copyCheck = validateAgainstProductTruth(combinedCopy, truth);
  checks.push({
    id: "ad_copy_truth",
    passed: copyCheck.valid,
    message: copyCheck.valid
      ? "Ad headlines and primary text passed PRODUCT_TRUTH & Zero-Slop checks."
      : copyCheck.violations.map((v) => v.message).join(" | "),
  });

  // 3. Destination URL & landing route check
  const rawDest = typeof campaign.destination_url === "string" ? campaign.destination_url.trim() : "";
  let routeOk = false;
  let destPath = "/";
  if (rawDest) {
    try {
      const parsed = new URL(
        /^https?:\/\//i.test(rawDest) ? rawDest : `https://local.test${rawDest.startsWith("/") ? rawDest : `/${rawDest}`}`
      );
      destPath = parsed.pathname || "/";
      const matchesVerifiedRoute = truth.verified_routes.some(
        (r) => r.kind !== "api" && r.path.replace(/\/+$/, "") === destPath.replace(/\/+$/, "")
      );
      if (matchesVerifiedRoute) {
        routeOk = true;
      } else if (/^https?:\/\//i.test(rawDest) && params.fetchImpl) {
        try {
          const res = await params.fetchImpl(rawDest, {
            method: "GET",
            signal: AbortSignal.timeout(3000),
          });
          routeOk = res.ok;
        } catch {
          routeOk = false;
        }
      }
    } catch {
      routeOk = false;
    }
  }
  checks.push({
    id: "landing_route",
    passed: routeOk,
    message: routeOk
      ? `Destination landing route "${destPath}" verified.`
      : `Destination landing route "${rawDest || "(missing)"}" is not verified in PRODUCT_TRUTH.json verified_routes or returning HTTP 200.`,
  });
  if (!routeOk) {
    missingEngineeringItems.push(
      `Build mobile-clean landing route \`${destPath}\` with UTM capture (\`utm_source\`, \`utm_campaign\`, \`utm_content\`)`
    );
  }

  // 4. Conversion pixel / analytics tracking check
  const platform: AdPlatform = campaign.platform || "meta_ads";
  const requiredPixel = REQUIRED_PIXEL_BY_PLATFORM[platform] || "meta_pixel";
  const installedPixels = Array.isArray(truth.installed_sdks.ad_pixels)
    ? truth.installed_sdks.ad_pixels
    : [];
  const hasPixelOrAnalytics =
    installedPixels.includes(requiredPixel) || Boolean(truth.installed_sdks.analytics);
  checks.push({
    id: "conversion_pixel",
    passed: hasPixelOrAnalytics,
    message: hasPixelOrAnalytics
      ? `Conversion tracking detected (${installedPixels.includes(requiredPixel) ? requiredPixel : truth.installed_sdks.analytics}).`
      : `Missing conversion tracking pixel ("${requiredPixel}") or analytics SDK in installed_sdks.`,
  });
  if (!hasPixelOrAnalytics) {
    missingEngineeringItems.push(
      `Wire \`${requiredPixel}\` (or PostHog conversion event) into \`index.html\` / signup funnel`
    );
  }

  // 5. Daily budget cap & kill-switch rules
  const dailyBudget = Number(campaign.daily_budget_usd);
  const budgetOk =
    Number.isFinite(dailyBudget) && dailyBudget > 0 && dailyBudget <= maxDailyCap;
  checks.push({
    id: "daily_budget_cap",
    passed: budgetOk,
    message: budgetOk
      ? `Daily budget $${dailyBudget.toFixed(2)}/day is within the $${maxDailyCap.toFixed(2)}/day cap.`
      : `Daily budget (${Number.isFinite(dailyBudget) ? `$${dailyBudget}` : "missing"}) must be > $0 and <= $${maxDailyCap}/day cap.`,
  });

  const ks = campaign.kill_switch;
  const killSwitchOk = Boolean(
    ks &&
      typeof ks.max_cpa_usd === "number" &&
      ks.max_cpa_usd > 0 &&
      typeof ks.min_ctr_pct_after_1000_impressions === "number" &&
      ks.min_ctr_pct_after_1000_impressions > 0
  );
  checks.push({
    id: "kill_switch_rules",
    passed: killSwitchOk,
    message: killSwitchOk
      ? `Kill-switch configured (max CPA $${ks!.max_cpa_usd}, min CTR ${ks!.min_ctr_pct_after_1000_impressions}% after 1,000 impressions).`
      : "Kill-switch thresholds (max_cpa_usd and min_ctr_pct_after_1000_impressions) are required before launching paid ads.",
  });

  const blockers = checks.filter((c) => !c.passed).map((c) => c.message);
  const engineeringWiringTask =
    missingEngineeringItems.length > 0
      ? {
          title: `Wire ad landing page & ${requiredPixel} for ${platform}`,
          description: `Pre-ad launch preflight blocked. Complete before launching paid ads:\n${missingEngineeringItems
            .map((item) => `- ${item}`)
            .join("\n")}`,
          priority: "high" as const,
          assignee_agent_id: LOCAL_ENGINEERING_UUID,
        }
      : null;

  return {
    passed: blockers.length === 0,
    checks,
    blockers,
    engineeringWiringTask,
  };
}

export async function listAdCampaigns(projectPath: string): Promise<StagedAdCampaignRecord[]> {
  return dbListAllAdCampaigns<StagedAdCampaignRecord>(projectPath);
}

export async function stageAdCampaign(
  projectPath: string,
  payload: AdCampaignPayload,
  approvalId?: string
): Promise<StagedAdCampaignRecord> {
  // Insert directly into SQLite ad_campaigns table without clobbering concurrent campaigns

  const now = new Date().toISOString();
  const variants: AdVariantRecord[] =
    Array.isArray(payload.variants) && payload.variants.length > 0
      ? payload.variants.map((v, idx) => ({
          id: v.id || `var_${idx + 1}`,
          name: v.name || `Hook Variant ${idx + 1}`,
          hook: v.hook,
          format: v.format || (idx % 2 === 0 ? "9:16" : "4:5"),
          status: "PAUSED",
        }))
      : (payload.headlines || ["Primary Hook"]).slice(0, 6).map((h, idx) => ({
          id: `var_${idx + 1}`,
          name: `Variant ${idx + 1}`,
          hook: h,
          format: idx % 2 === 0 ? "9:16" : "4:5",
          status: "PAUSED",
        }));

  const record: StagedAdCampaignRecord = {
    id: `camp_${crypto.randomBytes(5).toString("hex")}`,
    ...(approvalId ? { approval_id: approvalId } : {}),
    name: payload.name?.trim() || `${payload.platform} Campaign`,
    platform: payload.platform,
    status: "PAUSED",
    destination_url: payload.destination_url,
    daily_budget_usd: payload.daily_budget_usd,
    kill_switch: payload.kill_switch,
    media_paths: Array.isArray(payload.media_paths) ? payload.media_paths : [],
    headlines: Array.isArray(payload.headlines) ? payload.headlines : [],
    primary_texts: Array.isArray(payload.primary_texts) ? payload.primary_texts : [],
    targeting_summary: payload.targeting_summary,
    variants,
    created_at: now,
    updated_at: now,
  };

  dbInsertAdCampaign(projectPath, record);
  return record;
}

export async function activateAdCampaignByApproval(
  projectPath: string,
  approvalId: string
): Promise<StagedAdCampaignRecord | null> {
  return dbMutateAdCampaign<StagedAdCampaignRecord, StagedAdCampaignRecord>(
    projectPath,
    (c) => c.approval_id === approvalId || c.id === approvalId,
    (campaign) => {
      const now = new Date().toISOString();
      const updated: StagedAdCampaignRecord = {
        ...campaign,
        status: "ACTIVE",
        variants: campaign.variants.map((v) =>
          v.status === "PAUSED" ? { ...v, status: "ACTIVE" } : v
        ),
        updated_at: now,
      };
      return { updatedCampaign: updated, result: updated };
    }
  );
}

/**
 * Yellow-Gate protective action: auto-pauses active ad variants breaching CPA/CTR thresholds.
 */
export async function evaluateAdKillSwitch(
  projectPath: string,
  campaignId: string,
  metrics: AdVariantMetricsInput[],
  options?: { emitEvent?: boolean }
): Promise<AdKillSwitchEvaluation | null> {
  const evalOutcome = dbMutateAdCampaign<StagedAdCampaignRecord, AdKillSwitchEvaluation>(
    projectPath,
    (c) => c.id === campaignId,
    (campaign) => {
      const { max_cpa_usd, min_ctr_pct_after_1000_impressions } = campaign.kill_switch;
      const metricsByVariant = new Map(metrics.map((m) => [m.variant_id, m]));
      const now = new Date().toISOString();
      const autoPaused: AdKillSwitchEvaluation["auto_paused"] = [];
      const stillActive: string[] = [];

  const nextVariants: AdVariantRecord[] = campaign.variants.map((variant) => {
    const m = metricsByVariant.get(variant.id);
    if (!m || variant.status !== "ACTIVE") {
      if (variant.status === "ACTIVE") stillActive.push(variant.id);
      return variant;
    }

    const ctrPct = m.impressions > 0 ? (m.clicks / m.impressions) * 100 : 0;
    const cpaUsd = m.conversions > 0 ? m.spend_usd / m.conversions : null;
    let reason: string | null = null;

    if (m.impressions >= 1000 && ctrPct < min_ctr_pct_after_1000_impressions) {
      reason = `CTR ${ctrPct.toFixed(2)}% fell below ${min_ctr_pct_after_1000_impressions}% threshold after ${m.impressions} impressions`;
    } else if (cpaUsd !== null && cpaUsd > max_cpa_usd) {
      reason = `CPA $${cpaUsd.toFixed(2)} exceeded $${max_cpa_usd.toFixed(2)} limit`;
    } else if (m.conversions === 0 && m.spend_usd >= max_cpa_usd * 2) {
      reason = `Spent $${m.spend_usd.toFixed(2)} with 0 conversions (>= 2x max CPA $${max_cpa_usd.toFixed(2)})`;
    }

    if (reason) {
      autoPaused.push({
        variant_id: variant.id,
        name: variant.name,
        reason,
        ctr_pct: Number(ctrPct.toFixed(2)),
        cpa_usd: cpaUsd !== null ? Number(cpaUsd.toFixed(2)) : null,
      });
      return {
        ...variant,
        status: "AUTO_PAUSED",
        pause_reason: reason,
        paused_at: now,
      };
    }

    stillActive.push(variant.id);
    return variant;
  });

  const nextStatus: StagedAdCampaignRecord["status"] =
    nextVariants.length > 0 && nextVariants.every((v) => v.status !== "ACTIVE") && autoPaused.length > 0
      ? "AUTO_PAUSED"
      : campaign.status;

      const updatedCampaign: StagedAdCampaignRecord = {
        ...campaign,
        status: nextStatus,
        variants: nextVariants,
        updated_at: now,
      };
      return {
        updatedCampaign,
        result: {
          campaign_id: campaign.id,
          evaluated: metrics.length,
          auto_paused: autoPaused,
          still_active: stillActive,
          campaign_status: nextStatus,
        },
      };
    }
  );
  if (!evalOutcome) return null;
  const { auto_paused: autoPaused } = evalOutcome;
  const campaign = dbListAllAdCampaigns<StagedAdCampaignRecord>(projectPath).find(
    (c) => c.id === campaignId
  )!;
  if (autoPaused.length > 0 && options?.emitEvent !== false) {
    await emitCompanyEvent(projectPath, {
      topic: "ad.kill_switch_triggered",
      producer: "growth",
      payload: {
        campaign_id: campaign.id,
        platform: campaign.platform,
        auto_paused: autoPaused,
      },
    }).catch(() => {});
  }
  return evalOutcome;
}
