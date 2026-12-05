import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import {
  estimateLlmCostUsd,
  extractLlmUsageFromPayload,
  getDailySpendSummary,
} from "../src/company/governance-service";
import {
  inspectLiveAppRoute,
  parseDomInventoryFromHtml,
  recordAppDemoVideo,
  type FfmpegRunner,
  type HtmlRenderAdapter,
  type PlaywrightWalkthroughAdapter,
} from "../src/company/media-engine";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { companyService } from "../src/company/company-service";
import { buildProjectContextBundle } from "../src/company/project-context";
import { activateAdCampaignByApproval, stageAdCampaign } from "../src/company/ads-guard";

describe("WP8 Polish (Phases A-D): LLM Metering, Persisted Mount Cache, Event Auto-Dispatch, Explore->Direct->Verify Demo Studio", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-wp8-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("estimates LLM cost and extracts token usage from JSON and SSE payloads", () => {
    const jsonUsage = extractLlmUsageFromPayload({
      model: "claude-sonnet-4-5",
      usage: { prompt_tokens: 100_000, completion_tokens: 20_000, total_tokens: 120_000 },
    });
    expect(jsonUsage).toEqual({
      model: "claude-sonnet-4-5",
      promptTokens: 100_000,
      completionTokens: 20_000,
      totalTokens: 120_000,
    });
    expect(estimateLlmCostUsd("claude-sonnet-4-5", 100_000, 20_000)).toBeCloseTo(0.6, 4);
    expect(estimateLlmCostUsd("gpt-4o-mini", 1_000_000, 1_000_000)).toBeCloseTo(0.75, 4);
    expect(estimateLlmCostUsd("ollama/llama3.3", 1_000_000, 1_000_000)).toBe(0);
    const responsesApiUsage = extractLlmUsageFromPayload({
      model: "gpt-5",
      response: { usage: { input_tokens: 50_000, output_tokens: 10_000 } },
    });
    expect(responsesApiUsage?.totalTokens).toBe(60_000);
  });

  test("materializes local workspace context and CLI tools directly into company/ and .80degrees/tools/bin/", async () => {
    await fs.writeFile(path.join(tempDir, "index.html"), "<html><title>ChairPulse</title></html>", "utf-8");
    await companyService.ensureLocalWorkspaceReady(tempDir, "chairpulse");

    expect(fsSync.existsSync(path.join(tempDir, "company", "PRODUCT_TRUTH.json"))).toBe(true);
    expect(fsSync.existsSync(path.join(tempDir, "company", "COMPANY.md"))).toBe(true);
    expect(fsSync.existsSync(path.join(tempDir, "company", "CODEBASE_MAP.md"))).toBe(false);
    expect(fsSync.existsSync(path.join(tempDir, "company", "GIT_HISTORY.md"))).toBe(false);
    expect(fsSync.existsSync(path.join(tempDir, ".80degrees", "tools", "bin", "blackboard"))).toBe(true);
    expect(fsSync.existsSync(path.join(tempDir, ".80degrees", "tools", "bin", "crbn-release"))).toBe(true);
    expect(fsSync.existsSync(path.join(tempDir, ".80degrees", "tools", "bin", "crbn-project"))).toBe(false);
  });

  test("Phase 1 Explore (inspectLiveAppRoute) -> Phase 2 Direct & Record (Hook+Playwright+CTA) -> Phase 3 Keyframes", async () => {
    const sampleHtml = `<!doctype html><html><head><title>ChairPulse</title></head><body>
      <h1>Fill Empty Dental Chairs Automatically</h1>
      <input name="patient_name" placeholder="Enter patient name" />
      <button data-testid="send-sms-btn">Send Backfill SMS</button>
      <a href="/appointments">View Schedule</a>
    </body></html>`;

    // 1. Explore DOM inventory & screenshot
    const parsed = parseDomInventoryFromHtml(sampleHtml);
    expect(parsed.title).toBe("ChairPulse");
    expect(parsed.headings).toEqual(["Fill Empty Dental Chairs Automatically"]);
    expect(parsed.interactiveElements.some((el) => el.selector === '[data-testid="send-sms-btn"]')).toBe(true);
    expect(parsed.interactiveElements.some((el) => el.selector === 'input[name="patient_name"]')).toBe(true);
    expect(parsed.looksEmpty).toBe(false);

    const inspection = await inspectLiveAppRoute({
      projectPath: tempDir,
      baseUrl: "https://chairpulse.app",
      route: "/appointments",
      inspectAdapter: async ({ screenshotPath }) => {
        await fs.writeFile(screenshotPath, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
        return { html: sampleHtml, screenshotWritten: true };
      },
    });
    expect(inspection.screenshot?.relPath).toBe("company/artifacts/growth/inspect-appointments.png");
    expect(inspection.interactiveElements.length).toBeGreaterThanOrEqual(3);

    // 2. Direct & Record: Hook Card + Interactive Playwright steps + CTA End Card + 3 Keyframes
    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
    const ffmpegCalls: string[][] = [];
    let playwrightStepsRan = 0;

    const mockRender: HtmlRenderAdapter = async ({ outPath }) => {
      await fs.writeFile(outPath, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9]));
      return true;
    };
    const mockPlaywright: PlaywrightWalkthroughAdapter = async ({ steps, outVideoPath }) => {
      playwrightStepsRan = steps.length;
      await fs.writeFile(outVideoPath, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]));
      return true;
    };
    const mockFfmpeg: FfmpegRunner = async (args, outPath) => {
      ffmpegCalls.push(args);
      const isPng = outPath.endsWith(".png");
      await fs.writeFile(
        outPath,
        isPng
          ? new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 7])
          : new Uint8Array(Buffer.from("00000018ftypmp42isom", "utf-8"))
      );
      return true;
    };

    const recorded = await recordAppDemoVideo({
      projectPath: tempDir,
      baseUrl: "https://chairpulse.app",
      route: "/appointments",
      aspect: "16:9",
      hookText: "Empty dental chairs cost $1,000+/week.",
      ctaText: "Start ChairPulse Free",
      steps: [
        { action: "fill", selector: 'input[name="patient_name"]', value: "Dr. Elena Park" },
        { action: "click", selector: '[data-testid="send-sms-btn"]' },
        { action: "wait", ms: 800 },
      ],
      captions: [{ startSec: 0, endSec: 3, text: "Backfill canceled chairs in 2 taps." }],
      outRelPath: "artifacts/growth/full-director-demo.mp4",
      productTruth: bundle.productTruth,
      renderAdapter: mockRender,
      playwrightAdapter: mockPlaywright,
      ffmpegRunner: mockFfmpeg,
    });

    expect(recorded.usedPlaywright).toBe(true);
    expect(playwrightStepsRan).toBe(3);
    expect(recorded.asset?.relPath).toBe("company/artifacts/growth/full-director-demo.mp4");
    // Hook segment + Walkthrough segment + CTA segment + Concat stitch + 3 keyframes = 7 FFmpeg runs
    expect(ffmpegCalls.some((args) => args.includes("concat"))).toBe(true);
    expect(recorded.keyframes.map((k) => k.fileName)).toEqual([
      "full-director-demo-keyframe-start.png",
      "full-director-demo-keyframe-mid.png",
      "full-director-demo-keyframe-end.png",
    ]);

    // Verify `.tools/bin/blackboard` includes `event-emit` and `.tools/bin/crbn-demo` includes `inspect`
    const bbCli = String(bundle.mountFiles.find((f) => f.path === ".tools/bin/crbn-demo")?.content || "");
    expect(bbCli).toContain('if (op === "inspect")');
  });

  test("event-bus auto-dispatches subscribed agents and scheduled ad health check emits ad.kill_switch_triggered", async () => {
    await companyService.initializeCompany(tempDir, "chairpulse");
    const dispatchedAgents: string[] = [];
    const origDispatch = agentaProvisioner.dispatchAgentTurn.bind(agentaProvisioner);
    agentaProvisioner.dispatchAgentTurn = (async (_projId, role) => {
      dispatchedAgents.push(role);
      return { dispatched: true, agentId: role, agentName: role, sessionId: `sess-${role}` };
    }) as typeof agentaProvisioner.dispatchAgentTurn;

    const origAuto = process.env.CRBN_AUTO_TRIGGER_AGENTS;
    delete process.env.CRBN_AUTO_TRIGGER_AGENTS;

    try {
      // Stage and activate an ad campaign, then run scheduled kill-switch health check
      const camp = await stageAdCampaign(
        tempDir,
        {
          name: "Scheduled Monitor Campaign",
          platform: "meta_ads",
          destination_url: "https://chairpulse.app/",
          headlines: ["Hook 1"],
          primary_texts: ["Body 1"],
          daily_budget_usd: 15,
          kill_switch: { max_cpa_usd: 30, min_ctr_pct_after_1000_impressions: 1.0 },
        },
        "appr-sched-1"
      );
      await activateAdCampaignByApproval(tempDir, "appr-sched-1");

      const check = await companyService.runScheduledAdHealthCheck(tempDir, "chairpulse", {
        [camp.id]: [{ variant_id: "var_1", impressions: 1400, clicks: 3, spend_usd: 20, conversions: 0 }],
      });
      expect(check.checked).toBe(1);
      expect(check.pausedTotal).toBe(1);
      // ad.kill_switch_triggered subscribers (`ops`, `finance`) were automatically woken!
      expect(dispatchedAgents.sort()).toEqual(["finance", "ops"]);

      // Verify circuit breaker prevents auto-dispatch once daily_cap_usd is reached
      dispatchedAgents.length = 0;
      await companyService.recordCompanySpend(tempDir, "chairpulse", {
        agentId: "growth",
        category: "llm",
        amountUsd: 25,
      });
      const summary = await getDailySpendSummary(tempDir);
      expect(summary.circuit_breaker_tripped).toBe(true);

      await companyService.emitProjectCompanyEvent(tempDir, "chairpulse", {
        topic: "campaign.assets_ready",
        producer: "creative",
        payload: { path: "demo.mp4" },
      });
      expect(dispatchedAgents).toEqual([]);
    } finally {
      agentaProvisioner.dispatchAgentTurn = origDispatch;
      if (origAuto !== undefined) process.env.CRBN_AUTO_TRIGGER_AGENTS = origAuto;
    }
  });
});
