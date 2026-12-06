import * as fs from "node:fs/promises";
import * as crypto from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  validateCompanyDeliverable,
  validateCompetitorTeardownMarkdown,
} from "../src/company/artifact-validator";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { companyService } from "../src/company/company-service";
import { registerSyntheticTestId } from "../src/company/company-runtime-config";
import { CompanyDomainToolDispatcher } from "../src/company/company-tools-dispatcher";
import type { ProductTruth } from "../src/company/product-truth";
import { saveTeardownBundle } from "../src/company/rem/index";
import type { EvidenceBundle } from "../src/company/rem/types";

function makeSampleTruth(stage: ProductTruth["stage"] = "live"): ProductTruth {
  return {
    schema_version: 1,
    updated_at: "2026-12-01T00:00:00.000Z",
    stage,
    product_name: "ChairPulse",
    tagline: "SMS appointment confirmations for dental clinics",
    founder_initial_prompt: "Build dental SMS reminder tool",
    brand_tokens: {
      primary_color: "#0F766E",
      background_color: "#0B1120",
      accent_color: "#14B8A6",
      font_sans: "Inter",
      font_mono: "JetBrains Mono",
      logo_mount_path: null,
    },
    verified_routes: [{ path: "/", kind: "landing", headline: "Fill Empty Dental Chairs" }],
    verified_features: ["2-way SMS appointment confirmation"],
    pricing_tiers: [{ name: "Clinic Starter", price: "$49/chair/mo", source_file: "src/Pricing.tsx" }],
    installed_sdks: {
      analytics: null,
      payments: "stripe",
      error_monitoring: null,
      has_og_tags: true,
      has_sitemap: true,
      has_llms_txt: true,
      ad_pixels: ["meta_pixel"],
    },
    live_url: stage === "live" ? "https://chairpulse.app" : null,
    deployment: {
      url: stage === "live" ? "https://chairpulse.app" : null,
      source: stage === "live" ? "manual" : "none",
      status: stage === "live" ? "live" : "none",
      http_status: stage === "live" ? 200 : null,
      checked_at: "2026-12-01T00:00:00.000Z",
    },
    recent_commits: [],
    screenshots: [],
  };
}

