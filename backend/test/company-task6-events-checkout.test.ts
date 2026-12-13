import * as fs from "node:fs/promises";
import * as crypto from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  activateAdCampaignByApproval,
  evaluateAdKillSwitch,
  stageAdCampaign,
} from "../src/company/ads-guard";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { listCompanyEvents } from "../src/company/company-events";
import { companyService } from "../src/company/company-service";
import { registerSyntheticTestId } from "../src/company/company-runtime-config";

describe("Task 6 — Event Bus Producer Coverage & Atomic Task Execution Checkout", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-task6-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("Phase 6.2: wires spec.approved, bug.confirmed, warm_threads.detected, and standalone ad.kill_switch_triggered", async () => {
    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify({
        projectName: "chairpulse",
        name: "ChairPulse",
        agentaProjectId: registerSyntheticTestId(crypto.randomUUID()),
        autoTriggerAgents: false,
        agents: [],
      }),
      "utf-8"
    );

    const origFetchAgents = agentaProvisioner.fetchLiveProjectAgents.bind(agentaProvisioner);
    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    let seq = 0;
    (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
      async () => [];
    (agentaProvisioner as unknown as { callBlackboardApi: typeof origCallBb }).callBlackboardApi =
      async (_projId, subPath, method, body) => {
        if (subPath === "/artifacts" && method === "POST") {
          const b = body as Record<string, unknown>;
          return {
            status: 201,
            data: {
              artifact: {
                id: `art_${++seq}`,
                type: b.type,
                title: b.title,
                data: b.data,
              },
            },
          };
        }
        return { status: 200, data: {} };
      };

    try {
      // 1. PRD artifact emits spec.approved -> subscribers ["ops", "engineering"]
      const prdDiskPath = path.join(tempDir, "company", "artifacts", "product", "prd-sms-backfill.md");
      await fs.mkdir(path.dirname(prdDiskPath), { recursive: true });
      await fs.writeFile(
        prdDiskPath,
        "# 2-Way SMS Waitlist Backfill PRD\n\nImplements 2-tap SMS reply handler on `/api/sms/webhook`.\n",
        "utf-8"
      );
      const prdRes = await companyService.proxyBlackboardRequest(tempDir, "/artifacts", "POST", {
        type: "spec",
        title: "2-Way SMS Waitlist Backfill PRD",
        data: {
          artifact_kind: "prd",
          agent_role: "product",
          summary: "Implements 2-tap SMS reply handler on /api/sms/webhook.",
          markdown_path: "company/artifacts/product/prd-sms-backfill.md",
        },
      });
      expect(prdRes.status).toBe(201);
      const specEvents = await listCompanyEvents(tempDir, { topic: "spec.approved" });
      expect(specEvents.events.length).toBe(1);
      expect(specEvents.events[0]?.subscribers).toEqual(["ops", "engineering"]);

      // 2. Bug reproduction artifact emits bug.confirmed -> subscribers ["engineering"]
      const bugRes = await companyService.proxyBlackboardRequest(tempDir, "/artifacts", "POST", {
        type: "generic",
        title: "Timezone offset bug on /appointments",
        data: {
          artifact_kind: "bug_reproduction",
          agent_role: "support",
          severity: "high",
          route: "/appointments",
          reproduction_steps: ["Open /appointments in PST", "Click confirm"],
          suspected_files: ["src/pages/Appointments.tsx"],
        },
      });
      expect(bugRes.status).toBe(201);
      const bugEvents = await listCompanyEvents(tempDir, { topic: "bug.confirmed" });
      expect(bugEvents.events.length).toBe(1);
      expect(bugEvents.events[0]?.subscribers).toEqual(["engineering"]);

      // 3. Social intel / warm buyer threads artifact emits warm_threads.detected -> ["copywriter", "sales"]
      const warmRes = await companyService.proxyBlackboardRequest(tempDir, "/artifacts", "POST", {
        type: "research",
        title: "High-Intent Dental No-Show Threads",
        data: {
          artifact_kind: "social_intel_report",
          agent_role: "growth",
          warm_threads: [
            { url: "https://reddit.com/r/dentistry/comments/abc/no_show_software", title: "Best SMS reminder?" },
          ],
        },
      });
      expect(warmRes.status).toBe(201);
      const warmEvents = await listCompanyEvents(tempDir, { topic: "warm_threads.detected" });
      expect(warmEvents.events.length).toBe(1);
      expect(warmEvents.events[0]?.subscribers).toEqual(["copywriter", "sales"]);

      // 4. Standalone evaluateAdKillSwitch emits ad.kill_switch_triggered -> ["ops", "finance"]
      const camp = await stageAdCampaign(
        tempDir,
        {
          name: "Clinic Search Test",
          platform: "google_ads",
          destination_url: "https://chairpulse.app/",
          headlines: ["Dental SMS Reminders"],
          primary_texts: ["Reduce clinic no-shows."],
          daily_budget_usd: 15,
          kill_switch: { max_cpa_usd: 25, min_ctr_pct_after_1000_impressions: 1.5 },
        },
        "appr-ks-1"
      );
      await activateAdCampaignByApproval(tempDir, "appr-ks-1");
      const ksRes = await evaluateAdKillSwitch(tempDir, camp.id, [
        { variant_id: "var_1", impressions: 1500, clicks: 5, spend_usd: 60, conversions: 0 },
      ]);
      expect(ksRes?.auto_paused.length).toBe(1);
      const ksEvents = await listCompanyEvents(tempDir, { topic: "ad.kill_switch_triggered" });
      expect(ksEvents.events.length).toBe(1);
      expect(ksEvents.events[0]?.subscribers).toEqual(["ops", "finance"]);
    } finally {
      (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
        origFetchAgents;
      (agentaProvisioner as unknown as { callBlackboardApi: typeof origCallBb }).callBlackboardApi =
        origCallBb;
    }
  });

  test("Phase 6.3: enforces atomic 409 Conflict task execution checkout locks and respects autoTrigger: false while preserving Founder approval continuation", async () => {
    companyService.clearDispatchCooldowns();
    const company = await companyService.initializeCompany(tempDir, "chairpulse", {
      name: "ChairPulse",
      autoTrigger: false,
    });
    expect(company.autoTrigger).toBe(false);

    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    const origDispatch = agentaProvisioner.dispatchAgentTurn.bind(agentaProvisioner);
    let dispatchedTurns = 0;
    agentaProvisioner.dispatchAgentTurn = (async (_projId, role) => {
      dispatchedTurns++;
      return { dispatched: true, agentId: role, agentName: role, sessionId: `sess-${role}` };
    }) as typeof agentaProvisioner.dispatchAgentTurn;

    agentaProvisioner.callBlackboardApi = async (_projId, subPath, method = "GET", body) => {
      if (subPath === "/tasks" && method === "POST") {
        const b = body as Record<string, unknown>;
        return {
          status: 201,
          data: {
            task: {
              id: "task-atomic-1",
              title: b.title || "Task",
              status: b.status || "in_progress",
              assignee_agent_id: b.assignee_agent_id,
              dependencies: [],
            },
          },
        };
      }
      if (subPath === "/tasks/task-atomic-1" && method === "PATCH") {
        const b = body as Record<string, unknown>;
        return {
          status: 200,
          data: {
            task: {
              id: "task-atomic-1",
              title: "Task",
              status: b.status || "done",
              dependencies: [],
            },
          },
        };
      }
      if (subPath === "/approvals/appr-founder-1/resolve" && method === "POST") {
        return {
          status: 200,
          data: {
            approval: {
              id: "appr-founder-1",
              action_type: "publish_post",
              status: "approved",
              payload: { agent_role: "copywriter", body: "Approved post", connected_integrations: ["twitter"] },
            },
          },
        };
      }
      return { status: 200, data: {} };
    };

    try {
      // 1. autoTrigger: false suppresses automatic agent turn dispatch on POST /tasks
      const created = await companyService.proxyBlackboardRequest(tempDir, "/tasks", "POST", {
        title: "Write onboarding sequence",
        assignee_role: "copywriter",
        dependencies: [],
      });
      expect(created.status).toBe(201);
      expect(dispatchedTurns).toBe(0);

      // 2. Explicit Founder approval resolution STILL dispatches continuation turn even when autoTrigger: false
      const resolvedApproval = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals/appr-founder-1/resolve",
        "POST",
        { status: "approved" }
      );
      expect(resolvedApproval.status).toBe(200);
      expect(dispatchedTurns).toBe(1);

      // 3. Atomic task execution checkout lock: run_alpha acquires -> 200; run_beta gets 409 Conflict
      const lockAlpha = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks/task-atomic-1/checkout",
        "POST",
        { execution_run_id: "run_alpha", agent_role: "copywriter" }
      );
      expect(lockAlpha.status).toBe(200);

      // Idempotent re-checkout by same run_alpha succeeds
      const lockAlphaRetry = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks/task-atomic-1/checkout",
        "POST",
        { execution_run_id: "run_alpha", agent_role: "copywriter" }
      );
      expect(lockAlphaRetry.status).toBe(200);

      // Competing checkout by run_beta is rejected with HTTP 409 Conflict
      const lockBeta = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks/task-atomic-1/checkout",
        "POST",
        { execution_run_id: "run_beta", agent_role: "copywriter" }
      );
      expect(lockBeta.status).toBe(409);
      expect((lockBeta.data as { error: string }).error).toBe("task_already_checked_out");

      // Competing PATCH status=in_progress by run_beta is ALSO rejected with HTTP 409 Conflict
      const patchBeta = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks/task-atomic-1",
        "PATCH",
        { status: "in_progress", execution_run_id: "run_beta" }
      );
      expect(patchBeta.status).toBe(409);

      // Completing task (status=done) releases the checkout lock so subsequent checkout succeeds
      const patchDone = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks/task-atomic-1",
        "PATCH",
        { status: "done" }
      );
      expect(patchDone.status).toBe(200);

      const lockBetaAfterDone = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks/task-atomic-1/checkout",
        "POST",
        { execution_run_id: "run_beta", agent_role: "copywriter" }
      );
      expect(lockBetaAfterDone.status).toBe(200);
    } finally {
      agentaProvisioner.callBlackboardApi = origCallBb;
      agentaProvisioner.dispatchAgentTurn = origDispatch;
    }
  });
});
