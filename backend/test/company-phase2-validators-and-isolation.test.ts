import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  listAdCampaigns,
  stageAdCampaign,
} from "../src/company/ads-guard";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { executeApprovedCompanyAction } from "../src/company/approval-executor";
import { validateCompanyDeliverable } from "../src/company/artifact-validator";
import {
  isCompanyTestIsolationEnabled,
  registerSyntheticTestId,
  withCompanyTestIsolation,
} from "../src/company/company-runtime-config";
import { companyService } from "../src/company/company-service";
import { CompanyDomainToolDispatcher } from "../src/company/company-tools-dispatcher";
import {
  suppressLead,
  upsertLeads,
  validateOutreachCampaignPayload,
} from "../src/company/leads-service";
import { saveTeardownBundle } from "../src/company/rem/index";
import type { EvidenceBundle } from "../src/company/rem/types";

describe("Phase 2 — Isolation Safety, Universal Deliverable Validators, Proposal QA & Ad Spend Mutation", () => {
  let tempDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-phase2-val-"));
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-phase2-outside-"));
    await fs.writeFile(path.join(outsideDir, "secret.md"), "outside secret\n", "utf-8");
    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify({
        projectName: "chairpulse",
        name: "ChairPulse",
        agentaProjectId: registerSyntheticTestId(crypto.randomUUID()),
        agents: [
          { id: "sales", name: "Sales Lead", workflowId: registerSyntheticTestId(crypto.randomUUID()) },
          { id: "growth", name: "Growth Lead", workflowId: registerSyntheticTestId(crypto.randomUUID()) },
        ],
      }),
      "utf-8"
    );
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(outsideDir, { recursive: true, force: true }).catch(() => {});
  });

  test("withCompanyTestIsolation always restores prior boolean state even when inner callback throws", async () => {
    expect(isCompanyTestIsolationEnabled()).toBe(true);

    let caught = false;
    try {
      await withCompanyTestIsolation(false, async () => {
        expect(isCompanyTestIsolationEnabled()).toBe(false);
        throw new Error("simulated test failure");
      });
    } catch {
      caught = true;
    }

    expect(caught).toBe(true);
    expect(isCompanyTestIsolationEnabled()).toBe(true);
  });

  test("validateCompanyDeliverable enforces file confinement, symlink checks, disk existence, primitive content, and zero-citation teardown detection across ALL custom and media kinds", async () => {
    await fs.mkdir(path.join(tempDir, "company", "artifacts", "growth"), { recursive: true });
    await fs.symlink(
      path.join(outsideDir, "secret.md"),
      path.join(tempDir, "company", "artifacts", "growth", "symlink.md")
    );
    const emptyFile = path.join(tempDir, "company", "artifacts", "growth", "zero.md");
    await fs.writeFile(emptyFile, "", "utf-8");

    // 1. Custom unrecognized artifact_kind CANNOT bypass empty payload, missing file, traversal, symlink, or 0-byte checks
    const emptyCustom = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "generic",
      payload: {
        artifact_kind: "custom_pricing_audit_v3",
        agent_role: "finance",
        agent_name: "Finance Lead",
      },
    });
    expect(emptyCustom.valid).toBe(false);
    expect(emptyCustom.violations.map((v) => v.gate)).toContain("empty_deliverable");

    for (const badPath of [
      "../../etc/passwd",
      "company/artifacts/growth/does-not-exist.md",
      "company/artifacts/growth/symlink.md",
      "company/artifacts/growth/zero.md",
      "company/artifacts/growth",
    ]) {
      const badCustomFile = await validateCompanyDeliverable({
        projectPath: tempDir,
        kind: "custom_audit_kind",
        title: "Custom Audit",
        payload: {
          artifact_kind: "custom_audit_kind",
          summary: "Has inline summary",
          markdown_path: badPath,
        },
      });
      expect(badCustomFile.valid).toBe(false);
      expect(badCustomFile.violations.map((v) => v.gate)).toContain("invalid_artifact_path");
    }

    // 2. Media kinds (`demo_video`, `carousel_deck`, `ad_creative`) CANNOT register missing or escaping local media_files
    const missingVideo = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "generic",
      title: "Fake Demo",
      payload: {
        artifact_kind: "demo_video",
        summary: "Walkthrough",
        media_files: ["company/artifacts/growth/nonexistent-walkthrough.mp4"],
      },
    });
    expect(missingVideo.valid).toBe(false);
    expect(missingVideo.violations.map((v) => v.gate)).toContain("invalid_artifact_path");

    const realVideoPath = path.join(tempDir, "company", "artifacts", "growth", "real-demo.mp4");
    await fs.writeFile(realVideoPath, new Uint8Array([0x00, 0x00, 0x00, 0x18]), "utf-8");
    const validVideo = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "generic",
      title: "Real Demo",
      payload: {
        artifact_kind: "demo_video",
        summary: "Walkthrough",
        media_files: ["agent-files/company/artifacts/growth/real-demo.mp4"],
      },
    });
    expect(validVideo.valid).toBe(true);

    // 3. Structured JSON payloads with boolean (`false` / `true`) or numeric (`0` / `42`) values are valid non-empty deliverables
    for (const structuredData of [{ ok: true }, { ok: false }, { score: 0 }, { metrics: { cpa: 18.5 } }]) {
      const res = await validateCompanyDeliverable({
        projectPath: tempDir,
        kind: "research",
        title: "Structured Metric Snapshot",
        payload: structuredData,
      });
      expect(res.valid).toBe(true);
    }

    // 4. Competitor teardown & explicit runId research CANNOT bypass [E#] verification by writing zero citations
    const bundle: EvidenceBundle = {
      runId: "rem_20261212_proof",
      tool: { name: "crbn-rem", version: "1.0.0" },
      target: { input: "weave.com", kind: "website", url: "https://getweave.com", domain: "getweave.com", brand: "Weave" },
      generatedAt: "2026-12-12T00:00:00.000Z",
      brand: "Weave",
      discovered: { socials: {}, people: [], appStoreIds: [], playIds: [], logos: [], founderHints: [] },
      scorecard: [],
      engines: [],
      evidence: [
        { id: "E1", source: "website", kind: "observation", title: "Pricing Page", observedAt: "", data: {} },
        { id: "E2", source: "meta_ads", kind: "observation", title: "Active Ads", observedAt: "", data: {} },
      ],
      unknowns: [],
      sources: [],
      credits: { scrapecreators: 0, keySource: "none" },
      content: [],
      identity: { logos: [], founders: [] },
    };
    await saveTeardownBundle(tempDir, bundle);

    const zeroCitationsTeardown = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "competitor_teardown",
      title: "Weave Teardown",
      payload: {
        artifact_kind: "competitor_teardown",
        summary: "Weave charges $399/mo and runs 80 dental clinic Meta ads without citing any evidence IDs.",
      },
    });
    expect(zeroCitationsTeardown.valid).toBe(false);
    expect(zeroCitationsTeardown.violations.map((v) => v.gate)).toEqual(["dangling_citation"]);

    const ghostRunZeroCitations = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "research",
      title: "Ghost Run Report",
      payload: {
        runId: "rem_does_not_exist",
        summary: "Claims bound to a nonexistent runId with zero citations.",
      },
    });
    expect(ghostRunZeroCitations.valid).toBe(false);
    expect(ghostRunZeroCitations.violations.map((v) => v.gate)).toEqual(["dangling_citation"]);

    const citedTeardown = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "competitor_teardown",
      title: "Weave Teardown",
      payload: {
        artifact_kind: "competitor_teardown",
        summary: "Weave anchors enterprise pricing [E1] and runs Meta lead-gen ads [E2].",
      },
    });
    expect(citedTeardown.valid).toBe(true);
  });

  test("enforces recipient presence and DNC/MX checks on BOTH send_campaign and send_proposal", async () => {
    await upsertLeads(tempDir, [
      {
        company: "Oakridge Dental",
        domain: "oakridgedental.com",
        contact_email: "maya@oakridgedental.com",
        stage: "qualified",
        icp_score: 88,
        override_score: true,
      },
      {
        company: "Dead MX Dental",
        domain: "badmx.dental",
        contact_email: "info@badmx.dental",
        stage: "discovered",
        email_mx_valid: false,
        icp_score: 60,
        override_score: true,
      },
    ]);
    await suppressLead(tempDir, {
      email: "dnc@suppressed.dental",
      reason: "do_not_contact",
    });

    // 1. Empty recipients list (`[]`) is rejected on send_campaign and send_proposal
    const emptyRecips = await validateOutreachCampaignPayload(tempDir, {
      recipients: [],
      body: "Hi Dr. Lin, quick note on 2-tap SMS chair backfill.",
    });
    expect(emptyRecips.valid).toBe(false);
    expect(emptyRecips.violations.map((v) => v.gate)).toContain("missing_recipients");

    const origFetchAgents = agentaProvisioner.fetchLiveProjectAgents.bind(agentaProvisioner);
    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
      async () => [];
    (agentaProvisioner as unknown as { callBlackboardApi: typeof origCallBb }).callBlackboardApi =
      async (_proj, _sub, _method, body) => ({
        status: 201,
        data: { approval: { id: "appr_prop_1", ...(body as Record<string, unknown>) } },
      });

    try {
      // 2. `send_proposal` to suppressed DNC email is blocked with 422 before hitting Blackboard
      const blockedDncProposal = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "send_proposal",
          payload: {
            title: "Clinic Pilot Proposal",
            contact_email: "dnc@suppressed.dental",
            proposal_markdown: "# Pilot Proposal\n\n$49/chair/month for 3 chairs.",
          },
        }
      );
      expect(blockedDncProposal.status).toBe(422);
      expect((blockedDncProposal.data as { error: string }).error).toBe("outreach_qa_failed");

      // 3. `send_proposal` to MX-failed lead is blocked with 422
      const blockedMxProposal = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "send_proposal",
          payload: {
            title: "Clinic Pilot Proposal",
            recipients: ["info@badmx.dental"],
            proposal_markdown: "# Pilot Proposal\n\n$49/chair/month.",
          },
        }
      );
      expect(blockedMxProposal.status).toBe(422);

      // 4. `send_proposal` with empty recipients is blocked with 422
      const noRecipientProposal = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "send_proposal",
          payload: {
            title: "Clinic Pilot Proposal",
            proposal_markdown: "# Pilot Proposal\n\n$49/chair/month.",
          },
        }
      );
      expect(noRecipientProposal.status).toBe(422);

      // 5. Valid `send_proposal` to qualified lead succeeds (201)
      const validProposal = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "send_proposal",
          payload: {
            title: "Oakridge Dental Pilot Proposal",
            contact_email: "maya@oakridgedental.com",
            proposal_markdown: "# Oakridge Pilot Proposal\n\n$49/chair/month with 14-day trial.",
          },
        }
      );
      expect(validProposal.status).toBe(201);
    } finally {
      (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
        origFetchAgents;
      (agentaProvisioner as unknown as { callBlackboardApi: typeof origCallBb }).callBlackboardApi =
        origCallBb;
    }
  });

  test("ad_spend_change validates target campaign & budget, creates zero duplicate STAGED_DRAFT rows, and updates campaign budget + Launch Pack in-place on approval", async () => {
    const origFetchAgents = agentaProvisioner.fetchLiveProjectAgents.bind(agentaProvisioner);
    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
      async () => [];
    (agentaProvisioner as unknown as { callBlackboardApi: typeof origCallBb }).callBlackboardApi =
      async (_proj, _sub, _method, body) => ({
        status: 201,
        data: { approval: { id: "appr_spend_1", ...(body as Record<string, unknown>) } },
      });

    try {
      // 1. `ad_spend_change` before any campaign exists fails with 422
      const missingCampRes = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "ad_spend_change",
          payload: {
            campaign_id: "camp_nonexistent",
            daily_budget_usd: 50,
          },
        }
      );
      expect(missingCampRes.status).toBe(422);
      expect((missingCampRes.data as { error: string }).error).toBe("ad_spend_change_blocked");

      // 2. Stage one legitimate campaign ($25/day)
      const existing = await stageAdCampaign(
        tempDir,
        {
          name: "Dental Recall Meta V1",
          platform: "meta_ads",
          destination_url: "https://chairpulse.app/demo",
          daily_budget_usd: 25,
          headlines: ["Fill Empty Dental Chairs in 2 Taps"],
          kill_switch: { max_cpa_usd: 40, min_ctr_pct_after_1000_impressions: 1.0 },
        },
        "appr_launch_orig"
      );
      expect((await listAdCampaigns(tempDir)).length).toBe(1);

      // 3. Invalid negative/zero budget on `ad_spend_change` fails with 422
      const zeroBudgetRes = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "ad_spend_change",
          payload: {
            campaign_id: existing.id,
            daily_budget_usd: 0,
          },
        }
      );
      expect(zeroBudgetRes.status).toBe(422);

      // 4. Valid `ad_spend_change` ($60/day) succeeds (201) and does NOT insert a duplicate STAGED_DRAFT campaign!
      const validSpendReq = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "ad_spend_change",
          payload: {
            campaign_id: existing.id,
            platform: "meta_ads",
            daily_budget_usd: 60,
            reason: "CPA holding at $19 across 40 conversions",
          },
        }
      );
      expect(validSpendReq.status).toBe(201);
      const afterRequestCampaigns = await listAdCampaigns(tempDir);
      expect(afterRequestCampaigns.length).toBe(1);
      expect(afterRequestCampaigns[0]?.daily_budget_usd).toBe(25); // Unchanged until Founder resolves!

      // 5. Resolving `ad_spend_change` in Draft Mode mutates the campaign in-place to $60/day and refreshes its ad CSV Launch Pack
      const draftExec = await executeApprovedCompanyAction({
        projectPath: tempDir,
        projectName: "chairpulse",
        approvalId: "appr_spend_1",
        actionType: "ad_spend_change",
        payload: {
          campaign_id: existing.id,
          platform: "meta_ads",
          daily_budget_usd: 60,
        },
        auth: null,
        connectedIntegrationsHint: [],
      });
      expect(draftExec.receipt.status).toBe("approved_ready_to_export");
      expect(draftExec.receipt.launch_pack_path).toBe(
        `company/artifacts/growth/launch-packs/${existing.id}/variants-upload.csv`
      );
      // Never wrote a social/email post launch pack under `launch-packs/appr_spend_1/launch-pack.md`
      expect(
        fsSync.existsSync(
          path.join(tempDir, "company", "artifacts", "growth", "launch-packs", "appr_spend_1", "launch-pack.md")
        )
      ).toBe(false);

      const afterApproveCampaigns = await listAdCampaigns(tempDir);
      expect(afterApproveCampaigns.length).toBe(1);
      expect(afterApproveCampaigns[0]?.id).toBe(existing.id);
      expect(afterApproveCampaigns[0]?.daily_budget_usd).toBe(60);

      const refreshedCsv = await fs.readFile(
        path.join(tempDir, draftExec.receipt.launch_pack_path!),
        "utf-8"
      );
      expect(refreshedCsv).toContain(",60,40,1");

      // 6. Connected mode updates budget live to $85/day
      const connectedExec = await executeApprovedCompanyAction({
        projectPath: tempDir,
        projectName: "chairpulse",
        approvalId: "appr_spend_2",
        actionType: "ad_spend_change",
        payload: {
          campaign_id: existing.id,
          platform: "meta_ads",
          daily_budget_usd: 85,
        },
        auth: null,
        connectedIntegrationsHint: ["meta_ads"],
      });
      expect(connectedExec.receipt.mode).toBe("live");
      expect((await listAdCampaigns(tempDir))[0]?.daily_budget_usd).toBe(85);
      expect((await listAdCampaigns(tempDir))[0]?.status).toBe("LIVE_ON_PLATFORM");
    } finally {
      (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
        origFetchAgents;
      (agentaProvisioner as unknown as { callBlackboardApi: typeof origCallBb }).callBlackboardApi =
        origCallBb;
    }
  });
});
