import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import {
  computeCompanyReadiness,
  extractValidConnectedIntegrations,
} from "../src/company/readiness-service";
import {
  activateAdCampaignByApproval,
  evaluateAdKillSwitch,
  listAdCampaigns,
  runPreAdPreflightCheck,
  stageAdCampaign,
  type AdCampaignPayload,
} from "../src/company/ads-guard";
import { buildProjectContextBundle } from "../src/company/project-context";
import { companyService } from "../src/company/company-service";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { BASELINE_COMPANY_AGENTS, LOCAL_ENGINEERING_UUID } from "../src/company/templates";

describe("WP5: Readiness Machine, Pre-Ad Preflight, Staged Campaign Lifecycle & CTR/CPA Kill-Switch", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-wp5-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("computes DORMANT / DRAFT_ONLY / READY capability slots and 1-click missing SDK wiring tasks", async () => {
    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({ name: "chairpulse", dependencies: { react: "^19.0.0" } }),
      "utf-8"
    );
    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");

    // Day-1 Zero-Account Mode: zero connected external providers
    const day1 = computeCompanyReadiness({
      connectedIntegrations: [],
      productTruth: bundle.productTruth,
    });
    const slotById = Object.fromEntries(day1.slots.map((s) => [s.slot, s.status]));
    expect(slotById.llm_inference).toBe("READY");
    expect(slotById.demo_and_graphics).toBe("READY");
    expect(slotById.social_research).toBe("READY");
    expect(slotById.lead_prospecting).toBe("READY");
    expect(slotById.social_publishing).toBe("DRAFT_ONLY");
    expect(slotById.paid_ads).toBe("DRAFT_ONLY");
    expect(slotById.email_outreach).toBe("DRAFT_ONLY");
    expect(slotById.billing_metrics).toBe("DRAFT_ONLY");
    expect(slotById.support_inbox).toBe("DORMANT");
    expect(day1.missingSdks.some((s) => s.id === "wire_analytics")).toBe(true);
    expect(day1.missingSdks.some((s) => s.id === "wire_ad_pixel")).toBe(true);
    expect(day1.missingSdks[0]?.assignee_agent_id).toBe(LOCAL_ENGINEERING_UUID);

    // Connecting valid twitter + meta_ads + discord flips those slots to READY; invalid connections ignored
    const validKeys = extractValidConnectedIntegrations({
      connections: [
        { integration_key: "twitter", flags: { is_valid: true } },
        { integration_key: "meta_ads", flags: { is_valid: true } },
        { integration_key: "discord", flags: { is_valid: true } },
        { integration_key: "stripe", flags: { is_valid: false } },
      ],
    });
    expect(validKeys).toEqual(["discord", "meta_ads", "twitter"]);

    const connected = computeCompanyReadiness({
      connectedIntegrations: validKeys,
      productTruth: bundle.productTruth,
    });
    const connectedMap = Object.fromEntries(connected.slots.map((s) => [s.slot, s.status]));
    expect(connectedMap.social_publishing).toBe("READY");
    expect(connectedMap.paid_ads).toBe("READY");
    expect(connectedMap.support_inbox).toBe("READY");
    expect(connectedMap.billing_metrics).toBe("DRAFT_ONLY");

    // Verify expanded connector slots on templates
    const growth = BASELINE_COMPANY_AGENTS.find((a) => a.id === "growth")!;
    const copywriter = BASELINE_COMPANY_AGENTS.find((a) => a.id === "copywriter")!;
    expect(growth.connections.some((c) => c.key === "paid-ads-channels")).toBe(true);
    expect(
      copywriter.connections[0]?.options.some((o) => o.integration === "instagram")
    ).toBe(true);
    expect(
      copywriter.connections[0]?.options.some((o) => o.integration === "resend")
    ).toBe(true);
  });

  test("blocks paid ad preflight when pixel/route/budget/copy fail and generates 1-click Engineering wiring task", async () => {
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, ".80degrees_checkpoints.json"),
      JSON.stringify({
        steps: [{ step_number: 1, prompt: "Build dental SMS reminder app", commit_hash: "abc12345" }],
      }),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({ name: "chairpulse", dependencies: { react: "^19.0.0" } }),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "App.tsx"),
      `export default function App() { return <Routes><Route path="/" element={<Home />} /></Routes>; }`,
      "utf-8"
    );

    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");

    // Missing /lp/dental-sms route, missing meta_pixel, slop copy, and budget > $20 cap -> blocked
    const blocked = await runPreAdPreflightCheck({
      productTruth: bundle.productTruth,
      campaign: {
        platform: "meta_ads",
        destination_url: "https://chairpulse.app/lp/dental-sms",
        headlines: ["Unlock seamless dental reminders"],
        primary_texts: ["Stop losing chairs."],
        daily_budget_usd: 50,
        kill_switch: { max_cpa_usd: 35, min_ctr_pct_after_1000_impressions: 1.0 },
      },
    });
    expect(blocked.passed).toBe(false);
    expect(blocked.checks.find((c) => c.id === "landing_route")?.passed).toBe(false);
    expect(blocked.checks.find((c) => c.id === "conversion_pixel")?.passed).toBe(false);
    expect(blocked.checks.find((c) => c.id === "daily_budget_cap")?.passed).toBe(false);
    expect(blocked.checks.find((c) => c.id === "ad_copy_truth")?.passed).toBe(false);
    expect(blocked.engineeringWiringTask).not.toBeNull();
    expect(blocked.engineeringWiringTask!.assignee_agent_id).toBe(LOCAL_ENGINEERING_UUID);
    expect(blocked.engineeringWiringTask!.description).toContain("meta_pixel");

    // Wire landing route + Meta Pixel -> preflight passes cleanly
    await fs.writeFile(
      path.join(tempDir, "index.html"),
      `<html><head><title>ChairPulse</title><script>fbq('init','12345');</script></head><body></body></html>`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "App.tsx"),
      `export default function App() { return <Routes><Route path="/" element={<Home />} /><Route path="/lp/dental-sms" element={<Landing />} /></Routes>; }`,
      "utf-8"
    );
    const readyBundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
    const passed = await runPreAdPreflightCheck({
      productTruth: readyBundle.productTruth,
      campaign: {
        platform: "meta_ads",
        destination_url: "https://chairpulse.app/lp/dental-sms",
        headlines: ["Cut dental no-shows with 2-way SMS"],
        primary_texts: ["Backfill canceled chairs in 2 taps."],
        daily_budget_usd: 15,
        kill_switch: { max_cpa_usd: 35, min_ctr_pct_after_1000_impressions: 1.0 },
      },
    });
    expect(passed.passed).toBe(true);
    expect(passed.blockers).toEqual([]);
    expect(passed.engineeringWiringTask).toBeNull();
  });

  test("enforces preflight on POST /approvals, stages PAUSED -> ACTIVE on Founder approval, and auto-pauses breaching variants via kill-switch", async () => {
    const company = await companyService.initializeCompany(tempDir, "chairpulse");
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, ".80degrees_checkpoints.json"),
      JSON.stringify({
        steps: [{ step_number: 1, prompt: "Build ChairPulse", commit_hash: "abc12345" }],
      }),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "index.html"),
      `<html><head><title>ChairPulse</title></head><body></body></html>`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "App.tsx"),
      `export default function App() { return <Routes><Route path="/" element={<Home />} /></Routes>; }`,
      "utf-8"
    );

    const adPayload: AdCampaignPayload = {
      name: "Dental No-Show Launch",
      platform: "meta_ads",
      destination_url: "https://chairpulse.app/",
      headlines: ["Stop losing $1,000/wk to empty chairs", "2-way SMS waitlist backfill", "Built for 3-chair clinics"],
      primary_texts: ["Fill canceled appointments automatically."],
      media_paths: ["agent-files/artifacts/growth/demo-9x16.mp4"],
      daily_budget_usd: 18,
      kill_switch: { max_cpa_usd: 40, min_ctr_pct_after_1000_impressions: 1.0 },
    };

    // 1. Without pixel, POST /approvals for launch_ad_campaign is code-blocked with HTTP 422
    const blockedRes = await companyService.proxyBlackboardRequest(
      tempDir,
      "/approvals",
      "POST",
      {
        action_type: "launch_ad_campaign",
        payload: adPayload,
      }
    );
    expect(blockedRes.status).toBe(422);

    // 2. Stage campaign in STAGED_DRAFT state, activate live when connected, then evaluate kill-switch
    const staged = await stageAdCampaign(tempDir, adPayload, "appr-ad-001");
    expect(staged.status).toBe("STAGED_DRAFT");
    expect(staged.variants.length).toBe(3);
    expect(staged.variants.every((v) => v.status === "PAUSED")).toBe(true);

    const activated = await activateAdCampaignByApproval(tempDir, "appr-ad-001", {
      providerConnected: true,
      externalCampaignId: "meta_camp_99",
    });
    expect(activated?.status).toBe("LIVE_ON_PLATFORM");
    expect(activated?.variants.every((v) => v.status === "ACTIVE")).toBe(true);

    // Evaluate metrics: var_1 low CTR (0.4% after 1200 impr), var_2 high CPA ($65 > $40), var_3 healthy (CTR 2.3%, CPA $18)
    const ksRes = await evaluateAdKillSwitch(tempDir, staged.id, [
      { variant_id: "var_1", impressions: 1200, clicks: 5, spend_usd: 22, conversions: 1 },
      { variant_id: "var_2", impressions: 900, clicks: 18, spend_usd: 65, conversions: 1 },
      { variant_id: "var_3", impressions: 1500, clicks: 35, spend_usd: 36, conversions: 2 },
    ]);
    expect(ksRes).not.toBeNull();
    expect(ksRes!.auto_paused.map((p) => p.variant_id)).toEqual(["var_1", "var_2"]);
    expect(ksRes!.still_active).toEqual(["var_3"]);
    expect(ksRes!.campaign_status).toBe("LIVE_ON_PLATFORM");

    // Verify persisted state reflects AUTO_PAUSED variants
    const persisted = await listAdCampaigns(tempDir);
    expect(persisted[0]?.variants.find((v) => v.id === "var_1")?.status).toBe("AUTO_PAUSED");
    expect(persisted[0]?.variants.find((v) => v.id === "var_2")?.status).toBe("AUTO_PAUSED");
    expect(persisted[0]?.variants.find((v) => v.id === "var_3")?.status).toBe("ACTIVE");

    // Verify unconnected approval resolve via proxyBlackboardRequest marks APPROVED_READY_TO_EXPORT (never fake ACTIVE)
    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    const origDispatch = agentaProvisioner.dispatchAgentTurn.bind(agentaProvisioner);
    const staged2 = await stageAdCampaign(tempDir, adPayload, "appr-ad-002");
    agentaProvisioner.callBlackboardApi = (async () => ({
      status: 200,
      data: {
        approval: {
          id: "appr-ad-002",
          action_type: "launch_ad_campaign",
          status: "approved",
          payload: adPayload,
          agent_id: company.agents.find((a) => a.id === "growth")?.workflowId,
        },
      },
    })) as typeof agentaProvisioner.callBlackboardApi;
    agentaProvisioner.dispatchAgentTurn = (async () => ({
      dispatched: true,
      agentId: "growth",
      agentName: "Growth Lead",
      sessionId: "sess-growth",
    })) as typeof agentaProvisioner.dispatchAgentTurn;

    try {
      const resolved = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals/appr-ad-002/resolve",
        "POST",
        { status: "approved" }
      );
      expect(resolved.status).toBe(200);
      const after = (await listAdCampaigns(tempDir)).find((c) => c.id === staged2.id);
      expect(after?.status).toBe("APPROVED_READY_TO_EXPORT");
      expect(after?.launch_pack_path).toContain("variants-upload.csv");
    } finally {
      agentaProvisioner.callBlackboardApi = origCallBb;
      agentaProvisioner.dispatchAgentTurn = origDispatch;
    }
  });
});
