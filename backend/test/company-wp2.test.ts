import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { ProjectManager } from "../src/project-manager";
import {
  buildProjectContextBundle,
  mergeCompanyContextIntoAgentsMd,
} from "../src/company/project-context";
import {
  extractProductTruth,
  invalidateDeploymentProbeCache,
  probeDeploymentUrl,
  validateAgainstProductTruth,
} from "../src/company/product-truth";
import {
  resolvePreviewCaptureTarget,
  type PreviewCaptureAdapter,
} from "../src/company/preview-capture";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { companyService } from "../src/company/company-service";
import { BASELINE_COMPANY_AGENTS, LOCAL_ENGINEERING_UUID } from "../src/company/templates";

function runGitSync(cwd: string, args: string[]): void {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Dev",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test Dev",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
  }
}

describe("WP2: PRODUCT_TRUTH, Minute-0 Capture, Uncapped Delta Sync, Screenshots & Outbound SSE", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-wp2-test-"));
    invalidateDeploymentProbeCache();
  });

  afterEach(async () => {
    companyService.stopAllBlackboardWatches();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("captures Minute-0 initial_prompt in .80degrees_meta.json and emits stage=idea_only PRODUCT_TRUTH.json", async () => {
    const pm = new ProjectManager(tempDir);
    const appDir = path.join(tempDir, "chair-pulse");
    await fs.mkdir(appDir, { recursive: true });
    await fs.writeFile(
      path.join(appDir, "package.json"),
      JSON.stringify({ name: "chair-pulse", dependencies: { react: "^19.0.0" } }),
      "utf-8"
    );

    const firstWrite = await pm.recordInitialPrompt(
      appDir,
      "Build an automated SMS no-show recovery tool for independent dental clinics"
    );
    expect(firstWrite).toBe(true);
    // Second call must not overwrite the original founder prompt
    const secondWrite = await pm.recordInitialPrompt(appDir, "Change button color to green");
    expect(secondWrite).toBe(false);

    const bundle = await buildProjectContextBundle(appDir, "chair-pulse", "ChairPulse");
    expect(bundle.initialPrompt).toBe(
      "Build an automated SMS no-show recovery tool for independent dental clinics"
    );
    expect(bundle.productTruth.stage).toBe("idea_only");
    expect(bundle.productTruth.founder_initial_prompt).toContain("dental clinics");
    expect(bundle.productTruth.target_buyer).toContain("independent dental clinics");
    expect(bundle.productTruth.verified_features).toEqual([]);

    const truthMount = bundle.mountFiles.find((f) => f.path === "company/PRODUCT_TRUTH.json");
    expect(truthMount).toBeDefined();
    const parsedTruth = JSON.parse(String(truthMount!.content));
    expect(parsedTruth.stage).toBe("idea_only");

    // AGENTS.md enforces the idea_only stage rule
    const growthTpl = BASELINE_COMPANY_AGENTS.find((a) => a.id === "growth")!;
    const agentsMd = mergeCompanyContextIntoAgentsMd(growthTpl, bundle);
    expect(agentsMd).toContain("STAGE RULE (`idea_only`)");
    expect(agentsMd).toContain("PRODUCT_TRUTH.json");
  });

  test("falls back to .80degrees_chat.json for Minute-0 initial prompt when meta has none", async () => {
    await fs.writeFile(
      path.join(tempDir, ".80degrees_chat.json"),
      JSON.stringify({
        version: 1,
        project_name: "invoice-flow",
        ui_events: [
          { type: "user", content: "Build an invoice reminder SaaS for freelance architects" },
        ],
      }),
      "utf-8"
    );

    const bundle = await buildProjectContextBundle(tempDir, "invoice-flow", "InvoiceFlow");
    expect(bundle.initialPrompt).toBe("Build an invoice reminder SaaS for freelance architects");
    expect(bundle.productTruth.stage).toBe("idea_only");
  });

  test("extracts routes, brand_tokens, pricing_tiers, installed_sdks, Git commits+bodies, and runs anti-slop validation", async () => {
    runGitSync(tempDir, ["init"]);
    await fs.mkdir(path.join(tempDir, "src", "components"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "public"), { recursive: true });

    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({
        name: "chairpulse",
        description: "Automated SMS no-show recovery for dental clinics",
        dependencies: {
          react: "^19.0.0",
          "react-router-dom": "^7.0.0",
          stripe: "^17.0.0",
          "posthog-js": "^1.0.0",
          "@sentry/react": "^9.0.0",
        },
      }),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "index.html"),
      `<!doctype html><html><head>
        <title>ChairPulse — Dental SMS Recovery</title>
        <meta property="og:title" content="ChairPulse" />
        <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;700&family=JetBrains+Mono&display=swap" rel="stylesheet" />
        <script>fbq('init', '123456');</script>
      </head><body><div id="root"></div></body></html>`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "theme.css"),
      `:root { --primary: #0F766E; --background: #0B1120; --accent: #14B8A6; }`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "public", "logo.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>`,
      "utf-8"
    );
    await fs.writeFile(path.join(tempDir, "public", "llms.txt"), "# ChairPulse\n", "utf-8");
    await fs.writeFile(path.join(tempDir, "public", "sitemap.xml"), "<urlset/>", "utf-8");
    await fs.writeFile(
      path.join(tempDir, "src", "App.tsx"),
      `export default function App() {
        return (
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/appointments" element={<Appointments />} />
            <Route path="/campaigns/sms" element={<SmsCampaigns />} />
          </Routes>
        );
      }
      function Home() { return <h1>Fill Empty Dental Chairs Automatically</h1>; }`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "components", "Pricing.tsx"),
      `export const plans = [
        { name: "Clinic Starter", price: "$49/chair/mo" },
        { name: "Multi-Site Pro", price: "$129/mo" }
      ];`,
      "utf-8"
    );

    runGitSync(tempDir, ["add", "."]);
    runGitSync(tempDir, [
      "commit",
      "-m",
      "feat: add 2-way SMS confirmation and pricing tiers",
      "-m",
      "Implements waitlist backfill workflow and Stripe billing integration.",
    ]);

    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
    const truth = bundle.productTruth;

    // Imported Git repo with real commits moves directly to "building" even without .80degrees_checkpoints.json
    expect(truth.stage).toBe("building");
    expect(truth.brand_tokens.primary_color).toBe("#0F766E");
    expect(truth.brand_tokens.background_color).toBe("#0B1120");
    expect(truth.brand_tokens.accent_color).toBe("#14B8A6");
    expect(truth.brand_tokens.font_sans).toBe("Plus Jakarta Sans");
    expect(truth.brand_tokens.font_mono).toBe("JetBrains Mono");
    expect(truth.brand_tokens.logo_mount_path).toBe("public/logo.svg");

    expect(truth.verified_routes.map((r) => r.path)).toEqual([
      "/",
      "/appointments",
      "/campaigns/sms",
    ]);
    expect(truth.verified_routes[0]?.headline).toBe("Fill Empty Dental Chairs Automatically");
    expect(truth.pricing_tiers).toEqual([
      { name: "Clinic Starter", price: "$49/chair/mo", source_file: "src/components/Pricing.tsx" },
      { name: "Multi-Site Pro", price: "$129/mo", source_file: "src/components/Pricing.tsx" },
    ]);
    expect(truth.installed_sdks).toEqual({
      analytics: "posthog",
      payments: "stripe",
      error_monitoring: "sentry",
      has_og_tags: true,
      has_sitemap: true,
      has_llms_txt: true,
      ad_pixels: ["meta_pixel"],
    });
    expect(truth.recent_commits.length).toBe(1);
    expect(truth.recent_commits[0]?.message).toBe("feat: add 2-way SMS confirmation and pricing tiers");
    expect(truth.release_state.unreleased_commit_count).toBeGreaterThanOrEqual(1);

    // Anti-slop validator catches slop words & unverified pricing while accepting clean product copy
    const badCheck = validateAgainstProductTruth(
      "Unlock a revolutionary seamless dental platform starting at $199/mo!",
      truth
    );
    expect(badCheck.valid).toBe(false);
    expect(badCheck.violations.some((v) => v.gate === "banned_slop")).toBe(true);
    expect(badCheck.violations.some((v) => v.gate === "unverified_pricing")).toBe(true);

    const goodCheck = validateAgainstProductTruth(
      "ChairPulse fills empty dental chairs automatically starting at $49/chair/mo.",
      truth
    );
    expect(goodCheck.valid).toBe(true);

    // Stage guard blocks launch claims in idea_only stage
    const ideaGuard = validateAgainstProductTruth(
      "ChairPulse is now live — try it today!",
      { ...truth, stage: "idea_only" }
    );
    expect(ideaGuard.valid).toBe(false);
    expect(ideaGuard.violations.some((v) => v.gate === "stage_guard")).toBe(true);
  });

  test("probes live deployment URL (live, auth_protected, unreachable) and selects preview capture target cleanly", async () => {
    // 1. Live 200 -> stage becomes "live"
    const liveTruth = await extractProductTruth({
      projectPath: tempDir,
      productName: "ChairPulse",
      tagline: "SMS recovery",
      hasUserCheckpoints: true,
      sourceFiles: [],
      gitCommits: [],
      screenshotMountPaths: [],
      manualLiveUrl: "https://chairpulse.vercel.app/",
      fetchImpl: (async () => new Response("OK", { status: 200 })) as unknown as typeof fetch,
    });
    expect(liveTruth.stage).toBe("live");
    expect(liveTruth.live_url).toBe("https://chairpulse.vercel.app");
    expect(liveTruth.deployment.status).toBe("live");
    expect(liveTruth.deployment.source).toBe("manual");
    expect(liveTruth.deployment.http_status).toBe(200);

    // 2. Auth-protected (Vercel SSO redirect or 401) -> stays "building"
    const protectedProbe = await probeDeploymentUrl("https://private-preview.vercel.app", {
      bypassCache: true,
      fetchImpl: (async () =>
        new Response("", {
          status: 302,
          headers: { location: "https://vercel.com/login?next=..." },
        })) as unknown as typeof fetch,
    });
    expect(protectedProbe.status).toBe("auth_protected");

    const protectedTruth = await extractProductTruth({
      projectPath: tempDir,
      productName: "ChairPulse",
      tagline: "SMS recovery",
      hasUserCheckpoints: true,
      sourceFiles: [],
      gitCommits: [],
      screenshotMountPaths: [],
      blackboardLiveUrl: "https://private-preview.vercel.app",
      fetchImpl: (async () => new Response("Unauthorized", { status: 401 })) as unknown as typeof fetch,
    });
    expect(protectedTruth.stage).toBe("building");
    expect(protectedTruth.deployment.status).toBe("auth_protected");
    expect(protectedTruth.deployment.source).toBe("blackboard");

    // 3. Target resolution: dirty local tree prefers local dev server; clean tree prefers live URL
    expect(
      resolvePreviewCaptureTarget({
        localDevUrl: "http://127.0.0.1:5173",
        deployment: liveTruth.deployment,
        isWorkingTreeDirty: true,
      })
    ).toEqual({ baseUrl: "http://127.0.0.1:5173", mode: "local" });

    expect(
      resolvePreviewCaptureTarget({
        localDevUrl: "http://127.0.0.1:5173",
        deployment: liveTruth.deployment,
        isWorkingTreeDirty: false,
      })
    ).toEqual({ baseUrl: "https://chairpulse.vercel.app", mode: "live" });

    expect(
      resolvePreviewCaptureTarget({
        localDevUrl: null,
        deployment: protectedTruth.deployment,
        isWorkingTreeDirty: false,
      })
    ).toBeNull();
  });

  test("walks >60 uncapped non-ignored code files + .svg into workspace context while excluding .env, node_modules, and gitignored paths", async () => {
    runGitSync(tempDir, ["init"]);
    await fs.writeFile(path.join(tempDir, ".gitignore"), "ignored_output/\n*.log\n", "utf-8");
    await fs.mkdir(path.join(tempDir, "src", "modules"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "node_modules", "left-pad"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "ignored_output"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "public"), { recursive: true });

    await fs.writeFile(path.join(tempDir, "package.json"), JSON.stringify({ name: "big-app" }), "utf-8");
    await fs.writeFile(path.join(tempDir, ".env"), "SECRET_KEY=topsecret\n", "utf-8");
    await fs.writeFile(path.join(tempDir, "node_modules", "left-pad", "index.js"), "module.exports = () => {};", "utf-8");
    await fs.writeFile(path.join(tempDir, "ignored_output", "dump.txt"), "should not sync", "utf-8");
    await fs.writeFile(path.join(tempDir, "public", "logo.svg"), "<svg/>", "utf-8");

    for (let i = 1; i <= 65; i++) {
      await fs.writeFile(
        path.join(tempDir, "src", "modules", `mod-${String(i).padStart(2, "0")}.ts`),
        `export const value${i} = ${i};\n`,
        "utf-8"
      );
    }

    const bundle1 = await buildProjectContextBundle(tempDir, "big-app", "Big App");
    const paths1 = new Set(bundle1.mountFiles.map((f) => f.path));
    expect(paths1.has("company/PRODUCT_TRUTH.json")).toBe(true);
    expect(bundle1.treeSummary).toContain("`src/modules/mod-65.ts`");
    expect(bundle1.treeSummary).toContain("`public/logo.svg`");
    expect(bundle1.treeSummary).not.toContain(".env");
    expect(bundle1.treeSummary).not.toContain("node_modules/left-pad/index.js");
    expect(bundle1.treeSummary).not.toContain("ignored_output/dump.txt");

    await fs.rm(path.join(tempDir, "src", "modules", "mod-65.ts"));
    const bundle2 = await buildProjectContextBundle(tempDir, "big-app", "Big App");
    expect(bundle2.treeSummary).not.toContain("`src/modules/mod-65.ts`");
    expect(bundle2.treeSummary).toContain("`src/modules/mod-01.ts`");

    // Verify `.tools/bin/crbn-release context` reads `release_state` from `company/PRODUCT_TRUTH.json`
    const sandboxDir = path.join(tempDir, ".sandbox-check");
    await fs.mkdir(path.join(sandboxDir, "company"), { recursive: true });
    const truthFile = bundle2.mountFiles.find((f) => f.path === "company/PRODUCT_TRUTH.json")!;
    const cliFile = bundle2.mountFiles.find((f) => f.path === ".tools/bin/crbn-release")!;
    await fs.writeFile(path.join(sandboxDir, "company", "PRODUCT_TRUTH.json"), String(truthFile.content), "utf-8");
    const cliPath = path.join(sandboxDir, "crbn-release");
    await fs.writeFile(cliPath, String(cliFile.content), "utf-8");
    const proc = Bun.spawn(["sh", cliPath, "context"], {
      cwd: sandboxDir,
      env: { ...process.env, CRBN_BACKEND_PORT: "59997" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const cliOut = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    expect(JSON.parse(cliOut).release_state).toBeDefined();
  });

  test("captures 2x preview screenshots into .80degrees/screenshots/ and includes binary PNGs in mountFiles + PRODUCT_TRUTH", async () => {
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const capturedCalls: Array<{ url: string; width: number; height: number; dpr: number }> = [];
    const mockAdapter: PreviewCaptureAdapter = async ({ url, outPath, width, height, deviceScaleFactor }) => {
      capturedCalls.push({ url, width, height, dpr: deviceScaleFactor });
      await fs.writeFile(outPath, fakePng);
      return true;
    };

    const res = await companyService.captureAndSyncPreviewScreenshots(tempDir, "demo-app", {
      baseUrl: "http://127.0.0.1:5173",
      routes: ["/", "/appointments"],
      captureAdapter: mockAdapter,
      skipContextSync: true,
    });

    expect(res.captured).toBe(3);
    expect(res.mode).toBe("local");
    expect(capturedCalls).toEqual([
      { url: "http://127.0.0.1:5173/", width: 1440, height: 900, dpr: 2 },
      { url: "http://127.0.0.1:5173/", width: 390, height: 844, dpr: 2 },
      { url: "http://127.0.0.1:5173/appointments", width: 1440, height: 900, dpr: 2 },
    ]);

    const bundle = await buildProjectContextBundle(tempDir, "demo-app", "Demo App");
    expect(bundle.productTruth.screenshots).toEqual([
      "company/screenshots/desktop-home.png",
      "company/screenshots/feature-appointments.png",
      "company/screenshots/mobile-home.png",
    ]);
    const desktopMount = bundle.mountFiles.find(
      (f) => f.path === "company/screenshots/desktop-home.png"
    );
    expect(desktopMount).toBeDefined();
    expect(desktopMount!.content).toBeInstanceOf(Uint8Array);
  });

  test("outbound Blackboard SSE bridge picks up cloud LOCAL_ENGINEERING_UUID coding tasks and [capture_preview] jobs", async () => {
    const PROJ_ID = "44444444-4444-4444-8444-444444444444";
    const dispatchedTasks: Array<{ promptText: string; taskId?: string }> = [];
    const patchedStatuses: Array<{ taskId: string; status: string }> = [];
    let captureInvoked = 0;

    companyService.bindEngineeringDispatcher(async ({ promptText, taskId }) => {
      dispatchedTasks.push({ promptText, taskId });
      return { dispatched: true };
    });

    const { promise: previewPatched, resolve: resolvePreviewPatched } =
      Promise.withResolvers<void>();
    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    agentaProvisioner.callBlackboardApi = (async (_projId, subPath, method, body) => {
      if (method === "PATCH" && subPath.startsWith("/tasks/")) {
        const taskId = subPath.slice("/tasks/".length);
        const status =
          body && typeof body === "object" && "status" in body && typeof body.status === "string"
            ? body.status
            : "";
        patchedStatuses.push({ taskId, status });
        if (taskId === "task-cap-002" && status === "done") {
          resolvePreviewPatched();
        }
      }
      return { status: 200, data: {} };
    }) as typeof agentaProvisioner.callBlackboardApi;

    companyService.bindPreviewUrlResolver(() => "http://127.0.0.1:5173");

    const sseServer = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/api/blackboard/watch") {
          const encoder = new TextEncoder();
          const codingEvent = JSON.stringify({
            type: "blackboard_event",
            entity: "task",
            event: "created",
            project_id: PROJ_ID,
            data: {
              id: "task-eng-001",
              title: "Wire PostHog analytics snippet",
              description: "Add posthog-js init in src/main.tsx",
              status: "backlog",
              assignee_agent_id: LOCAL_ENGINEERING_UUID,
            },
          });
          const previewEvent = JSON.stringify({
            type: "blackboard_event",
            entity: "task",
            event: "created",
            project_id: PROJ_ID,
            data: {
              id: "task-cap-002",
              title: "[capture_preview] Capture landing screen",
              description: "--route /",
              status: "backlog",
              assignee_agent_id: LOCAL_ENGINEERING_UUID,
            },
          });
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              // Emit coding event twice to verify deduplication, then preview capture job
              controller.enqueue(encoder.encode(`data: ${codingEvent}\n\n`));
              controller.enqueue(encoder.encode(`data: ${codingEvent}\n\n`));
              controller.enqueue(encoder.encode(`data: ${previewEvent}\n\n`));
            },
          });
          return new Response(stream, {
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    });

    try {
      const mockAdapter: PreviewCaptureAdapter = async ({ outPath }) => {
        captureInvoked++;
        await fs.writeFile(outPath, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
        return true;
      };

      companyService.startBlackboardWatch(tempDir, "cloud-demo", {
        apiUrl: `http://127.0.0.1:${sseServer.port}/api`,
        authHeader: "ApiKey test-key",
        projectId: PROJ_ID,
        captureAdapter: mockAdapter,
        maxReconnects: 0,
      });

      await previewPatched;
      expect(dispatchedTasks.length).toBe(1);
      expect(dispatchedTasks[0]?.taskId).toBe("task-eng-001");
      expect(dispatchedTasks[0]?.promptText).toContain("Wire PostHog analytics snippet");
      expect(patchedStatuses).toContainEqual({ taskId: "task-eng-001", status: "in_progress" });
      expect(captureInvoked).toBeGreaterThanOrEqual(2);
      expect(patchedStatuses).toContainEqual({ taskId: "task-cap-002", status: "done" });
      expect(fsSync.existsSync(path.join(tempDir, ".80degrees", "screenshots", "desktop-home.png"))).toBe(true);
    } finally {
      companyService.stopBlackboardWatch(tempDir);
      agentaProvisioner.callBlackboardApi = origCallBb;
      sseServer.stop(true);
    }
  });
});
