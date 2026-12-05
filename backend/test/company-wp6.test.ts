import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import {
  buildCompanyVaultSeedFiles,
  checkVaultWritePermission,
  ensureLocalCompanyVaultSeeded,
} from "../src/company/company-vault";
import {
  emitCompanyEvent,
  listCompanyEvents,
  MAX_EVENT_HOP_COUNT,
} from "../src/company/company-events";
import {
  evaluatePolicyGate,
  getDailySpendSummary,
  loadProjectPolicyConfig,
  parsePoliciesMarkdown,
} from "../src/company/governance-service";
import { companyService } from "../src/company/company-service";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { buildProjectContextBundle } from "../src/company/project-context";

describe("WP6: Company Vault Write-ACLs, Event Bus Loop Breaker, Policy Engine & Spend Circuit Breaker", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-wp6-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("seeds canonical company-vault (00-charter..05-legal) create-only and enforces path write-ACLs in proxyMountsRequest", async () => {
    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
    const vaultFiles = buildCompanyVaultSeedFiles({
      companyName: "ChairPulse",
      description: "Dental SMS recovery",
      productTruth: bundle.productTruth,
    });

    const paths = vaultFiles.map((f) => f.path);
    expect(paths).toContain("00-charter/VISION.md");
    expect(paths).toContain("00-charter/POLICIES.md");
    expect(paths).toContain("01-product/ICP.md");
    expect(paths).toContain("01-product/BRAND.md");
    expect(paths).toContain("01-product/PRICING.md");
    expect(paths).toContain("02-specs/README.md");
    expect(paths).toContain("03-architecture/INVARIANTS.md");
    expect(paths).toContain("04-playbooks/OPERATIONS.md");
    expect(paths).toContain("05-legal/PRIVACY_AND_SUBPROCESSORS.md");

    // Seed locally and verify create-only does not overwrite Founder edits
    await ensureLocalCompanyVaultSeeded({
      projectPath: tempDir,
      companyName: "ChairPulse",
      productTruth: bundle.productTruth,
    });
    const policiesPath = path.join(tempDir, ".80degrees", "vault", "00-charter", "POLICIES.md");
    await fs.writeFile(policiesPath, "# Custom Founder Policy\ndaily_cap_usd: 10\ndaily_media_cap_usd: 2\n", "utf-8");
    await ensureLocalCompanyVaultSeeded({
      projectPath: tempDir,
      companyName: "ChairPulse",
      productTruth: bundle.productTruth,
    });
    const parsed = await loadProjectPolicyConfig(tempDir);
    expect(parsed.daily_cap_usd).toBe(10);
    expect(parsed.daily_media_cap_usd).toBe(2);

    // Direct ACL unit checks
    expect(checkVaultWritePermission("00-charter/POLICIES.md", "ops").allowed).toBe(false);
    expect(checkVaultWritePermission("01-product/PRICING.md", "growth").allowed).toBe(false);
    expect(checkVaultWritePermission("05-legal/PRIVACY.md", "growth").allowed).toBe(false);
    expect(checkVaultWritePermission("05-legal/PRIVACY.md", "finance").allowed).toBe(true);
    expect(checkVaultWritePermission("02-specs/sms-prd.md", "product").allowed).toBe(true);
    expect(checkVaultWritePermission("03-architecture/auth.md", "qa").allowed).toBe(true);
    expect(checkVaultWritePermission("00-charter/POLICIES.md", "founder").allowed).toBe(true);

    // Code-enforced HTTP 403 rejection inside CompanyService.proxyMountsRequest
    const deniedPricing = await companyService.proxyMountsRequest(
      tempDir,
      "chairpulse",
      "/mount-agent-growth/files?path=01-product/PRICING.md",
      "PUT",
      { content: "Free forever!" },
      "growth"
    );
    expect(deniedPricing.status).toBe(403);

    const deniedPolicies = await companyService.proxyMountsRequest(
      tempDir,
      "chairpulse",
      "/mount-agent-ops/files?path=00-charter/POLICIES.md",
      "PUT",
      { content: "daily_cap_usd: 99999" },
      "ops"
    );
    expect(deniedPolicies.status).toBe(403);

    // Verify re-running ensureLocalCompanyVaultSeeded is create-only and never overwrites custom founder edits
    const policiesAbs = path.join(tempDir, ".80degrees", "vault", "00-charter", "POLICIES.md");
    await fs.writeFile(policiesAbs, "# Custom Founder Policies\ndaily_cap_usd: 99\n", "utf-8");
    const reseeded = await ensureLocalCompanyVaultSeeded({
      projectPath: tempDir,
      companyName: "ChairPulse",
      description: "Dental SMS recovery",
      productTruth: bundle.productTruth,
    });
    expect(reseeded.length).toBe(9);
    expect(await fs.readFile(policiesAbs, "utf-8")).toContain("daily_cap_usd: 99");
  });

  test("routes company_events to department subscribers and halts infinite loops at hop_count = 5", async () => {
    const deliveredTo: string[][] = [];
    const deadLettered: string[] = [];

    const okEvt = await emitCompanyEvent(tempDir, {
      topic: "spec.approved",
      producer: "product",
      payload: { prd: "02-specs/sms-backfill.md" },
      hop_count: MAX_EVENT_HOP_COUNT,
      onDeliver: (_evt, subs) => {
        deliveredTo.push(subs);
      },
    });
    expect(okEvt.status).toBe("delivered");
    expect(okEvt.subscribers).toEqual(["ops", "engineering"]);
    expect(deliveredTo).toEqual([["ops", "engineering"]]);

    // hop_count = 5 trips loop-breaker -> dead-lettered and alerts ops
    const loopEvt = await emitCompanyEvent(tempDir, {
      topic: "bug.confirmed",
      producer: "qa",
      payload: { loop: true },
      hop_count: 5,
      onDeliver: () => {
        throw new Error("Should never deliver when hop_count > 4");
      },
      onDeadLetter: (evt) => {
        deadLettered.push(evt.id);
      },
    });
    expect(loopEvt.status).toBe("dead_lettered");
    expect(loopEvt.dead_letter_reason).toContain("hop_count=5");
    expect(loopEvt.subscribers).toEqual(["ops"]);
    expect(deadLettered).toEqual([loopEvt.id]);

    const log = await listCompanyEvents(tempDir);
    expect(log.events.length).toBe(1);
    expect(log.deadLetters.length).toBe(1);
  });

  test("evaluates Green/Yellow/Red policies, tracks spend_ledger, and pauses Agenta trigger schedules on daily_cap_usd breach", async () => {
    const policy = parsePoliciesMarkdown("daily_cap_usd: 10\ndaily_media_cap_usd: 3\nyellow_budget_reallocation_pct: 15\n");
    expect(policy.daily_cap_usd).toBe(10);

    // Seed custom POLICIES.md ($10 daily cap)
    await fs.mkdir(path.join(tempDir, ".80degrees", "vault", "00-charter"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, ".80degrees", "vault", "00-charter", "POLICIES.md"),
      "daily_cap_usd: 10\ndaily_media_cap_usd: 3\nyellow_budget_reallocation_pct: 15\n",
      "utf-8"
    );

    // Green / Yellow / Red predicates
    expect(evaluatePolicyGate({ action: "read_codebase", policy }).tier).toBe("green");
    expect(evaluatePolicyGate({ action: "publish_post", policy }).tier).toBe("red");
    expect(
      evaluatePolicyGate({ action: "budget_reallocation", policy, reallocationPct: 10 }).allowed_autonomous
    ).toBe(true);
    const overRealloc = evaluatePolicyGate({
      action: "budget_reallocation",
      policy,
      reallocationPct: 25,
    });
    expect(overRealloc.tier).toBe("red");
    expect(overRealloc.upgraded_to_red).toBe(true);

    // Mock Agenta trigger schedules so daily_cap_usd breach pauses active schedules automatically
    const stoppedScheduleIds: string[] = [];
    const origProxyTriggers = companyService.proxyTriggersRequest.bind(companyService);
    companyService.proxyTriggersRequest = (async (_pPath, _pName, subPath, method) => {
      if (subPath === "/schedules/query" && method === "POST") {
        return {
          status: 200,
          data: {
            schedules: [
              { id: "sched-growth-daily", status: "active" },
              { id: "sched-already-stopped", status: "stopped" },
              { id: "sched-sales-cron", status: "running" },
            ],
          },
        };
      }
      const stopMatch = subPath.match(/^\/schedules\/([^/]+)\/stop$/);
      if (stopMatch && method === "POST") {
        stoppedScheduleIds.push(stopMatch[1]);
        return { status: 200, data: { schedule: { id: stopMatch[1], status: "stopped" } } };
      }
      return { status: 200, data: {} };
    }) as typeof companyService.proxyTriggersRequest;

    try {
      // 1. Spend $8.50 (85% of $10 cap) -> crosses 80% threshold, emits budget.threshold_80, does NOT trip breaker yet
      const s1 = await companyService.recordCompanySpend(tempDir, "chairpulse", {
        agentId: "growth",
        category: "llm",
        amountUsd: 8.5,
        tokens: 180_000,
      });
      expect(s1.justCrossed80).toBe(true);
      expect(s1.justTrippedBreaker).toBe(false);
      expect(stoppedScheduleIds).toEqual([]);

      // Yellow-gate media call pushing total over $10 upgrades to Red
      const mediaGate = evaluatePolicyGate({
        action: "media_proxy",
        policy,
        dailySpend: s1.summary,
        estimatedCostUsd: 2.0,
      });
      expect(mediaGate.tier).toBe("red");
      expect(mediaGate.upgraded_to_red).toBe(true);

      // 2. Additional $2.00 spend ($10.50 total >= $10 cap) -> trips circuit breaker & stops active schedules!
      const s2 = await companyService.recordCompanySpend(tempDir, "chairpulse", {
        agentId: "creative",
        category: "media",
        amountUsd: 2.0,
      });
      expect(s2.justTrippedBreaker).toBe(true);
      expect(s2.summary.circuit_breaker_tripped).toBe(true);
      expect(stoppedScheduleIds).toEqual(["sched-growth-daily", "sched-sales-cron"]);
      expect(s2.summary.paused_schedule_ids).toEqual(["sched-growth-daily", "sched-sales-cron"]);

      const persistedSummary = await getDailySpendSummary(tempDir);
      expect(persistedSummary.circuit_breaker_tripped).toBe(true);
      expect(persistedSummary.by_category.llm).toBe(8.5);
      expect(persistedSummary.by_category.media).toBe(2.0);

      const evts = await listCompanyEvents(tempDir);
      expect(evts.events.some((e) => e.topic === "budget.threshold_80")).toBe(true);
      expect(evts.events.some((e) => e.topic === "margin.alert")).toBe(true);
    } finally {
      companyService.proxyTriggersRequest = origProxyTriggers;
    }
  });
});
