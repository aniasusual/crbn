import type { ProductTruth } from "./product-truth";
import { LOCAL_ENGINEERING_UUID } from "./templates";

export type CapabilityReadinessState = "READY" | "DRAFT_ONLY" | "DORMANT";

export interface CapabilitySlotSpec {
  slot: string;
  label: string;
  agents: string[];
  providers: string[];
  localNative?: boolean;
  dormantWhenDisconnected?: boolean;
  zeroAccountDescription: string;
}

export interface CapabilitySlotStatus {
  slot: string;
  label: string;
  agents: string[];
  status: CapabilityReadinessState;
  connectedProviders: string[];
  availableProviders: string[];
  note: string;
}

export interface MissingSdkWiringAction {
  id: string;
  label: string;
  department: "growth" | "finance" | "product" | "engineering";
  taskTitle: string;
  taskDescription: string;
  assignee_agent_id: string;
}

export interface CompanyReadinessReport {
  computed_at: string;
  stage: string;
  live_url: string | null;
  connectedIntegrations: string[];
  slots: CapabilitySlotStatus[];
  agentReadiness: Record<string, CapabilityReadinessState>;
  missingSdks: MissingSdkWiringAction[];
  summary: {
    ready: number;
    draftOnly: number;
    dormant: number;
  };
}

export const CAPABILITY_SLOT_SPECS: CapabilitySlotSpec[] = [
  {
    slot: "llm_inference",
    label: "LLM Inference",
    agents: ["ops", "product", "qa", "changelog", "growth", "copywriter", "creative", "sales", "support", "finance"],
    providers: ["crbn_gateway"],
    localNative: true,
    zeroAccountDescription: "Synced via CRBN Model Gateway",
  },
  {
    slot: "demo_and_graphics",
    label: "Demo Videos & Graphics",
    agents: ["creative", "growth", "product", "sales", "changelog", "qa"],
    providers: ["gemini"],
    localNative: true,
    zeroAccountDescription: "Local Chromium + FFmpeg .mp4 & PNG/PDF carousels",
  },
  {
    slot: "social_research",
    label: "Social & Ad Research",
    agents: ["growth", "product"],
    providers: ["scrapecreators", "brightdata", "apify", "composio_search"],
    localNative: true,
    zeroAccountDescription:
      "Built-in REM free collectors (GTM pixels, sitemaps, Wayback, Apple Ads, HN); add SCRAPECREATORS_API_KEY for Meta/Google/LinkedIn ads & social",
  },
  {
    slot: "lead_prospecting",
    label: "ICP Lead Prospecting",
    agents: ["sales"],
    providers: ["hubspot", "attio", "apollo"],
    localNative: true,
    zeroAccountDescription: "Built-in crbn_leads tool + .80degrees/company.sqlite",
  },
  {
    slot: "social_publishing",
    label: "Social Publishing",
    agents: ["copywriter"],
    providers: ["twitter", "linkedin", "reddit", "youtube", "instagram", "tiktok", "discord"],
    zeroAccountDescription: "Stage launch kits on Blackboard with 1-click Connect & Publish",
  },
  {
    slot: "paid_ads",
    label: "Paid Ads",
    agents: ["growth"],
    providers: ["meta_ads", "google_ads", "tiktok_ads", "linkedin_ads", "x_ads"],
    zeroAccountDescription: "Stage PAUSED ad matrix on Blackboard with 1-click Connect & Launch",
  },
  {
    slot: "email_outreach",
    label: "Email & Lifecycle",
    agents: ["copywriter", "sales"],
    providers: ["gmail", "resend", "loops"],
    zeroAccountDescription: "Stage email sequences on Blackboard with 1-click Connect & Send",
  },
  {
    slot: "support_inbox",
    label: "Support Inbox Triggers",
    agents: ["support"],
    providers: ["discord", "slack", "zendesk", "intercom", "gmail"],
    dormantWhenDisconnected: true,
    zeroAccountDescription: "Inbound triggers paused (DORMANT) until support channel connected; manual triage works anytime",
  },
  {
    slot: "billing_metrics",
    label: "Billing & MRR",
    agents: ["finance"],
    providers: ["stripe"],
    zeroAccountDescription: "Local spend ledger & package.json legal/subprocessor audit",
  },
];

export function extractValidConnectedIntegrations(rawConnections: unknown): string[] {
  const list = Array.isArray(rawConnections)
    ? rawConnections
    : rawConnections &&
      typeof rawConnections === "object" &&
      "connections" in rawConnections &&
      Array.isArray(rawConnections.connections)
    ? rawConnections.connections
    : [];

  const connected = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const flags =
      rec.flags && typeof rec.flags === "object" ? (rec.flags as Record<string, unknown>) : null;
    if (flags && flags.is_valid === false) continue;
    const key =
      (typeof rec.integration_key === "string" && rec.integration_key) ||
      (typeof rec.integration === "string" && rec.integration) ||
      (typeof rec.slug === "string" && rec.slug) ||
      "";
    const norm = key.trim().toLowerCase();
    if (norm) connected.add(norm);
  }
  return Array.from(connected).sort();
}