describe("Task 5 — Unified ArtifactOutputValidator & REM [E#] Grounding Gate", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-artifact-val-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("Phase 5.1a: validateCompetitorTeardownMarkdown enforces [E#] citations, sections, grounded playbook, and zero invented spend", () => {
    const bundle: Pick<EvidenceBundle, "evidence" | "unknowns"> = {
      evidence: [
        { id: "E1", source: "website", kind: "observation", title: "Homepage", observedAt: "", data: {} },
        { id: "E2", source: "meta_ads", kind: "observation", title: "Meta Ads", observedAt: "", data: {} },
        { id: "E3", source: "seo", kind: "derivation", title: "Sitemap", observedAt: "", data: {} },
      ],
      unknowns: [{ channel: "paid_tiktok", reason: "No public API" }],
    };

    const validReport = `# How RivalApp Gets Customers
**One-line verdict:** Paid Meta video ads feeding a self-serve free trial [E1, E2].
## TL;DR
- Scales 60+ day Meta video winners [E2].
- Compounds programmatic integration pages [E3].
- Converts self-serve trials on homepage [E1].
## Channel scorecard
| Channel | Status |
## The engine
Loop from Meta ads to trial [E1, E2].
## Paid
Longest-running ad active 90 days [E2].
## Organic social
Active short-form hooks [E1].
## SEO & AI search
Indexed programmatic folders [E3].
## Founders & people
Founder profile [E1].
## Reddit
Community threads [E1].
## Funnel & monetization
Self-serve trial [E1].
## Steal this playbook
1. Ship 3 hook variants adapted from their 90d format [E2].
2. Launch /integrations/* pages [E3].
3. Wire trial CTA above the fold [E1].
4. Test mobile video aspect 9:16 [E2].
5. Re-run diff after 14 days [E2].
## Unknowns & how to check
- paid_tiktok: check manually.`;

    expect(validateCompetitorTeardownMarkdown(validReport, bundle).ok).toBe(true);

    // Dangling [E99] and invented "$25k/mo in ad spend" fail deterministically
    const badReport = `${validReport}\nThey spend $25k/mo in ad spend according to [E99].`;
    const badRes = validateCompetitorTeardownMarkdown(badReport, bundle);
    expect(badRes.ok).toBe(false);
    expect(badRes.checks.find((c) => c.name === "citations_resolve")?.ok).toBe(false);
    expect(badRes.checks.find((c) => c.name === "no_invented_spend")?.ok).toBe(false);
  });

  test("Phase 5.1b: validateCompanyDeliverable blocks idea_only launch claims, unverified prices, AI slop/tells, raw UUIDs, and dangling [E#] citations", async () => {
    // 1. Blocks shipped claims + slop + contrast tell + unverified $199/mo + UUID leak on idea_only launch_kit
    const blockedCopy = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "launch_kit",
      title: "ChairPulse Launch Thread",
      payload: {
        body: "ChairPulse is now live! It's not just an SMS tool, it's a game-changing clinic engine for $199/mo (wf 11111111-2222-4333-8444-555555555555).",
      },
      productTruth: makeSampleTruth("idea_only"),
    });
    expect(blockedCopy.valid).toBe(false);
    const gates = blockedCopy.violations.map((v) => v.gate);
    expect(gates).toContain("stage_guard");
    expect(gates).toContain("banned_slop");
    expect(gates).toContain("ai_tell");
    expect(gates).toContain("unverified_pricing");
    expect(gates).toContain("uuid_leak");

    // 2. Clean live-stage copy citing verified $49/chair/mo passes
    const cleanCopy = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "publish_post",
      payload: {
        body: "ChairPulse confirms dental appointments via 2-way SMS and backfills last-minute cancellations automatically. Plans start at $49/chair/mo.",
      },
      productTruth: makeSampleTruth("live"),
    });
    expect(cleanCopy.valid).toBe(true);

    // 3. Research artifact citing [E5] fails when saved teardown run only has E1..E2, and passes when citing [E1]
    const fullBundle: EvidenceBundle = {
      runId: "rem_20261203_abc123",
      tool: { name: "crbn-rem", version: "1.0.0" },
      target: { input: "rival.io", kind: "website", url: "https://rival.io", domain: "rival.io", brand: "Rival" },
      generatedAt: "2026-12-03T00:00:00.000Z",
      brand: "Rival",
      discovered: { socials: {}, people: [], appStoreIds: [], playIds: [], logos: [], founderHints: [] },
      scorecard: [],
      engines: [],
      evidence: [
        { id: "E1", source: "website", kind: "observation", title: "Homepage", observedAt: "", data: {} },
        { id: "E2", source: "seo", kind: "derivation", title: "Sitemap", observedAt: "", data: {} },
      ],
      unknowns: [],
      sources: [],
      credits: { scrapecreators: 0, keySource: "none" },
      content: [],
      identity: { logos: [], founders: [] },
    };
    await saveTeardownBundle(tempDir, fullBundle);

    const badResearch = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "research",
      title: "Rival Summary",
      payload: {
        runId: "rem_20261203_abc123",
        summary: "Rival runs 50 ads [E5] and spends $40,000/month in ad spend.",
      },
    });
    expect(badResearch.valid).toBe(false);
    expect(badResearch.violations.map((v) => v.gate)).toContain("dangling_citation");
    expect(badResearch.violations.map((v) => v.gate)).toContain("invented_ad_spend");

    const goodResearch = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "research",
      title: "Rival Summary",
      payload: {
        runId: "rem_20261203_abc123",
        summary: "Rival positions around fast setup [E1] and indexes programmatic integration pages [E2].",
      },
    });
    expect(goodResearch.valid).toBe(true);
  });

  test("Phase 5.2: CompanyDomainToolDispatcher & proxyBlackboardRequest intercept bad artifacts/approvals (including linked .md files) and allow self-corrected retries", async () => {
    // Write PRODUCT_TRUTH.json (idea_only stage) and a saved REM teardown bundle with E1..E2
    await fs.mkdir(path.join(tempDir, "company", "artifacts", "growth"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "company", "PRODUCT_TRUTH.json"),
      JSON.stringify(makeSampleTruth("idea_only"), null, 2),
      "utf-8"
    );
    await saveTeardownBundle(tempDir, {
      runId: "rem_20261203_xyz",
      tool: { name: "crbn-rem", version: "1.0.0" },
      target: { input: "acme.io", kind: "website", url: "https://acme.io", domain: "acme.io", brand: "Acme" },
      generatedAt: "2026-12-03T00:00:00.000Z",
      brand: "Acme",
      discovered: { socials: {}, people: [], appStoreIds: [], playIds: [], logos: [], founderHints: [] },
      scorecard: [],
      engines: [],
      evidence: [
        { id: "E1", source: "website", kind: "observation", title: "Home", observedAt: "", data: {} },
        { id: "E2", source: "meta_ads", kind: "observation", title: "Ads", observedAt: "", data: {} },
      ],
      unknowns: [],
      sources: [],
      credits: { scrapecreators: 0, keySource: "none" },
      content: [],
      identity: { logos: [], founders: [] },
    });

    // 1. Linked markdown file on disk with dangling [E88] citation is caught by CompanyDomainToolDispatcher
    const reportPath = path.join(tempDir, "company", "artifacts", "growth", "acme-brief.md");
    await fs.writeFile(reportPath, "Acme wins via 90-day Meta ads [E88].", "utf-8");

    let upstreamCalls = 0;
    const mockBbServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        upstreamCalls++;
        return Response.json({ ok: true, id: "art_1" }, { status: 201 });
      },
    });

    try {
      const dispatcher = new CompanyDomainToolDispatcher({
        rootAbs: tempDir,
        projectName: "chairpulse",
        actorAgentId: "growth",
        backendBaseUrl: `http://127.0.0.1:${mockBbServer.port}`,
        checkWriteFileAllowed: async (p) => ({ allowed: true, absPath: path.resolve(tempDir, p) }),
      });

      const rejectedArt = await dispatcher.dispatch("blackboard", {
        action: "artifact_create",
        type: "research",
        title: "Acme Brief",
        data: {
          runId: "rem_20261203_xyz",
          markdown_path: "company/artifacts/growth/acme-brief.md",
        },
      });
      expect(rejectedArt.isError).toBe(true);
      expect(rejectedArt.content[0]?.text).toContain("[E88]");
      expect(upstreamCalls).toBe(0);

      // Self-correction in the same turn: fix [E88] -> [E2] and retry -> passes!
      await fs.writeFile(reportPath, "Acme wins via 90-day Meta ads [E2].", "utf-8");
      const acceptedArt = await dispatcher.dispatch("blackboard", {
        action: "artifact_create",
        type: "research",
        title: "Acme Brief",
        data: {
          runId: "rem_20261203_xyz",
          markdown_path: "company/artifacts/growth/acme-brief.md",
        },
      });
      expect(acceptedArt.isError).toBeUndefined();
      expect(upstreamCalls).toBe(1);
    } finally {
      await mockBbServer.stop(true);
    }

    // 2. proxyBlackboardRequest returns HTTP 422 on slop / idea_only launch claim in POST /approvals
    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify({
        projectName: "chairpulse",
        name: "ChairPulse",
        agentaProjectId: registerSyntheticTestId(crypto.randomUUID()),
        agents: [],
      }),
      "utf-8"
    );

    const origFetchAgents = agentaProvisioner.fetchLiveProjectAgents.bind(agentaProvisioner);
    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    let bbProxyHits = 0;
    (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
      async () => [];
    (agentaProvisioner as unknown as { callBlackboardApi: typeof origCallBb }).callBlackboardApi =
      async () => {
        bbProxyHits++;
        return { status: 201, data: { approval: { id: "app_1" } } };
      };

    try {
      const blockedApproval = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "publish_post",
          payload: {
            channel: "twitter",
            body: "ChairPulse is now live — unlock seamless clinic scheduling today!",
          },
        }
      );
      expect(blockedApproval.status).toBe(422);
      expect((blockedApproval.data as { error: string }).error).toBe("deliverable_validation_failed");
      expect(bbProxyHits).toBe(0);

      // Waitlist framing on idea_only passes cleanly
      const cleanApproval = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "publish_post",
          payload: {
            channel: "twitter",
            body: "Building ChairPulse to automate 2-way SMS dental confirmations. Reply if your front desk spends hours chasing no-shows.",
          },
        }
      );
      expect(cleanApproval.status).toBe(201);
      expect(bbProxyHits).toBe(1);
    } finally {
      (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
        origFetchAgents;
      (agentaProvisioner as unknown as { callBlackboardApi: typeof origCallBb }).callBlackboardApi =
        origCallBb;
    }
  });
});
