import { spawn } from "bun";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { listCompanyEvents } from "../src/company/company-events";
import { companyService } from "../src/company/company-service";
import { enrichLead } from "../src/company/leads-service";
import { buildProjectContextBundle } from "../src/company/project-context";
import { runCompanyResearch } from "../src/company/research-service";
import { lintSkillPack } from "../src/company/skills-catalog/loader";
import {
  BASELINE_COMPANY_AGENTS,
  ENGINEERING_AGENT_META,
  getDefaultSubagentIdsForParent,
} from "../src/company/templates";

async function runGit(cwd: string, args: string[]): Promise<string> {
  const proc = spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const out = await new Response(proc.stdout).text();
  const code = await proc.exited;
  if (code !== 0) {
    const err = await new Response(proc.stderr).text();
    throw new Error(`git ${args.join(" ")} failed: ${err}`);
  }
  return out.trim();
}

describe("Task 7 — Full 11-Agent Lifecycle Eval Suite (idea_only -> building -> live)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-evals-full-"));
    companyService.clearDispatchCooldowns();
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("validates 11-agent topology (10 Agenta + 1 Engineering), 2-tier subagents, and 100% multi-file skill packs", () => {
    expect(BASELINE_COMPANY_AGENTS.length).toBe(10);
    expect(ENGINEERING_AGENT_META.isEngineering).toBe(true);

    const opsSubs = getDefaultSubagentIdsForParent("ops", BASELINE_COMPANY_AGENTS);
    expect(opsSubs?.sort()).toEqual(["finance", "growth", "product", "qa", "sales", "support"]);

    const growthSubs = getDefaultSubagentIdsForParent("growth", BASELINE_COMPANY_AGENTS);
    expect(growthSubs?.sort()).toEqual(["changelog", "copywriter", "creative"]);

    for (const agent of BASELINE_COMPANY_AGENTS) {
      expect(agent.loadStockAgentaTemplate).toBeFalsy();
      expect((agent.defaultSkills ?? []).length).toBeGreaterThanOrEqual(1);
      expect(lintSkillPack(agent.defaultSkills ?? [])).toEqual({ valid: true, issues: [] });
    }
  });

  test("executes end-to-end company lifecycle across idea_only -> building -> live with all safety & citation gates", async () => {
    // Initialize git repo & Minute-0 founder prompt (Stage 1: idea_only)
    await runGit(tempDir, ["init"]);
    await runGit(tempDir, ["config", "user.email", "founder@chairpulse.app"]);
    await runGit(tempDir, ["config", "user.name", "Founder"]);
    await fs.writeFile(
      path.join(tempDir, ".80degrees_meta.json"),
      JSON.stringify({
        initialPrompt: "Build ChairPulse: 2-way SMS appointment reminders for dental clinics",
      }),
      "utf-8"
    );

    const company = await companyService.initializeCompany(tempDir, "chairpulse", {
      name: "ChairPulse",
      autoTrigger: true,
      autoTriggerOnCommit: true,
    });
    expect(company.status).toBe("active");

    const dispatchedLog: string[] = [];
    const origDispatch = agentaProvisioner.dispatchAgentTurn.bind(agentaProvisioner);
    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    const origFetchAgents = agentaProvisioner.fetchLiveProjectAgents.bind(agentaProvisioner);

    let seq = 0;
    const storedApprovals = new Map<string, Record<string, unknown>>();
    (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
      async () => company.agents as never;
    agentaProvisioner.dispatchAgentTurn = (async (_projId, role) => {
      dispatchedLog.push(role);
      return { dispatched: true, agentId: role, agentName: role, sessionId: `sess-${role}` };
    }) as typeof agentaProvisioner.dispatchAgentTurn;

    agentaProvisioner.callBlackboardApi = async (_projId, subPath, method = "GET", body) => {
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
      if (subPath === "/approvals" && method === "POST") {
        const b = body as Record<string, unknown>;
        const id = `appr_${++seq}`;
        const rec = {
          id,
          action_type: b.action_type,
          status: "pending",
          payload: b.payload,
        };
        storedApprovals.set(id, rec);
        return { status: 201, data: { approval: rec } };
      }
      const resolveMatch = subPath.match(/^\/approvals\/([^/?]+)\/resolve/);
      if (resolveMatch && method === "POST") {
        const id = resolveMatch[1]!;
        const existing = storedApprovals.get(id) || { id, action_type: "launch_ad_campaign", payload: {} };
        const updated = { ...existing, status: "approved" };
        storedApprovals.set(id, updated);
        return { status: 200, data: { approval: updated } };
      }
      if (subPath === "/tasks" && method === "POST") {
        const b = body as Record<string, unknown>;
        return {
          status: 201,
          data: {
            task: {
              id: `task_${++seq}`,
              title: b.title,
              status: b.status || "in_progress",
              assignee_agent_id: b.assignee_agent_id,
              dependencies: b.dependencies || [],
            },
          },
        };
      }
      return { status: 200, data: { tasks: [] } };
    };

    try {
      // =========================================================================
      // STAGE 1: idea_only — REM Teardown, [E#] Validation, PRD, Stage-Guarded Copy
      // =========================================================================
      const ideaBundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
      expect(ideaBundle.productTruth.stage).toBe("idea_only");
      await fs.writeFile(
        path.join(tempDir, "company", "PRODUCT_TRUTH.json"),
        JSON.stringify(ideaBundle.productTruth, null, 2),
        "utf-8"
      );

      // Growth runs REM competitor teardown (offline-safe custom fetchImpl)
      const tdRes = await runCompanyResearch({
        source: "teardown",
        url: "rivalclinic.com",
        projectPath: tempDir,
        httpOptions: { resolveDns: async () => [{ address: "93.184.216.34", family: 4 }] },
        fetchImpl: async (input) => {
          const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (u.endsWith("/robots.txt")) {
            return new Response("User-agent: GPTBot\nAllow: /\nSitemap: https://rivalclinic.com/sitemap.xml\n");
          }
          if (u.endsWith("/sitemap.xml")) {
            return new Response(
              `<urlset><url><loc>https://rivalclinic.com/integrations/dentrix</loc></url><url><loc>https://rivalclinic.com/integrations/opendental</loc></url></urlset>`
            );
          }
          if (u.includes("rivalclinic.com")) {
            return new Response(
              `<html><head><title>RivalClinic — Dental Reminders</title><script>fbq('init','77777777');</script></head><body><h1>Dental SMS</h1><p>$99/mo per clinic</p></body></html>`
            );
          }
          return new Response("{}", { status: 200 });
        },
      });
      const teardownRunId = tdRes.teardown?.runId;
      expect(teardownRunId).toBeDefined();
      expect(tdRes.teardown?.scorecard).toHaveLength(21);
      expect(tdRes.items.length).toBeGreaterThanOrEqual(2);

      // Dangling [E99] citation is rejected in-turn (422); valid [E1] citation succeeds (201)
      const badTdArt = await companyService.proxyBlackboardRequest(tempDir, "/artifacts", "POST", {
        type: "research",
        title: "RivalClinic Teardown Summary",
        data: {
          runId: teardownRunId,
          summary: "RivalClinic runs Meta retargeting [E99].",
        },
      });
      expect(badTdArt.status).toBe(422);

      const goodTdArt = await companyService.proxyBlackboardRequest(tempDir, "/artifacts", "POST", {
        type: "research",
        title: "RivalClinic Teardown Summary",
        data: {
          runId: teardownRunId,
          summary: "RivalClinic charges $99/mo and fires Meta Pixel on its landing page [E1].",
        },
      });
      expect(goodTdArt.status).toBe(201);

      // Product publishes PRD -> emits spec.approved -> wakes ops
      dispatchedLog.length = 0;
      const prdArt = await companyService.proxyBlackboardRequest(tempDir, "/artifacts", "POST", {
        type: "spec",
        title: "PRD: 2-Tap SMS Confirmation & Waitlist Backfill",
        data: {
          artifact_kind: "prd",
          agent_role: "product",
          summary: "Defines /appointments route, Twilio webhook, and $49/chair/mo Clinic Starter tier.",
        },
      });
      expect(prdArt.status).toBe(201);
      expect(dispatchedLog).toContain("ops");

      // Copywriter blocked structurally (422) when referencing a nonexistent attachment, passes with valid waitlist copy
      const prematurePost = await companyService.proxyBlackboardRequest(tempDir, "/approvals", "POST", {
        action_type: "publish_post",
        payload: {
          channel: "twitter",
          body: "ChairPulse preview card",
          image_path: "company/artifacts/growth/missing-launch-card.png",
        },
      });
      expect(prematurePost.status).toBe(422);

      const waitlistPost = await companyService.proxyBlackboardRequest(tempDir, "/approvals", "POST", {
        action_type: "publish_post",
        payload: {
          channel: "twitter",
          body: "Building ChairPulse so dental front desks stop spending 2 hours a day on confirmation calls. Reply if you want early beta access.",
        },
      });
      expect(waitlistPost.status).toBe(201);

      // =========================================================================
      // STAGE 2: building — Engineering Milestone, Support Bug Triage, Changelog
      // =========================================================================
      await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
      await fs.writeFile(
        path.join(tempDir, "package.json"),
        JSON.stringify({ name: "chairpulse", dependencies: { react: "^19.0.0", stripe: "^17.0.0" } }),
        "utf-8"
      );
      await fs.writeFile(
        path.join(tempDir, "index.html"),
        `<html><head><title>ChairPulse</title><meta property="og:title" content="ChairPulse" /><script>fbq('init','1234567890');</script></head><body><div id="root"></div></body></html>`,
        "utf-8"
      );
      await fs.writeFile(
        path.join(tempDir, "src", "App.tsx"),
        `export default function App() { return <Routes><Route path="/" element={<Home />} /><Route path="/lp/dental-sms" element={<Landing />} /></Routes>; }\nexport const STARTER_PLAN = { name: "Clinic Starter", price: "$49/mo" };`,
        "utf-8"
      );
      await runGit(tempDir, ["add", "."]);
      await runGit(tempDir, ["commit", "-m", "feat: implement SMS confirmation schedule and /lp/dental-sms"]);
      const headSha = await runGit(tempDir, ["rev-parse", "HEAD"]);
      await fs.writeFile(
        path.join(tempDir, ".80degrees_checkpoints.json"),
        JSON.stringify({
          steps: [{ step_id: "step_1", step_number: 1, prompt: "Build SMS confirmation schedule", commit_hash: headSha }],
        }),
        "utf-8"
      );

      const milestone = await companyService.recordGitMilestoneOnBlackboard(
        tempDir,
        "chairpulse",
        {
          step_id: "step_1",
          step_number: 1,
          commit_hash: headSha,
          prompt: "Build SMS confirmation schedule",
          timestamp: new Date().toISOString(),
        },
        undefined,
        undefined,
        { immediateMilestoneTriggers: true }
      );
      expect(milestone.milestoneDispatches.length).toBeGreaterThanOrEqual(1);

      // Support publishes bug_reproduction -> emits bug.confirmed
      const bugArt = await companyService.proxyBlackboardRequest(tempDir, "/artifacts", "POST", {
        type: "generic",
        title: "DST appointment reminder 1-hour shift",
        data: {
          artifact_kind: "bug_reproduction",
          agent_role: "support",
          severity: "high",
          route: "/lp/dental-sms",
          reproduction_steps: ["Book slot across DST boundary"],
          suspected_files: ["src/App.tsx"],
        },
      });
      expect(bugArt.status).toBe(201);

      // Changelog cuts v0.2.0 release notes -> emits release_notes.published -> wakes copywriter & growth
      dispatchedLog.length = 0;
      await fs.mkdir(path.join(tempDir, "company"), { recursive: true });
      await fs.writeFile(
        path.join(tempDir, "company", "CHANGELOG.md"),
        "## v0.2.0\n\n- Added 2-way SMS dental confirmation schedule and /lp/dental-sms landing page.\n",
        "utf-8"
      );
      const relArt = await companyService.proxyBlackboardRequest(tempDir, "/artifacts", "POST", {
        type: "generic",
        title: "v0.2.0 Release Notes",
        data: {
          artifact_kind: "release_notes",
          version: "v0.2.0",
          commit_range: headSha.slice(0, 8),
          end_commit: headSha.slice(0, 8),
          summary: "Added 2-way SMS dental confirmation schedule and /lp/dental-sms landing page.",
          features: ["2-way SMS appointment confirmations"],
          improvements: [],
          fixes: [],
          markdown_path: "company/CHANGELOG.md",
        },
      });
      expect(relArt.status).toBe(201);
      expect(dispatchedLog.sort()).toEqual(["copywriter", "growth"]);

      // =========================================================================
      // STAGE 3: live — Creative Media, Sales Enrichment, Paid Ads & Finance Gates
      // =========================================================================
      const liveAppServer = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch() {
          return new Response("<html><head><title>ChairPulse</title></head><body>Fill Empty Dental Chairs</body></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          });
        },
      });
      const liveBaseUrl = `http://127.0.0.1:${liveAppServer.port}`;
      await fs.writeFile(
        path.join(tempDir, ".80degrees_meta.json"),
        JSON.stringify({
          initialPrompt: "Build ChairPulse: 2-way SMS appointment reminders for dental clinics",
          liveUrl: liveBaseUrl,
        }),
        "utf-8"
      );
      const liveBundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
      await fs.writeFile(
        path.join(tempDir, "company", "PRODUCT_TRUTH.json"),
        JSON.stringify(liveBundle.productTruth, null, 2),
        "utf-8"
      );

      // Creative publishes demo_video -> emits campaign.assets_ready -> wakes copywriter & growth
      dispatchedLog.length = 0;
      const demoVideoDiskPath = path.join(tempDir, "company", "artifacts", "growth", "chairpulse-9x16.mp4");
      await fs.mkdir(path.dirname(demoVideoDiskPath), { recursive: true });
      await fs.writeFile(demoVideoDiskPath, new Uint8Array(Buffer.from("00000018ftypmp42isom", "utf-8")));
      const demoArt = await companyService.proxyBlackboardRequest(tempDir, "/artifacts", "POST", {
        type: "generic",
        title: "ChairPulse 9:16 Walkthrough",
        data: {
          artifact_kind: "demo_video",
          agent_role: "creative",
          summary: "60fps walkthrough of 2-tap SMS confirmation.",
          media_files: ["company/artifacts/growth/chairpulse-9x16.mp4"],
        },
      });
      expect(demoArt.status).toBe(201);
      expect(dispatchedLog.sort()).toEqual(["copywriter", "growth"]);

      // Sales enriches ICP clinic lead with GTM pixel + JSON-LD founder extraction
      const enriched = await enrichLead(tempDir, "oakridgedental.com", {
        allowPrivateHosts: true,
        fetchImpl: async () =>
          new Response(
            `<html><head><title>Oakridge Dental Clinic</title><script>gtag('config','AW-123456789');</script><script type="application/ld+json">{"@type":"Organization","founder":{"name":"Dr. Maya Lin","jobTitle":"Founder"}}</script></head><body><a href="mailto:maya@oakridgedental.com">Contact</a></body></html>`
          ),
      });
      expect(enriched.enriched).toBe(true);
      expect(enriched.lead?.contact_name).toBe("Dr. Maya Lin");

      // Growth stages PAUSED Meta Ad campaign via Red-Gate approval -> Founder approves -> Kill-Switch pauses bad variant
      const adAppr = await companyService.proxyBlackboardRequest(tempDir, "/approvals", "POST", {
        action_type: "launch_ad_campaign",
        payload: {
          name: "Dental No-Show Backfill — Meta",
          platform: "meta_ads",
          destination_url: `${liveBaseUrl}/lp/dental-sms`,
          headlines: ["Fill Last-Minute Dental Cancellations"],
          primary_texts: ["Automate 2-way SMS confirmations for $49/mo."],
          daily_budget_usd: 15,
          kill_switch: { max_cpa_usd: 30, min_ctr_pct_after_1000_impressions: 1.2 },
        },
      });
      expect(adAppr.status).toBe(201);
      await liveAppServer.stop(true);
      const adApprData = adAppr.data as {
        approval: { id: string };
        staged_campaign: { id: string; status: string };
      };
      expect(adApprData.staged_campaign.status).toBe("STAGED_DRAFT");

      const adResolved = await companyService.proxyBlackboardRequest(
        tempDir,
        `/approvals/${adApprData.approval.id}/resolve`,
        "POST",
        { status: "approved" }
      );
      expect(adResolved.status).toBe(200);

      dispatchedLog.length = 0;
      const health = await companyService.runScheduledAdHealthCheck(tempDir, "chairpulse", {
        [adApprData.staged_campaign.id]: [
          { variant_id: "var_1", impressions: 1600, clicks: 4, spend_usd: 22, conversions: 0 },
        ],
      });
      expect(health.pausedTotal).toBe(1);
      expect(dispatchedLog.sort()).toEqual(["finance", "ops"]);

      // Finance / Spend Ledger + Margin Alert event + 409 checkout lock
      dispatchedLog.length = 0;
      const recordedSpend = await companyService.recordCompanySpend(tempDir, "chairpulse", {
        agentId: "growth",
        category: "llm",
        amountUsd: 16.5,
      });
      expect(recordedSpend.summary.total_usd).toBe(16.5);
      await companyService.emitProjectCompanyEvent(tempDir, "chairpulse", {
        topic: "margin.alert",
        producer: "finance",
        payload: { gross_margin_pct: 42 },
      });
      expect(dispatchedLog.sort()).toEqual(["finance", "ops"]);
      const lock1 = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks/task-final-check/checkout",
        "POST",
        { execution_run_id: "run_1", agent_role: "finance" }
      );
      const lock2 = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks/task-final-check/checkout",
        "POST",
        { execution_run_id: "run_2", agent_role: "finance" }
      );
      expect(lock1.status).toBe(200);
      expect(lock2.status).toBe(409);

      const allEvents = await listCompanyEvents(tempDir, { limit: 50 });
      const emittedTopics = new Set(allEvents.events.map((e) => e.topic));
      expect(emittedTopics.has("spec.approved")).toBe(true);
      expect(emittedTopics.has("release.shipped")).toBe(true);
      expect(emittedTopics.has("bug.confirmed")).toBe(true);
      expect(emittedTopics.has("release_notes.published")).toBe(true);
      expect(emittedTopics.has("campaign.assets_ready")).toBe(true);
      expect(emittedTopics.has("ad.kill_switch_triggered")).toBe(true);
      expect(emittedTopics.has("margin.alert")).toBe(true);
    } finally {
      agentaProvisioner.dispatchAgentTurn = origDispatch;
      agentaProvisioner.callBlackboardApi = origCallBb;
      (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
        origFetchAgents;
    }
  });
});
