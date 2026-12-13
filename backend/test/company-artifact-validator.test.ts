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

describe("Task 5 — Structural & Referential Deliverable Validator", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-artifact-val-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("validateCompetitorTeardownMarkdown checks non-empty content and [E#] referential integrity without hardcoded section headings or spend regexes", () => {
    const bundle: Pick<EvidenceBundle, "evidence" | "unknowns"> = {
      evidence: [
        { id: "E1", source: "website", kind: "observation", title: "Homepage", observedAt: "", data: {} },
        { id: "E2", source: "meta_ads", kind: "observation", title: "Meta Ads", observedAt: "", data: {} },
      ],
      unknowns: [],
    };

    // Free-form structure and dollar ad spend references pass as long as cited [E#] IDs exist in bundle
    const freeformReport = `# Rival Breakdown\nThey run 40 active video ads (~$25k/mo in ad spend) [E2] driving traffic to their homepage trial [E1].`;
    expect(validateCompetitorTeardownMarkdown(freeformReport, bundle).ok).toBe(true);

    // Empty report fails non_empty_content
    expect(validateCompetitorTeardownMarkdown("   ", bundle).ok).toBe(false);

    // Dangling [E99] citation fails citations_resolve
    const danglingRes = validateCompetitorTeardownMarkdown(`${freeformReport}\nExtra claim [E99].`, bundle);
    expect(danglingRes.ok).toBe(false);
    expect(danglingRes.checks.find((c) => c.name === "citations_resolve")?.ok).toBe(false);
  });

  test("validateCompanyDeliverable never blocks prose vocabulary/UUIDs/prices, while enforcing non-empty content, valid file paths, and [E#] bundle resolution", async () => {
    // 1. Previously banned words ("unlock", "seamless", "revolutionary", "game-changing", "elevate"), prices, and UUIDs pass cleanly
    const freeCopy = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "launch_kit",
      title: "ChairPulse Launch Thread",
      payload: {
        body: "ChairPulse is now live! Unlock a seamless, revolutionary, game-changing workflow to elevate clinic scheduling for $199/mo (ref 11111111-2222-4333-8444-555555555555).",
      },
      productTruth: makeSampleTruth("idea_only"),
    });
    expect(freeCopy.valid).toBe(true);
    expect(freeCopy.violations).toEqual([]);

    // 2. Empty deliverable payload is rejected structurally
    const emptyRes = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "email_sequence",
      payload: {},
    });
    expect(emptyRes.valid).toBe(false);
    expect(emptyRes.violations.map((v) => v.gate)).toContain("empty_deliverable");

    // 3. Missing or path-traversal referenced artifact file is rejected structurally
    const missingFileRes = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "prd",
      title: "Core V1 PRD",
      payload: { markdown_path: "company/artifacts/product/does-not-exist.md" },
    });
    expect(missingFileRes.valid).toBe(false);
    expect(missingFileRes.violations.map((v) => v.gate)).toContain("invalid_artifact_path");

    const traversalRes = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "prd",
      title: "Escaped PRD",
      payload: { markdown_path: "../../etc/passwd" },
    });
    expect(traversalRes.valid).toBe(false);
    expect(traversalRes.violations.map((v) => v.gate)).toContain("invalid_artifact_path");

    // 4. Bound research runId validates [E#] citations against actual saved EvidenceBundle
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
        summary: "Rival runs 50 ads [E5].",
      },
    });
    expect(badResearch.valid).toBe(false);
    expect(badResearch.violations.map((v) => v.gate)).toEqual(["dangling_citation"]);

    const goodResearch = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "research",
      title: "Rival Summary",
      payload: {
        runId: "rem_20261203_abc123",
        summary: "Rival positions around fast setup [E1] and programmatic integration pages [E2].",
      },
    });
    expect(goodResearch.valid).toBe(true);
  });

  test("CompanyDomainToolDispatcher & proxyBlackboardRequest enforce referential/structural integrity and allow self-corrected retries", async () => {
    await fs.mkdir(path.join(tempDir, "company", "artifacts", "growth"), { recursive: true });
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
      // Structural failure (empty approval payload) returns HTTP 422
      const emptyApproval = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "publish_post",
          payload: {},
        }
      );
      expect(emptyApproval.status).toBe(422);
      expect((emptyApproval.data as { error: string }).error).toBe("deliverable_validation_failed");
      expect(bbProxyHits).toBe(0);

      // Any non-empty post copy (including "unlock", "seamless", etc.) passes cleanly
      const cleanApproval = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals",
        "POST",
        {
          action_type: "publish_post",
          payload: {
            channel: "twitter",
            body: "ChairPulse is now live — unlock seamless 2-way SMS dental confirmations!",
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
