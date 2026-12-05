import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { listAdCampaigns, stageAdCampaign } from "../src/company/ads-guard";
import { emitCompanyEvent, listCompanyEvents } from "../src/company/company-events";
import {
  closeCompanyStateDb,
  dbAcquireTaskCheckout,
  dbClaimDispatchCooldown,
} from "../src/company/company-state-db";
import { CompanyService } from "../src/company/company-service";
import { getWorkspaceActiveLease, renewWorkspaceActiveLease } from "../src/company/git-sync-service";
import { getDailySpendSummary, recordSpendEntry } from "../src/company/governance-service";
import {
  listLeads,
  readCompanyReleaseState,
  readCompanyStateSidecar,
  upsertLeads,
} from "../src/company/leads-service";

describe("Phase A-1 — Transactional SQLite WAL Company Store & Legacy JSON Migration", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-state-db-test-"));
  });

  afterEach(async () => {
    closeCompanyStateDb(tempDir);
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("automatically migrates existing .80degrees_company_state.json records into company.sqlite on first open", async () => {
    const today = new Date().toISOString().slice(0, 10);
    await fs.writeFile(
      path.join(tempDir, ".80degrees_company_state.json"),
      JSON.stringify(
        {
          schema_version: 1,
          updated_at: "2026-12-01T00:00:00.000Z",
          tasksMeta: { "task-legacy-1": { department: "sales", budget_limit_usd: 2 } },
          releaseState: {
            last_released_commit: "abc1234",
            last_version: "v0.3.0",
            last_released_at: "2026-12-01T00:00:00.000Z",
            history: [{ version: "v0.3.0", commit: "abc1234", released_at: "2026-12-01T00:00:00.000Z" }],
          },
          leads: [
            {
              id: "lead_legacy_1",
              company: "Legacy Dental",
              domain: "legacydental.com",
              contact_name: "Dr. Sam Lee",
              contact_email: "sam@legacydental.com",
              role: "Founder",
              stage: "qualified",
              icp_score: 89,
              source: "manual",
              signal: null,
              signal_url: null,
              notes: null,
              crm_external_id: null,
              created_at: "2026-12-01T00:00:00.000Z",
              updated_at: "2026-12-01T00:00:00.000Z",
            },
          ],
          spendLedger: [
            {
              id: "sp_legacy_1",
              date: today,
              agent_id: "growth",
              category: "llm",
              amount_usd: 1.25,
              timestamp: "2026-12-05T01:00:00.000Z",
            },
          ],
          companyEvents: [
            {
              id: "evt_legacy_1",
              topic: "spec.approved",
              producer: "product",
              payload: { title: "Legacy PRD" },
              hop_count: 0,
              correlation_id: "corr_1",
              subscribers: ["ops", "engineering"],
              status: "delivered",
              created_at: "2026-12-01T00:00:00.000Z",
            },
          ],
        },
        null,
        2
      ),
      "utf-8"
    );

    const leads = await listLeads(tempDir);
    expect(leads).toHaveLength(1);
    expect(leads[0]?.domain).toBe("legacydental.com");
    expect(fsSync.existsSync(path.join(tempDir, ".80degrees", "company.sqlite"))).toBe(true);

    const rel = await readCompanyReleaseState(tempDir);
    expect(rel.last_version).toBe("v0.3.0");

    const spend = await getDailySpendSummary(tempDir, today);
    expect(spend.total_usd).toBeCloseTo(1.25, 4);

    const evts = await listCompanyEvents(tempDir);
    expect(evts.events).toHaveLength(1);
    expect(evts.events[0]?.id).toBe("evt_legacy_1");

    const sidecar = await readCompanyStateSidecar(tempDir);
    expect(sidecar.tasksMeta).toEqual({ "task-legacy-1": { department: "sales", budget_limit_usd: 2 } });
  });

  test("preserves 100% of 50 simultaneous parallel writes across leads, spend, events, ad campaigns, and workspace leases", async () => {
    const today = "2026-12-05";

    const parallelOps: Array<Promise<unknown>> = [];

    // 20 concurrent lead upserts
    for (let i = 1; i <= 20; i++) {
      parallelOps.push(
        upsertLeads(tempDir, [
          {
            company: `Clinic ${i}`,
            domain: `clinic-${i}.com`,
            contact_email: `hello@clinic-${i}.com`,
            stage: "qualified",
            icp_score: 70 + (i % 20),
          },
        ])
      );
    }

    // 15 concurrent spend entries ($0.10 each = $1.50 exact total)
    for (let i = 1; i <= 15; i++) {
      parallelOps.push(
        recordSpendEntry(tempDir, {
          agentId: i % 2 === 0 ? "growth" : "sales",
          category: "llm",
          amountUsd: 0.1,
          date: today,
        })
      );
    }

    // 10 concurrent event emissions
    for (let i = 1; i <= 10; i++) {
      parallelOps.push(
        emitCompanyEvent(tempDir, {
          topic: "warm_threads.detected",
          producer: "growth",
          payload: { seq: i },
        })
      );
    }

    // 4 concurrent staged ad campaigns + 1 concurrent workspace lease heartbeat
    for (let i = 1; i <= 4; i++) {
      parallelOps.push(
        stageAdCampaign(tempDir, {
          name: `Campaign ${i}`,
          platform: "meta_ads",
          destination_url: "https://dentflow.app/",
          headlines: [`Hook ${i}`],
          primary_texts: [`Body ${i}`],
          daily_budget_usd: 10,
          kill_switch: { max_cpa_usd: 30, min_ctr_pct_after_1000_impressions: 1.0 },
        })
      );
    }
    parallelOps.push(renewWorkspaceActiveLease(tempDir, "local_studio", 30_000));

    await Promise.all(parallelOps);

    // Zero lost rows across all 5 tables!
    const allLeads = await listLeads(tempDir);
    expect(allLeads).toHaveLength(20);

    const spendSummary = await getDailySpendSummary(tempDir, today);
    expect(spendSummary.total_usd).toBeCloseTo(1.5, 4);

    const events = await listCompanyEvents(tempDir, { limit: 50 });
    expect(events.events).toHaveLength(10);

    const campaigns = await listAdCampaigns(tempDir);
    expect(campaigns).toHaveLength(4);

    const lease = await getWorkspaceActiveLease(tempDir);
    expect(lease?.active).toBe(true);
  });

  test("Phase A-2: persists 409 task checkout locks and dispatch cooldowns across server restarts, and auto-expires crashed leases", async () => {
    const projId = "00000000-0000-0000-0000-000000000001";

    // 1. Instance #1 acquires task checkout lock + claims dispatch cooldown
    const svcBeforeRestart = new CompanyService();
    const claim1 = svcBeforeRestart.acquireTaskExecutionCheckout(
      tempDir,
      projId,
      "task-persist-1",
      "run_alpha",
      "sales",
      60_000
    );
    expect(claim1.acquired).toBe(true);
    expect(dbClaimDispatchCooldown(tempDir, projId, "task-persist-1", 15_000, 1_000_000)).toBe(
      true
    );

    // 2. Simulate full server restart: close SQLite handle and instantiate a brand-new CompanyService
    closeCompanyStateDb(tempDir);
    const svcAfterRestart = new CompanyService();

    // Competing run_beta is STILL rejected (409) after restart!
    const competingAfterRestart = svcAfterRestart.acquireTaskExecutionCheckout(
      tempDir,
      projId,
      "task-persist-1",
      "run_beta",
      "sales",
      60_000
    );
    expect(competingAfterRestart.acquired).toBe(false);
    expect(competingAfterRestart.holder.executionRunId).toBe("run_alpha");

    // Dispatch cooldown ALSO survives restart within 15s window, and re-opens after 15s
    expect(dbClaimDispatchCooldown(tempDir, projId, "task-persist-1", 15_000, 1_005_000)).toBe(
      false
    );
    expect(dbClaimDispatchCooldown(tempDir, projId, "task-persist-1", 15_000, 1_016_000)).toBe(
      true
    );

    // 3. Crash recovery: if run_crashed dies without releasing, lock unlocks automatically once lease expires
    const crashLock = dbAcquireTaskCheckout(tempDir, {
      projectId: projId,
      taskId: "task-crashed-2",
      executionRunId: "run_crashed",
      agentId: "growth",
      ttlMs: 5_000,
      nowMs: 2_000_000,
    });
    expect(crashLock.acquired).toBe(true);

    // Before 5s expiry -> blocked
    expect(
      dbAcquireTaskCheckout(tempDir, {
        projectId: projId,
        taskId: "task-crashed-2",
        executionRunId: "run_recovery",
        nowMs: 2_004_000,
      }).acquired
    ).toBe(false);

    // At/after 5s expiry -> automatically unlocked and claimed by run_recovery!
    const recovered = dbAcquireTaskCheckout(tempDir, {
      projectId: projId,
      taskId: "task-crashed-2",
      executionRunId: "run_recovery",
      nowMs: 2_005_001,
    });
    expect(recovered.acquired).toBe(true);
    expect(recovered.holder.executionRunId).toBe("run_recovery");
  });
});