export function buildMissingSdkActions(truth?: ProductTruth | null): MissingSdkWiringAction[] {
  if (!truth) return [];
  const sdks = truth.installed_sdks;
  const actions: MissingSdkWiringAction[] = [];

  if (!sdks.analytics) {
    actions.push({
      id: "wire_analytics",
      label: "Wire Product Analytics",
      department: "product",
      taskTitle: "Wire product analytics and UTM attribution",
      taskDescription:
        "Instrument privacy-safe product analytics and UTM attribution matched to the application stack (ask the founder for preferred analytics provider and API key if unconfigured).",
      assignee_agent_id: LOCAL_ENGINEERING_UUID,
    });
  }
  if (!sdks.error_monitoring) {
    actions.push({
      id: "wire_sentry",
      label: "Wire Error Monitoring",
      department: "engineering",
      taskTitle: "Wire runtime error monitoring",
      taskDescription:
        "Add runtime error boundary and exception monitoring matched to the application stack (guarded by environment DSN).",
      assignee_agent_id: LOCAL_ENGINEERING_UUID,
    });
  }
  if (!sdks.payments && truth.pricing_tiers.length > 0) {
    actions.push({
      id: "wire_stripe",
      label: "Wire Payment Checkout",
      department: "finance",
      taskTitle: "Wire payment checkout & webhook verification",
      taskDescription:
        "Implement checkout session creation and cryptographic webhook verification matched to the project's pricing tiers and chosen payment provider.",
      assignee_agent_id: LOCAL_ENGINEERING_UUID,
    });
  }
  if (!sdks.has_og_tags) {
    actions.push({
      id: "wire_og_tags",
      label: "Add Open Graph & Social Meta Tags",
      department: "growth",
      taskTitle: "Add Open Graph (og:title, og:description, og:image) & Twitter card tags",
      taskDescription:
        "Update index.html with product-grounded og:title, og:description, og:image, and twitter:card meta tags.",
      assignee_agent_id: LOCAL_ENGINEERING_UUID,
    });
  }
  if (!sdks.has_llms_txt) {
    actions.push({
      id: "wire_llms_txt",
      label: "Add public/llms.txt",
      department: "growth",
      taskTitle: "Add public/llms.txt for AI search discovery",
      taskDescription:
        "Create public/llms.txt describing verified routes, features, and pricing from PRODUCT_TRUTH.json for AI crawlers.",
      assignee_agent_id: LOCAL_ENGINEERING_UUID,
    });
  }
  if (!Array.isArray(sdks.ad_pixels) || sdks.ad_pixels.length === 0) {
    actions.push({
      id: "wire_ad_pixel",
      label: "Wire Conversion Ad Pixel",
      department: "growth",
      taskTitle: "Wire ad conversion pixel & UTM capture on landing pages",
      taskDescription:
        "Add environment-gated Meta Pixel / Google Tag conversion event snippet and persist utm_source, utm_campaign, utm_content through signup.",
      assignee_agent_id: LOCAL_ENGINEERING_UUID,
    });
  }

  return actions;
}

export function computeCompanyReadiness(params: {
  connectedIntegrations: string[];
  productTruth?: ProductTruth | null;
}): CompanyReadinessReport {
  const connectedSet = new Set(
    params.connectedIntegrations.map((c) => c.trim().toLowerCase()).filter(Boolean)
  );

  const slots: CapabilitySlotStatus[] = CAPABILITY_SLOT_SPECS.map((spec) => {
    const matched = spec.providers.filter((p) => connectedSet.has(p.toLowerCase()));
    let status: CapabilityReadinessState;
    if (spec.localNative || matched.length > 0) {
      status = "READY";
    } else if (spec.dormantWhenDisconnected) {
      status = "DORMANT";
    } else {
      status = "DRAFT_ONLY";
    }
    return {
      slot: spec.slot,
      label: spec.label,
      agents: spec.agents,
      status,
      connectedProviders: matched,
      availableProviders: spec.providers,
      note:
        matched.length > 0
          ? `Connected: ${matched.join(", ")}`
          : spec.zeroAccountDescription,
    };
  });

  // Compute worst-case / operational state per agent: READY > DRAFT_ONLY > DORMANT for external capabilities
  const agentReadiness: Record<string, CapabilityReadinessState> = {};
  const rank: Record<CapabilityReadinessState, number> = {
    DORMANT: 0,
    DRAFT_ONLY: 1,
    READY: 2,
  };
  for (const slot of slots) {
    if (slot.slot === "llm_inference") continue;
    for (const agentId of slot.agents) {
      const current = agentReadiness[agentId];
      if (!current || rank[slot.status] > rank[current]) {
        agentReadiness[agentId] = slot.status;
      }
    }
  }
  agentReadiness.ops = "READY";
  agentReadiness.changelog = "READY";

  const summary = {
    ready: slots.filter((s) => s.status === "READY").length,
    draftOnly: slots.filter((s) => s.status === "DRAFT_ONLY").length,
    dormant: slots.filter((s) => s.status === "DORMANT").length,
  };

  return {
    computed_at: new Date().toISOString(),
    stage: params.productTruth?.stage || "idea_only",
    live_url: params.productTruth?.live_url || null,
    connectedIntegrations: Array.from(connectedSet).sort(),
    slots,
    agentReadiness,
    missingSdks: buildMissingSdkActions(params.productTruth),
    summary,
  };
}
