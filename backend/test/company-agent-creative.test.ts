import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { agentaProvisioner, buildSubagentReferenceTools } from "../src/company/agenta-provisioner";
import { listCompanyEvents } from "../src/company/company-events";
import { companyService } from "../src/company/company-service";
import {
  evaluatePolicyGate,
  loadProjectPolicyConfig,
} from "../src/company/governance-service";
import { LocalWorkspaceExecutor } from "../src/company/local-workspace-executor";
import {
  buildBrandedCardHtml,
  buildVideoBumperHtml,
  handleMediaProxyRequest,
  recordAppDemoVideo,
  type FfmpegRunner,
  type HtmlRenderAdapter,
  type PlaywrightWalkthroughAdapter,
} from "../src/company/media-engine";
import type { PreviewCaptureAdapter } from "../src/company/preview-capture";
import {
  buildBlackboardCliScript,
  buildProjectContextBundle,
  filterMountFilesForAgentRole,
  isCliToolAllowedForRole,
  mergeCompanyContextIntoAgentsMd,
} from "../src/company/project-context";
import { computeCompanyReadiness } from "../src/company/readiness-service";
import { BASELINE_COMPANY_AGENTS } from "../src/company/templates";

async function runGit(cwd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Founder",
      GIT_AUTHOR_EMAIL: "founder@example.com",
      GIT_COMMITTER_NAME: "Founder",
      GIT_COMMITTER_EMAIL: "founder@example.com",
    },
  });
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${code}): ${err}`);
  }
  return out.trim();
}

describe("Agent 2 — creative (Demo Video & Ad Creative Producer) Studio & Handoff Pipeline", () => {
  let tempDir: string;
  const WF_CREATIVE = "11111111-2222-4333-8444-555555555508";
  const WF_GROWTH = "11111111-2222-4333-8444-555555555506";

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-creative-agent-"));
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "public"), { recursive: true });
    await runGit(tempDir, ["init"]);

    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify(
        { name: "chairpulse", version: "0.2.0", dependencies: { react: "^19.0.0" } },
        null,
        2
      ),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "index.html"),
      `<!doctype html><html><head><title>ChairPulse</title><link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@700&display=swap" rel="stylesheet"/></head><body><div id="root"></div></body></html>`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "theme.css"),
      `:root { --primary: #0F766E; --background: #0B1120; --accent: #14B8A6; }\n`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "public", "logo.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#0F766E"/></svg>`,
      "utf-8"
    );
    await runGit(tempDir, ["add", "."]);
    await runGit(tempDir, ["commit", "-m", "Initial project state"]);

    await fs.writeFile(
      path.join(tempDir, "src", "App.tsx"),
      `export function App() { return <main><h1>Fill Empty Dental Chairs Automatically</h1><button data-testid="backfill-btn">Send Backfill SMS</button></main>; }\n`,
      "utf-8"
    );
    await runGit(tempDir, ["add", "."]);
    await runGit(tempDir, ["commit", "-m", "feat(sms): add 2-tap chair backfill view"]);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("delivers deduplicated, role-scoped AGENTS.md, least-privilege CLI mounts, and READY zero-account studio state", async () => {
    await fs.writeFile(
      path.join(tempDir, ".80degrees_meta.json"),
      JSON.stringify({
        name: "chairpulse",
        initial_prompt: "Build an automated dental clinic SMS recall and chair backfill SaaS.",
      }),
      "utf-8"
    );

    const bundle = await buildProjectContextBundle(tempDir, "chairpulse");
    const creativeTpl = BASELINE_COMPANY_AGENTS.find((a) => a.id === "creative")!;
    expect(creativeTpl).toBeDefined();
    expect(creativeTpl.parentId).toBe("growth");
    expect(creativeTpl.department).toBe("growth");
    expect(creativeTpl.subagentIds).toBeUndefined();
    expect(creativeTpl.connections.map((c) => c.key)).toEqual([
      "live-app-media-studio",
      "voiceover-and-background-media",
    ]);

    const md = mergeCompanyContextIntoAgentsMd(
      { id: "creative", workflowId: WF_CREATIVE, name: creativeTpl.name },
      bundle
    );

    expect(md).toContain("# Demo Video & Ad Creative Producer — Chairpulse");
    expect(md).toContain("Tier-2 Creative Producer in Growth (`@Growth`)");
    expect(md).toContain(".tools/bin/crbn-demo inspect");
    expect(md).toContain(".tools/bin/crbn-demo record");
    expect(md).toContain(".tools/bin/crbn-demo screenshot");
    expect(md).toContain(".tools/bin/crbn-media carousel");
    expect(md).toContain(".tools/bin/crbn-media card");

    // Zero legacy paths, zero misleading dashboard-owner instructions, zero out-of-scope tools/approvals
    expect(md).not.toContain("agent-files/");
    expect(md).not.toContain("GIT_HISTORY.md");
    expect(md).not.toContain("CODEBASE_MAP.md");
    expect(md).not.toContain("crbn-project");
    expect(md).not.toContain("Live Department Dashboard");
    expect(md).not.toContain("Native Read-Only Git");
    expect(md).not.toContain("Keep `company/dashboards/growth.json`");
    expect(md).not.toContain(".tools/bin/crbn-research");
    expect(md).not.toContain(".tools/bin/crbn-leads");
    expect(md).not.toContain(".tools/bin/crbn-release");
    expect(md).not.toContain(".tools/bin/crbn-engineering");
    expect(md).not.toContain("blackboard briefing");
    expect(md).not.toContain("deploy_prod");
    expect(md).not.toContain("publish_release");
    expect(md).not.toContain("send_campaign");
    expect(md).not.toContain("refund");

    // Founder initial prompt appears ONCE (no 2x duplication between header and Project Context)
    const promptOccurrences = md.split("dental clinic SMS recall").length - 1;
    expect(promptOccurrences).toBe(1);
    expect(md.length).toBeLessThan(3400);

    // Least-privilege `.tools/bin/*` mount filter
    const bbScript = buildBlackboardCliScript(
      "chairpulse",
      8000,
      "00000000-0000-0000-0000-000000000001",
      "ApiKey test"
    );
    const mountedBins = filterMountFilesForAgentRole([...bundle.mountFiles, bbScript], "creative")
      .filter((f) => f.path.startsWith(".tools/bin/"))
      .map((f) => f.path)
      .sort();
    expect(mountedBins).toEqual([
      ".tools/bin/blackboard",
      ".tools/bin/crbn-demo",
      ".tools/bin/crbn-media",
    ]);
    expect(isCliToolAllowedForRole("crbn-demo", "creative")).toBe(true);
    expect(isCliToolAllowedForRole("crbn-media", "creative")).toBe(true);
    expect(isCliToolAllowedForRole("crbn-research", "creative")).toBe(false);
    expect(isCliToolAllowedForRole("crbn-leads", "creative")).toBe(false);
    expect(isCliToolAllowedForRole("crbn-release", "creative")).toBe(false);
    expect(isCliToolAllowedForRole("crbn-engineering", "creative")).toBe(false);

    // Day-1 Zero-Account readiness is READY via local Chromium + FFmpeg studio
    const readiness = computeCompanyReadiness({
      connectedIntegrations: [],
      productTruth: bundle.productTruth,
    });
    expect(readiness.agentReadiness.creative).toBe("READY");
  });

  test("enforces workspace write ACLs, executes crbn-demo screenshot/record + crbn-media binary TTS/bg-image, and writes keyframes directly to company/artifacts/growth/", async () => {
    const capturedDemoPayloads: Array<Record<string, unknown>> = [];
    const capturedMediaProxyPayloads: Array<{
      projectHeader: string | null;
      body: Record<string, unknown>;
    }> = [];
    const fakePngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const fakeMp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 7, 8, 9]);

    const mockServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.endsWith("/company/media/demo") && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>;
          capturedDemoPayloads.push(body);
          if (body.op === "screenshot") {
            const rel = String(body.outRelPath || "company/artifacts/growth/shot.png");
            const abs = path.join(tempDir, rel);
            await fs.mkdir(path.dirname(abs), { recursive: true });
            await fs.writeFile(abs, fakePngBytes);
            return Response.json({
              success: true,
              mode: "screenshot",
              path: rel,
              mimeType: "image/png",
              size: fakePngBytes.byteLength,
              uploaded: true,
              targetUrl: "https://chairpulse.app/",
            });
          }
          return Response.json({
            success: true,
            path: String(body.outRelPath || "company/artifacts/growth/demo-16x9.mp4"),
            keyframes: ["company/artifacts/growth/demo-16x9-keyframe-start.png"],
            usedPlaywright: true,
            mimeType: "video/mp4",
            size: 128,
            uploaded: true,
            targetUrl: "https://chairpulse.app/",
          });
        }
        if (u.pathname === "/api/media-proxy" && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>;
          capturedMediaProxyPayloads.push({
            projectHeader: req.headers.get("x-crbn-project"),
            body,
          });
          if (body.action === "tts") {
            return new Response(fakeMp3Bytes, {
              status: 200,
              headers: { "Content-Type": "audio/mpeg" },
            });
          }
          if (body.action === "bg-image" && String(body.prompt || "").includes("UI mockup")) {
            return Response.json(
              { error: "zero_slop_policy_violation", detail: "Diffusion UI mockups are banned." },
              { status: 400 }
            );
          }
          return new Response(fakePngBytes, {
            status: 200,
            headers: { "Content-Type": "image/png" },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    });

    const prevPort = process.env.BACKEND_PORT;
    process.env.BACKEND_PORT = String(mockServer.port);

    try {
      await fs.writeFile(
        path.join(tempDir, ".80degrees_company.json"),
        JSON.stringify(
          {
            id: "comp_chairpulse",
            projectName: "chairpulse",
            agentaProjectId: "01a212ec-52ca-7bf1-b592-3015586a957c",
            agentaApiKey: "test_key_123",
            agents: [
              {
                id: "creative",
                name: "Demo Video & Ad Creative Producer",
                role: "Live-App Demo Video, Motion & Visual Asset Producer",
                initials: "CR",
                workflowId: WF_CREATIVE,
                slug: "creative-abc123",
              },
            ],
          },
          null,
          2
        ),
        "utf-8"
      );

      const executor = new LocalWorkspaceExecutor({
        projectPath: tempDir,
        projectName: "chairpulse",
      });

      // 1. Creative cannot overwrite source files, department dashboards, or founder-locked vault policies/pricing
      for (const deniedTarget of [
        "src/App.tsx",
        "company/dashboards/growth.json",
        "01-product/PRICING.md",
        "00-charter/POLICIES.md",
      ]) {
        const res = await executor.execute({
          tool: "write",
          input: { path: deniedTarget, content: "rogue" },
          actorAgentId: "creative",
        });
        expect(res.ok).toBe(false);
      }

      // 2. Creative cannot run out-of-scope CLIs or mutating git commands
      for (const blockedCmd of [
        '.tools/bin/crbn-research reddit "dental"',
        ".tools/bin/crbn-leads list",
        ".tools/bin/crbn-release context",
        '.tools/bin/crbn-engineering "edit app"',
        "git commit --allow-empty -m 'rogue'",
        "git reset --hard HEAD~1",
      ]) {
        const res = await executor.execute({
          tool: "bash",
          input: { command: blockedCmd },
          actorAgentId: "creative",
        });
        expect(res.ok).toBe(false);
      }

      // 3. `crbn-media tts` sends projectName + agentId="creative" and writes real binary MP3 bytes to disk
      const ttsRes = await executor.execute({
        tool: "bash",
        input: {
          command: `.tools/bin/crbn-media tts --spec '{"text":"Backfill canceled dental chairs in 2 taps.","voice":"alloy"}' --out company/artifacts/growth/vo-intro.mp3`,
        },
        actorAgentId: "creative",
      });
      expect(ttsRes.ok).toBe(true);
      expect(capturedMediaProxyPayloads[0]?.projectHeader).toBe("chairpulse");
      expect(capturedMediaProxyPayloads[0]?.body.projectName).toBe("chairpulse");
      expect(capturedMediaProxyPayloads[0]?.body.agentId).toBe("creative");
      const savedMp3 = new Uint8Array(
        await fs.readFile(path.join(tempDir, "company", "artifacts", "growth", "vo-intro.mp3"))
      );
      expect(Array.from(savedMp3)).toEqual(Array.from(fakeMp3Bytes));

      // 4. `crbn-media bg-image` surfaces HTTP 400 Zero-Slop violations cleanly with non-zero exit
      const badBg = await executor.execute({
        tool: "bash",
        input: {
          command: `.tools/bin/crbn-media bg-image --spec '{"prompt":"SaaS dashboard UI mockup"}' --out company/artifacts/growth/bad.png`,
        },
        actorAgentId: "creative",
      });
      expect(badBg.ok).toBe(false);
      const badBgText = badBg.content[0]?.type === "text" ? badBg.content[0].text : "";
      expect(badBgText).toContain("zero_slop_policy_violation");

      // 5. `crbn-demo screenshot` sends op="screenshot" and writes PNG; `crbn-demo record` forwards --voiceover
      const shotCmd = await executor.execute({
        tool: "bash",
        input: {
          command: `.tools/bin/crbn-demo screenshot --route / --aspect 16:9 --out company/artifacts/growth/home-shot.png`,
        },
        actorAgentId: "creative",
      });
      expect(shotCmd.ok).toBe(true);
      expect(capturedDemoPayloads[0]?.op).toBe("screenshot");

      const recCmd = await executor.execute({
        tool: "bash",
        input: {
          command: `.tools/bin/crbn-demo record --route / --aspect 9:16 --hook "Stop losing $1k/wk" --cta "Try ChairPulse" --voiceover company/artifacts/growth/vo-intro.mp3 --out company/artifacts/growth/reel.mp4`,
        },
        actorAgentId: "creative",
      });
      expect(recCmd.ok).toBe(true);
      expect(capturedDemoPayloads[1]?.op).toBe("record");
      expect(capturedDemoPayloads[1]?.voiceoverRelPath).toBe(
        "company/artifacts/growth/vo-intro.mp3"
      );

      // 6. `recordAppDemoVideo` writes keyframes directly under `company/artifacts/growth/` so `read()` vision succeeds immediately
      const mockRender: HtmlRenderAdapter = async ({ outPath }) => {
        await fs.writeFile(outPath, fakePngBytes);
        return true;
      };
      const mockPw: PlaywrightWalkthroughAdapter = async ({ outVideoPath }) => {
        await fs.writeFile(outVideoPath, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]));
        return true;
      };
      const mockFf: FfmpegRunner = async (_args, outPath) => {
        await fs.writeFile(
          outPath,
          outPath.endsWith(".png")
            ? fakePngBytes
            : new Uint8Array(Buffer.from("00000018ftypmp42isom", "utf-8"))
        );
        return true;
      };
      const recorded = await recordAppDemoVideo({
        projectPath: tempDir,
        baseUrl: "https://chairpulse.app",
        route: "/",
        aspect: "16:9",
        steps: [{ action: "click", selector: '[data-testid="backfill-btn"]' }],
        outRelPath: "company/artifacts/growth/walkthrough.mp4",
        renderAdapter: mockRender,
        playwrightAdapter: mockPw,
        ffmpegRunner: mockFf,
      });
      expect(recorded.keyframes.length).toBe(3);
      expect(recorded.keyframes[0]?.relPath).toBe(
        "company/artifacts/growth/walkthrough-keyframe-start.png"
      );
      expect(
        fsSync.existsSync(
          path.join(tempDir, ".80degrees", "company", "artifacts", "growth", "walkthrough-keyframe-start.png")
        )
      ).toBe(false);

      const visionRead = await executor.execute({
        tool: "read",
        input: { path: recorded.keyframes[0]!.relPath },
        actorAgentId: "creative",
      });
      expect(visionRead.ok).toBe(true);
      expect(visionRead.content.some((b) => b.type === "image")).toBe(true);
      expect(recorded.ffmpegArgs).toContain("-crf");
      expect(recorded.ffmpegArgs).toContain("18");

      // Hook/CTA video bumpers avoid empty placeholder browser frames and deduplicate repeated titles
      const bumperHtml = buildVideoBumperHtml({
        variant: "cta",
        eyebrow: "Ready to Launch",
        headline: "ChairPulse",
        subheadline: "ChairPulse — Dental SMS Recall",
        ctaText: "Start ChairPulse Free",
        width: 1920,
        height: 1080,
      });
      expect(bumperHtml).not.toContain("device-frame--placeholder");
      expect(bumperHtml).toContain("Dental SMS Recall");
      expect(bumperHtml).toContain("Start ChairPulse Free →");

      // Branded cards use `object-fit: contain` so desktop UI text is never sliced horizontally
      const cardHtml = buildBrandedCardHtml({
        spec: { template: "ui_callout", headline: "No-Show Recovery" },
        screenshotDataUri: "data:image/png;base64,iVBORw0KGgo=",
        width: 1080,
        height: 1350,
      });
      expect(cardHtml).toContain("object-fit: contain");

      // 7. `produceRouteScreenshotAsset` captures 2x route PNG into `company/artifacts/growth/`
      const mockShotCapture: PreviewCaptureAdapter = async ({ outPath }) => {
        await fs.writeFile(outPath, fakePngBytes);
        return true;
      };
      const routeShot = await companyService.produceRouteScreenshotAsset(tempDir, "chairpulse", {
        route: "/",
        aspect: "9:16",
        baseUrl: "https://chairpulse.app",
        outRelPath: "company/artifacts/growth/mobile-route.png",
        captureAdapter: mockShotCapture,
      });
      expect(routeShot.uploaded).toBe(true);
      expect(routeShot.asset?.relPath).toBe("company/artifacts/growth/mobile-route.png");

      // 8. ElevenLabs TTS fallback works in `/api/media-proxy` when OPENAI_API_KEY is absent
      const prevOpenAi = process.env.OPENAI_API_KEY;
      const prevEleven = process.env.ELEVENLABS_API_KEY;
      delete process.env.OPENAI_API_KEY;
      process.env.ELEVENLABS_API_KEY = "el_test_key";
      try {
        const elTts = await handleMediaProxyRequest({
          action: "tts",
          text: "ChairPulse fills empty chairs.",
          fetchImpl: (async () =>
            new Response(fakeMp3Bytes, {
              status: 200,
              headers: { "Content-Type": "audio/mpeg" },
            })) as unknown as typeof fetch,
        });
        expect(elTts.status).toBe(200);
        expect(elTts.contentType).toBe("audio/mpeg");
      } finally {
        if (prevOpenAi !== undefined) process.env.OPENAI_API_KEY = prevOpenAi;
        if (prevEleven === undefined) delete process.env.ELEVENLABS_API_KEY;
        else process.env.ELEVENLABS_API_KEY = prevEleven;
      }
    } finally {
      if (prevPort === undefined) delete process.env.BACKEND_PORT;
      else process.env.BACKEND_PORT = prevPort;
      mockServer.stop(true);
    }
  });

  test("publishing creative Blackboard artifacts updates @Growth dashboard, normalizes media_files, and emits campaign.assets_ready to Copywriter & Growth", async () => {
    const policy = await loadProjectPolicyConfig(tempDir);
    expect(evaluatePolicyGate({ action: "media_proxy", policy, estimatedCostUsd: 0.08 }).tier).toBe(
      "yellow"
    );

    await companyService.initializeCompany(tempDir, "chairpulse", { name: "ChairPulse" });

    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    agentaProvisioner.callBlackboardApi = async (_projId, subPath, method, body) => {
      if (method === "POST" && subPath === "/artifacts") {
        const b = body as Record<string, unknown>;
        return {
          status: 201,
          data: {
            artifact: {
              id: "44444444-5555-4666-8777-888888888888",
              type: b.type,
              title: b.title,
              data: b.data,
              agent_id: WF_CREATIVE,
              created_at: new Date().toISOString(),
            },
          },
        };
      }
      return { status: 200, data: {} };
    };

    try {
      const demoFile = path.join(tempDir, "company", "artifacts", "growth", "chairpulse-demo-16x9.mp4");
      await fs.mkdir(path.dirname(demoFile), { recursive: true });
      await fs.writeFile(demoFile, new Uint8Array(Buffer.from("00000018ftypmp42isom", "utf-8")));

      const artRes = await companyService.proxyBlackboardRequest(tempDir, "/artifacts", "POST", {
        type: "generic",
        title: "ChairPulse 2-Tap Backfill Demo",
        data: {
          artifact_kind: "demo_video",
          agent_role: "creative",
          summary: "Live 16:9 walkthrough of 2-tap SMS waitlist backfill",
          route: "/",
          aspect_ratios: ["16:9"],
          media_files: ["agent-files/company/artifacts/growth/chairpulse-demo-16x9.mp4"],
        },
      });
      expect(artRes.status).toBe(201);

      const resPayload = artRes.data as {
        artifact: { data: { media_files: string[] } };
        creative_handoff: { media_files: string[]; event_emitted: boolean };
      };
      expect(resPayload.artifact.data.media_files).toEqual([
        "company/artifacts/growth/chairpulse-demo-16x9.mp4",
      ]);
      expect(resPayload.creative_handoff.event_emitted).toBe(true);

      // Growth dashboard automatically lists the new video deliverable under owner CR
      const growthDash = JSON.parse(
        await fs.readFile(path.join(tempDir, "company", "dashboards", "growth.json"), "utf-8")
      );
      const artSection = growthDash.sections.find((s: { type: string }) => s.type === "artifact_list");
      expect(artSection).toBeDefined();
      const addedItem = artSection.items.find(
        (it: { path: string }) => it.path === "company/artifacts/growth/chairpulse-demo-16x9.mp4"
      );
      expect(addedItem).toBeDefined();
      expect(addedItem.owner).toBe("CR");
      expect(addedItem.kind).toBe("demo_video");

      // Event bus routed `campaign.assets_ready` to `copywriter` and `growth`
      const { events } = await listCompanyEvents(tempDir, { topic: "campaign.assets_ready" });
      expect(events.length).toBe(1);
      expect(events[0]?.producer).toBe("creative");
      expect(events[0]?.subscribers).toEqual(["copywriter", "growth"]);
      expect(events[0]?.payload.media_files).toEqual([
        "company/artifacts/growth/chairpulse-demo-16x9.mp4",
      ]);
    } finally {
      agentaProvisioner.callBlackboardApi = origCallBb;
    }
  });

  test("handles subcommand --help without side effects, strips secrets from local CLI scripts, blocks shell cat on .tools/bin, and surfaces Tier-2 team in ops context", async () => {
    // Seed a pre-existing demo-16x9.mp4 and a stale legacy `agent-files/` local AGENTS.md
    const existingVideoPath = path.join(tempDir, "company", "artifacts", "growth", "demo-16x9.mp4");
    await fs.mkdir(path.dirname(existingVideoPath), { recursive: true });
    const sentinelBytes = Buffer.from("SENTINEL_DEMO_MP4_KEEP_INTACT", "utf-8");
    await fs.writeFile(existingVideoPath, sentinelBytes);

    const staleGrowthMdPath = path.join(
      tempDir,
      "company",
      "agents",
      "growth",
      "ai.agenta",
      "agents",
      "growth",
      "AGENTS.md"
    );
    await fs.mkdir(path.dirname(staleGrowthMdPath), { recursive: true });
    await fs.writeFile(
      staleGrowthMdPath,
      "# Legacy Growth\nRead `agent-files/COMPANY.md` first.\n",
      "utf-8"
    );

    const executor = new LocalWorkspaceExecutor({
      projectPath: tempDir,
      projectName: "chairpulse",
      agentaProjectId: "proj-test-1",
      agentaAuthHeader: "ApiKey secret_agenta_test_key_12345",
    });

    // 1. Subcommand `--help` prints schema and never overwrites `demo-16x9.mp4`
    const demoHelp = await executor.execute({
      tool: "bash",
      input: { command: ".tools/bin/crbn-demo record --help" },
      actorAgentId: "creative",
    });
    expect(demoHelp.ok).toBe(true);
    const demoHelpText = demoHelp.content[0]?.type === "text" ? demoHelp.content[0].text : "";
    expect(demoHelpText).toContain("Usage: .tools/bin/crbn-demo");
    expect(demoHelpText).toContain("--steps");
    expect(Buffer.compare(await fs.readFile(existingVideoPath), sentinelBytes)).toBe(0);

    const mediaHelp = await executor.execute({
      tool: "bash",
      input: { command: ".tools/bin/crbn-media compose --help" },
      actorAgentId: "creative",
    });
    expect(mediaHelp.ok).toBe(true);
    const mediaHelpText = mediaHelp.content[0]?.type === "text" ? mediaHelp.content[0].text : "";
    expect(mediaHelpText).toContain("Usage: .tools/bin/crbn-media");
    expect(mediaHelpText).toContain("live_walkthrough");

    // 2. Materialized `.80degrees/tools/bin/*` scripts on disk hold no embedded tokens, and `cat` is refused
    for (const cliName of ["blackboard", "crbn-demo", "crbn-media"]) {
      const rawScript = await fs.readFile(
        path.join(tempDir, ".80degrees", "tools", "bin", cliName),
        "utf-8"
      );
      expect(rawScript).not.toContain("crbnlocal_");
      expect(rawScript).not.toContain("secret_agenta_test_key_12345");
    }

    for (const readShellCmd of [
      "cat .tools/bin/crbn-demo",
      "head -n 40 .tools/bin/crbn-media",
      "cat .80degrees/tools/bin/blackboard",
    ]) {
      const blocked = await executor.execute({
        tool: "bash",
        input: { command: readShellCmd },
        actorAgentId: "creative",
      });
      expect(blocked.ok).toBe(false);
      const msg = blocked.content[0]?.type === "text" ? blocked.content[0].text : "";
      expect(msg).toContain("Access denied: CLI tool");
    }

    const lsBin = await executor.execute({
      tool: "bash",
      input: { command: "ls -la .tools/bin" },
      actorAgentId: "creative",
    });
    expect(lsBin.ok).toBe(true);

    const envOut = await executor.execute({
      tool: "bash",
      input: { command: "printenv" },
      actorAgentId: "creative",
    });
    expect(envOut.ok).toBe(true);
    const envText = envOut.content[0]?.type === "text" ? envOut.content[0].text : "";
    expect(envText).not.toContain("CRBN_LOCAL_PROXY_TOKEN");
    expect(envText).not.toContain("secret_agenta_test_key_12345");

    // 3. Stale `agent-files/` inside `company/agents/growth/ai.agenta/agents/growth/AGENTS.md` was healed
    const healedGrowthMd = await fs.readFile(staleGrowthMdPath, "utf-8");
    expect(healedGrowthMd).not.toContain("agent-files/");
    expect(healedGrowthMd).toContain("company/PRODUCT_TRUTH.json");

    // 4. Chief of Staff (`ops`) context and reference tool descriptions surface `growth`'s Tier-2 team
    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
    const opsTpl = BASELINE_COMPANY_AGENTS.find((a) => a.id === "ops")!;
    const opsMd = mergeCompanyContextIntoAgentsMd(opsTpl, bundle);
    expect(opsMd).toContain(
      "orchestrates Social & Lifecycle Copywriter (`content-repurposer`), Demo Video & Ad Creative Producer (`creative`), Release Manager (`changelog-writer`)"
    );

    const liveRoster = BASELINE_COMPANY_AGENTS.map((b) => ({
      id: b.id,
      name: b.name,
      role: b.role,
      category: b.category,
      department: b.department,
      parentId: b.parentId,
      initials: b.initials,
      color: b.color,
      slug: `${b.templateKey || b.id}-slug`,
    }));
    const opsTools = buildSubagentReferenceTools("ops", liveRoster);
    const growthTool = opsTools.find((t) => t.slug === "seo-content-agent-slug");
    expect(String(growthTool?.description || "")).toContain(
      "orchestrates Social & Lifecycle Copywriter, Demo Video & Ad Creative Producer, Release Manager"
    );
  });
});
