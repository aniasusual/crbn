import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  evaluateAdKillSwitch,
  listAdCampaigns,
  stageAdCampaign,
  type AdCampaignPayload,
} from "../src/company/ads-guard";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { closeCompanyStateDb, dbGetExecutionReceipt } from "../src/company/company-state-db";
import { companyService } from "../src/company/company-service";
import {
  suppressLead,
  upsertLeads,
  validateOutreachCampaignPayload,
} from "../src/company/leads-service";
import { buildProjectContextBundle } from "../src/company/project-context";
import { BASELINE_COMPANY_AGENTS, LOCAL_ENGINEERING_UUID } from "../src/company/templates";

describe("Step 3: Honest Campaign States, Deterministic Approval Execution & Pre-Approval Outreach QA", () => {
  let tempDir: string;
  let origFetch: typeof globalThis.fetch;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-step3-test-"));
    origFetch = globalThis.fetch;

    await fs.mkdir(path.join(tempDir, "frontend", "src"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "agent-files", "artifacts", "growth"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "agent-files", "artifacts", "growth", "demo-9x16.mp4"),
      "fake-mp4-bytes",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify(
        {
          name: "pulseboard",
          dependencies: { react: "^19.0.0", stripe: "^17.0.0" },
        },
        null,
        2
      ),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "frontend", "src", "App.tsx"),
      `
      export function Landing() {
        return (
          <main>
            <script>fbq('init', '123456');</script>
            <h1>PulseBoard — $29/mo</h1>
            <a href="/signup?utm_source=meta&utm_campaign=launch">Start trial</a>
          </main>
        );
      }
      `,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify(
        {
          agentaProjectId: "00000000-0000-0000-0000-000000000333",
          agentaApiKey: "ag-test-step3",
          projectName: "pulseboard",
          projectPath: tempDir,
          createdAt: new Date().toISOString(),
          autoTriggerOnCommit: true,
          autoTriggerAgents: true,
          liveUrl: "https://pulseboard.example.com",
          agents: BASELINE_COMPANY_AGENTS.map((b) => ({
            id: b.id,
            name: b.name,
            role: b.role,
            department: b.department,
            initials: b.initials,
            color: b.color,
            workflowId: b.isEngineering ? LOCAL_ENGINEERING_UUID : `wf-${b.id}`,
            workflowSlug: `company-${b.id}`,
            isEngineering: Boolean(b.isEngineering),
          })),
        },
        null,
        2
      ),
      "utf-8"
    );
    await buildProjectContextBundle(tempDir, "pulseboard");
  });

  afterEach(async () => {
    globalThis.fetch = origFetch;
    closeCompanyStateDb(tempDir);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("1. Honest Ad Campaign States: unconnected approval exports CSV Launch Pack + skips wasted LLM turn; connected approval marks LIVE_ON_PLATFORM", async () => {
    const adPayload: AdCampaignPayload = {
      name: "PulseBoard Q2 Founder Paid Social",
      platform: "meta_ads",
      destination_url: "https://pulseboard.example.com/signup",
      media_paths: ["agent-files/artifacts/growth/demo-9x16.mp4"],
      headlines: ["Stop losing deals in stale spreadsheets", "Live revenue pulse in 60 seconds"],
      primary_texts: ["Sync Stripe + CRM signals into one live board for $29/mo."],
      daily_budget_usd: 20,
      kill_switch: { max_cpa_usd: 45, min_ctr_pct_after_1000_impressions: 1.0 },
    };

    const stagedDraft = await stageAdCampaign(tempDir, adPayload, "appr-meta-draft");
    expect(stagedDraft.status).toBe("STAGED_DRAFT");
    expect(stagedDraft.variants[0]?.utm_url).toContain("utm_source=meta");
    expect(stagedDraft.variants[0]?.utm_url).toContain("utm_medium=paid_social");

    let llmDispatches = 0;
    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    const origDispatch = agentaProvisioner.dispatchAgentTurn.bind(agentaProvisioner);

    // Mock Agenta /tools/connections/query returning NO connected integrations
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/tools/connections/query")) {
        return Response.json({ connections: [] }, { status: 200 });
      }
      return Response.json({}, { status: 200 });
    }) as unknown as typeof fetch;

    agentaProvisioner.callBlackboardApi = (async () => ({
      status: 200,
      data: {
        approval: {
          id: "appr-meta-draft",
          action_type: "launch_ad_campaign",
          status: "approved",
          payload: adPayload,
          agent_id: "wf-growth",
        },
      },
    })) as typeof agentaProvisioner.callBlackboardApi;
    agentaProvisioner.dispatchAgentTurn = (async () => {
      llmDispatches++;
      return { dispatched: true, agentId: "growth", sessionId: "sess-1" };
    }) as typeof agentaProvisioner.dispatchAgentTurn;

    try {
      const resDraft = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals/appr-meta-draft/resolve",
        "POST",
        { status: "approved" }
      );
      expect(resDraft.status).toBe(200);
      expect(llmDispatches).toBe(0); // ZERO wasted LLM turns when ad account is unconnected!

      const receipt = dbGetExecutionReceipt(tempDir, "appr-meta-draft");
      expect(receipt).not.toBeNull();
      expect(receipt?.mode).toBe("draft_only");
      expect(receipt?.status).toBe("approved_ready_to_export");
      expect(receipt?.launch_pack_path).toContain("variants-upload.csv");

      const csvAbs = path.join(tempDir, receipt!.launch_pack_path!);
      const csvText = await fs.readFile(csvAbs, "utf-8");
      expect(csvText).toContain("destination_utm_url");
      expect(csvText).toContain("utm_source=meta");
      expect(csvText).toContain("Stop losing deals in stale spreadsheets");

      const campaignsAfterDraft = await listAdCampaigns(tempDir);
      const cDraft = campaignsAfterDraft.find((c) => c.id === stagedDraft.id)!;
      expect(cDraft.status).toBe("APPROVED_READY_TO_EXPORT");
      expect(cDraft.variants.every((v) => v.status === "READY_TO_EXPORT")).toBe(true);

      // Even in APPROVED_READY_TO_EXPORT mode, pasting/importing CSV metrics triggers the CPA/CTR kill-switch!
      const ksExported = await evaluateAdKillSwitch(tempDir, cDraft.id, [
        { variant_id: "var_1", impressions: 1500, clicks: 4, spend_usd: 30, conversions: 1 },
      ]);
      expect(ksExported?.auto_paused.map((v) => v.variant_id)).toEqual(["var_1"]);

      // Now connect `meta_ads` + supply a Composio action -> verify deterministic LIVE_ON_PLATFORM execution!
      const stagedLive = await stageAdCampaign(tempDir, adPayload, "appr-meta-live");
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/tools/connections/query")) {
          return Response.json(
            { connections: [{ integration_key: "meta_ads", slug: "conn_meta_1", flags: { is_active: true, is_valid: true } }] },
            { status: 200 }
          );
        }
        if (url.includes("/tools/call")) {
          return Response.json(
            {
              ok: true,
              data: {
                campaign_id: "meta_act_88421",
                url: "https://business.facebook.com/adsmanager/manage/campaigns?act=88421",
              },
            },
            { status: 200 }
          );
        }
        return Response.json({}, { status: 200 });
      }) as unknown as typeof fetch;

      agentaProvisioner.callBlackboardApi = (async () => ({
        status: 200,
        data: {
          approval: {
            id: "appr-meta-live",
            action_type: "launch_ad_campaign",
            status: "approved",
            payload: {
              ...adPayload,
              composio_action: "META_ADS_CREATE_CAMPAIGN",
            },
            agent_id: "wf-growth",
          },
        },
      })) as typeof agentaProvisioner.callBlackboardApi;

      const resLive = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals/appr-meta-live/resolve",
        "POST",
        { status: "approved" }
      );
      expect(resLive.status).toBe(200);
      expect(llmDispatches).toBe(0); // Deterministic Composio call succeeded directly!

      const liveReceipt = dbGetExecutionReceipt(tempDir, "appr-meta-live");
      expect(liveReceipt?.mode).toBe("live");
      expect(liveReceipt?.status).toBe("executed_live");
      expect(liveReceipt?.external_id).toBe("meta_act_88421");
      expect(liveReceipt?.external_url).toContain("business.facebook.com");

      const cLive = (await listAdCampaigns(tempDir)).find((c) => c.id === stagedLive.id)!;
      expect(cLive.status).toBe("LIVE_ON_PLATFORM");
      expect(cLive.external_campaign_id).toBe("meta_act_88421");
      expect(cLive.variants.every((v) => v.status === "ACTIVE")).toBe(true);
    } finally {
      agentaProvisioner.callBlackboardApi = origCallBb;
      agentaProvisioner.dispatchAgentTurn = origDispatch;
    }
  });

  test("2. Social Post Approvals: unconnected X post exports Launch Pack with 0 LLM turns; connected X post executes via Composio and stores live tweet URL; rejection still wakes agent", async () => {
    let llmDispatches = 0;
    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    const origDispatch = agentaProvisioner.dispatchAgentTurn.bind(agentaProvisioner);

    agentaProvisioner.dispatchAgentTurn = (async () => {
      llmDispatches++;
      return { dispatched: true, agentId: "copywriter", sessionId: "sess-copy" };
    }) as typeof agentaProvisioner.dispatchAgentTurn;

    try {
      // Case A: Unconnected Twitter -> Draft Launch Pack, 0 LLM turns
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/tools/connections/query")) {
          return Response.json({ connections: [] }, { status: 200 });
        }
        return Response.json({}, { status: 200 });
      }) as unknown as typeof fetch;

      agentaProvisioner.callBlackboardApi = (async () => ({
        status: 200,
        data: {
          approval: {
            id: "appr-tweet-draft",
            action_type: "publish_post",
            status: "approved",
            payload: {
              channel: "twitter",
              title: "PulseBoard v1.2 Launch Thread",
              body: "We shipped real-time Stripe churn alerts inside PulseBoard ($29/mo).",
            },
            agent_id: "wf-copywriter",
          },
        },
      })) as typeof agentaProvisioner.callBlackboardApi;

      const draftPostRes = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals/appr-tweet-draft/resolve",
        "POST",
        { status: "approved" }
      );
      expect(draftPostRes.status).toBe(200);
      expect(llmDispatches).toBe(0);

      const draftReceipt = dbGetExecutionReceipt(tempDir, "appr-tweet-draft");
      expect(draftReceipt?.status).toBe("approved_ready_to_export");
      expect(draftReceipt?.launch_pack_path).toContain("launch-pack.md");
      const mdPack = await fs.readFile(path.join(tempDir, draftReceipt!.launch_pack_path!), "utf-8");
      expect(mdPack).toContain("Stripe churn alerts inside PulseBoard");

      // Case B: Connected Twitter + Composio action -> Live Receipt URL, attached on GET /approvals
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/tools/connections/query")) {
          return Response.json(
            { connections: [{ integration_key: "twitter", slug: "conn_twitter_1", flags: { is_active: true, is_valid: true } }] },
            { status: 200 }
          );
        }
        if (url.includes("/tools/call")) {
          return Response.json(
            {
              ok: true,
              data: {
                tweet_id: "189900112233",
                url: "https://x.com/pulseboard/status/189900112233",
              },
            },
            { status: 200 }
          );
        }
        return Response.json({}, { status: 200 });
      }) as unknown as typeof fetch;

      agentaProvisioner.callBlackboardApi = (async (_projId, subPath) => {
        if (subPath.startsWith("/approvals") && !subPath.includes("/resolve")) {
          return {
            status: 200,
            data: {
              approvals: [
                {
                  id: "appr-tweet-live",
                  action_type: "publish_post",
                  status: "approved",
                  payload: { channel: "twitter", title: "Live Launch Tweet" },
                  agent_id: "wf-copywriter",
                },
              ],
            },
          };
        }
        return {
          status: 200,
          data: {
            approval: {
              id: "appr-tweet-live",
              action_type: "publish_post",
              status: "approved",
              payload: {
                channel: "twitter",
                composio_action: "TWITTER_CREATION_OF_A_POST",
                text: "PulseBoard v1.2 is live!",
              },
              agent_id: "wf-copywriter",
            },
          },
        };
      }) as typeof agentaProvisioner.callBlackboardApi;

      const livePostRes = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals/appr-tweet-live/resolve",
        "POST",
        { status: "approved" }
      );
      expect(livePostRes.status).toBe(200);
      expect(llmDispatches).toBe(0);

      const listApprovalsRes = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "GET"
      );
      const listed = ((listApprovalsRes.data as Record<string, unknown>).approvals as Array<
        Record<string, unknown>
      >)[0];
      const attachedReceipt = listed.execution_receipt as Record<string, unknown>;
      expect(attachedReceipt.status).toBe("executed_live");
      expect(attachedReceipt.external_url).toBe("https://x.com/pulseboard/status/189900112233");

      // Case C: Rejection STILL wakes the specialist so it revises the draft!
      agentaProvisioner.callBlackboardApi = (async () => ({
        status: 200,
        data: {
          approval: {
            id: "appr-tweet-reject",
            action_type: "publish_post",
            status: "rejected",
            founder_notes: "Make the hook sharper and mention the 60s setup.",
            payload: { channel: "twitter", text: "Old draft" },
            agent_id: "wf-copywriter",
          },
        },
      })) as typeof agentaProvisioner.callBlackboardApi;

      await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals/appr-tweet-reject/resolve",
        "POST",
        { status: "rejected", founder_notes: "Make the hook sharper" }
      );
      expect(llmDispatches).toBe(1);
    } finally {
      agentaProvisioner.callBlackboardApi = origCallBb;
      agentaProvisioner.dispatchAgentTurn = origDispatch;
    }
  });

  test("3. Pre-Approval Outreach QA Gate: blocks >90-word Touch 1, AI clichés, disqualified/suppressed leads, and missing buyer signals with HTTP 422 before Founder review", async () => {
    // Seed 1 verified ICP lead, 1 disqualified lead, and 1 suppressed contact
    await upsertLeads(tempDir, [
      {
        company: "Acme RevOps",
        domain: "acmerevops.io",
        contact_name: "Maya Lin",
        contact_email: "maya@acmerevops.io",
        email_mx_valid: true,
        stage: "qualified",
        signal: "Hiring 2 RevOps analysts to automate weekly Stripe + HubSpot board reporting",
        override_score: true,
        icp_score: 88,
      },
      {
        company: "OffTarget Bakery",
        domain: "bakery.example",
        contact_email: "owner@bakery.example",
        stage: "disqualified",
        override_score: true,
        icp_score: 10,
      },
    ]);
    await suppressLead(tempDir, {
      email: "unsub@blockedcorp.io",
      reason: "unsubscribed",
    });

    // 3a. >90 words + robotic opener + suppressed & disqualified leads -> fails all gates
    const bloatedWords = Array.from({ length: 98 }, (_, i) => `word${i}`).join(" ");
    const badQa = await validateOutreachCampaignPayload(tempDir, {
      channel: "gmail",
      recipients: ["owner@bakery.example", "unsub@blockedcorp.io"],
      body: `Hi there, I hope this email finds you well! I am reaching out because ${bloatedWords}`,
    });
    expect(badQa.valid).toBe(false);
    const gates = badQa.violations.map((v) => v.gate);
    expect(gates).toContain("touch1_word_limit");
    expect(gates).toContain("banned_outreach_opener");
    expect(gates).toContain("disqualified_or_suppressed_lead");
    expect(gates).toContain("missing_signal_personalization");
    expect(gates).toContain("missing_opt_out");

    // 3b. Verify POST /approvals for `send_campaign` rejects bad outreach with HTTP 422 BEFORE hitting Blackboard
    let blackboardCalled = false;
    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    agentaProvisioner.callBlackboardApi = (async () => {
      blackboardCalled = true;
      return {
        status: 200,
        data: {
          approval: {
            id: "appr-sales-ok",
            action_type: "send_campaign",
            status: "pending",
          },
        },
      };
    }) as typeof agentaProvisioner.callBlackboardApi;

    try {
      const rejectedRes = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "send_campaign",
          payload: {
            title: "Cold Sequence to Bakery",
            recipients: ["owner@bakery.example"],
            body: "Hi there, I hope this finds you well! Just wanted to reach out about PulseBoard ($29/mo).",
          },
        }
      );
      expect(rejectedRes.status).toBe(422);
      expect((rejectedRes.data as Record<string, unknown>).error).toBe("outreach_qa_failed");
      expect(blackboardCalled).toBe(false);

      // 3c. Clean, <= 90-word, signal-personalized Touch 1 to verified ICP lead passes Outreach QA + Deliverable Validator!
      const cleanRes = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "send_campaign",
          payload: {
            title: "Outbound Touch 1 — Acme RevOps",
            recipients: ["maya@acmerevops.io"],
            body: "Maya — saw Acme RevOps is hiring two analysts to stitch weekly Stripe and HubSpot numbers together. PulseBoard connects Stripe revenue signals into one shared live board so your team skips manual CSV exports. Worth a 10-minute look Thursday?",
          },
        }
      );
      if (cleanRes.status !== 200) {
        throw new Error(`Unexpected 422 on clean outreach: ${JSON.stringify(cleanRes.data)}`);
      }
      expect(cleanRes.status).toBe(200);
      expect(blackboardCalled).toBe(true);
    } finally {
      agentaProvisioner.callBlackboardApi = origCallBb;
    }
  });
});
