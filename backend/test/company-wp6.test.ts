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

describe("WP6: Company Vault Write-ACLs, Event Bus Loop Breaker, Policy Engine & Spend Ledger", () => {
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
    await fs.writeFile(
      policiesPath,
      "# Custom Founder Policy\nyellow_budget_reallocation_pct: 20\n",
      "utf-8"
    );
    await ensureLocalCompanyVaultSeeded({
      projectPath: tempDir,
      companyName: "ChairPulse",
      productTruth: bundle.productTruth,
    });
    const parsed = await loadProjectPolicyConfig(tempDir);
    expect(parsed.yellow_budget_reallocation_pct).toBe(20);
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
      { content: "yellow_budget_reallocation_pct: 99" },
      "ops"
    );
    expect(deniedPolicies.status).toBe(403);

    // Verify re-running ensureLocalCompanyVaultSeeded is create-only and never overwrites custom founder edits
    const policiesAbs = path.join(tempDir, ".80degrees", "vault", "00-charter", "POLICIES.md");
    await fs.writeFile(
      policiesAbs,
      "# Custom Founder Policies\nyellow_budget_reallocation_pct: 25\n",
      "utf-8"
    );
    const reseeded = await ensureLocalCompanyVaultSeeded({
      projectPath: tempDir,
      companyName: "ChairPulse",
      description: "Dental SMS recovery",
      productTruth: bundle.productTruth,
    });
    expect(reseeded.length).toBe(9);
    expect(await fs.readFile(policiesAbs, "utf-8")).toContain(
      "yellow_budget_reallocation_pct: 25"
    );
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

  test("evaluates Green/Yellow/Red policies and tracks spend_ledger by category and agent", async () => {
    const policy = parsePoliciesMarkdown("yellow_budget_reallocation_pct: 15\n");
    expect(policy.yellow_budget_reallocation_pct).toBe(15);

    await fs.mkdir(path.join(tempDir, ".80degrees", "vault", "00-charter"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, ".80degrees", "vault", "00-charter", "POLICIES.md"),
      "yellow_budget_reallocation_pct: 15\n",
      "utf-8"
    );

    // Green / Yellow / Red predicates
    expect(evaluatePolicyGate({ action: "read_codebase", policy }).tier).toBe("green");
    expect(evaluatePolicyGate({ action: "publish_post", policy }).tier).toBe("red");
    expect(evaluatePolicyGate({ action: "media_proxy", policy }).tier).toBe("yellow");
    expect(
      evaluatePolicyGate({ action: "budget_reallocation", policy, reallocationPct: 10 })
        .allowed_autonomous
    ).toBe(true);
    const overRealloc = evaluatePolicyGate({
      action: "budget_reallocation",
      policy,
      reallocationPct: 25,
    });
    expect(overRealloc.tier).toBe("red");
    expect(overRealloc.upgraded_to_red).toBe(true);

    await companyService.recordCompanySpend(tempDir, "chairpulse", {
      agentId: "growth",
      category: "llm",
      amountUsd: 8.5,
      tokens: 180_000,
    });
    await companyService.recordCompanySpend(tempDir, "chairpulse", {
      agentId: "creative",
      category: "media",
      amountUsd: 2.0,
    });

    const persistedSummary = await getDailySpendSummary(tempDir);
    expect(persistedSummary.total_usd).toBe(10.5);
    expect(persistedSummary.by_category.llm).toBe(8.5);
    expect(persistedSummary.by_category.media).toBe(2.0);
    expect(persistedSummary.by_agent.growth).toBe(8.5);
    expect(persistedSummary.by_agent.creative).toBe(2.0);
  });
});
