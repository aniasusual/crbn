import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { startCrbnGatewayServer } from "../../gateway/src/server";
import { WorkspaceJobRegistry } from "../src/company/workspace-job-registry";
import {
  LocalWorkspaceExecutor,
  resolveBashTimeoutSeconds,
} from "../src/company/local-workspace-executor";
import { WorkspaceTunnelManager } from "../src/company/workspace-tunnel-client";
import { registerCrbnWorkspaceTools } from "../../../agenta/services/runner/src/extensions/crbn-workspace-bridge";

describe("Slice 2 — Non-Blocking Job-Based Media & Long Tool Execution", () => {
  let tempRoot: string;
  let workspaceDir: string;
  let mockMediaBackend: Server | null = null;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-slice2-jobs-"));
    workspaceDir = path.join(tempRoot, "learn-arduino");
    await fs.mkdir(path.join(workspaceDir, "company", "artifacts", "growth"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(workspaceDir, "package.json"),
      JSON.stringify({ name: "learn-arduino" }),
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, ".80degrees_company.json"),
      JSON.stringify({
        id: "comp_arduino",
        name: "Learn Arduino",
        projectName: "learn-arduino",
        agentaProjectId: "01a209ab-9e59-71b2-b15d-ff313125fa9a",
        agentaApiKey: "ag-key-test",
        agents: [
          {
            id: "creative",
            name: "Demo Video & Ad Creative Producer",
            workflowId: "01a209ab-b094-7083-8921-62d6e4d3f69d",
          },
        ],
      }),
      "utf-8"
    );
  });

  afterEach(async () => {
    if (mockMediaBackend) {
      mockMediaBackend.stop(true);
      mockMediaBackend = null;
    }
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  });

  test("WorkspaceJobRegistry deduplicates idempotent starts, returns fast jobs in 1 hop, polls gated jobs cleanly, and aborts on cancel", async () => {
    const registry = new WorkspaceJobRegistry();

    // 1. Fast job completes immediately -> single hop
    const fastSnap = await registry.startOrAttach({
      projectName: "learn-arduino",
      tool: "crbn_demo",
      waitMs: 50,
      run: async () => ({
        ok: true,
        content: [{ type: "text", text: '{"success":true}' }],
      }),
    });
    expect(fastSnap.status).toBe("succeeded");
    expect(fastSnap.result?.ok).toBe(true);

    // 2. Gated job + idempotent retry runs factory ONCE and settles on poll once gate opens
    let factoryRuns = 0;
    const renderGate = Promise.withResolvers<void>();

    const startTask = () =>
      registry.startOrAttach({
        projectName: "learn-arduino",
        tool: "crbn_media",
        idempotencyKey: "learn-arduino:creative:call-42",
        waitMs: 5,
        run: async () => {
          factoryRuns++;
          await renderGate.promise;
          return {
            ok: true,
            content: [
              { type: "text", text: '{"path":"company/artifacts/growth/story.mp4"}' },
            ],
          };
        },
      });

    const [firstTick, duplicateTick] = await Promise.all([startTask(), startTask()]);
    expect(factoryRuns).toBe(1);
    expect(firstTick.jobId).toBe(duplicateTick.jobId);
    expect(firstTick.status).toBe("running");

    // Still running on first short poll before gate opens
    const midPoll = await registry.poll(firstTick.jobId, 5);
    expect(midPoll?.status).toBe("running");

    // Open gate -> next poll resolves immediately with final result
    renderGate.resolve();
    const settled = await registry.poll(firstTick.jobId, 200);
    expect(settled?.status).toBe("succeeded");
    expect(settled?.result?.content[0]?.text).toContain("story.mp4");

    // 3. Cancellation fires AbortSignal deterministically
    const cancelGate = Promise.withResolvers<void>();
    const cancellable = await registry.startOrAttach({
      projectName: "learn-arduino",
      tool: "crbn_demo",
      waitMs: 5,
      run: async (signal) => {
        signal.addEventListener("abort", () => cancelGate.resolve(), { once: true });
        await cancelGate.promise;
        return { ok: false, isError: true, content: [{ type: "text", text: "aborted" }] };
      },
    });
    expect(cancellable.status).toBe("running");
    expect(registry.cancel(cancellable.jobId)).toBe(true);
    await cancelGate.promise;
    expect(registry.get(cancellable.jobId)?.status).toBe("cancelled");
  });

  test("streams multi-step crbn_media compose & ai_clip jobs across crbn-gateway WebSocket tunnel via short non-blocking polls and propagates cancellation", async () => {
    const capturedRenderBodies: Array<Record<string, unknown>> = [];
    const capturedProxyBodies: Array<Record<string, unknown>> = [];

    const composeEnteredGate = Promise.withResolvers<void>();
    const composeReleaseGate = Promise.withResolvers<void>();
    const demoStartedGate = Promise.withResolvers<void>();
    const demoAbortedGate = Promise.withResolvers<void>();

    mockMediaBackend = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.endsWith("/company/media/render") && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>;
          capturedRenderBodies.push(body);
          composeEnteredGate.resolve();
          await composeReleaseGate.promise;
          return Response.json({
            success: true,
            path: body.outRelPath,
            sceneCount: 5,
          });
        }

        if (u.pathname === "/api/media-proxy" && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>;
          capturedProxyBodies.push(body);
          return new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18]), {
            status: 200,
            headers: {
              "Content-Type": "video/mp4",
              "x-crbn-media-model": "veo-3",
            },
          });
        }

        if (u.pathname.endsWith("/company/media/demo") && req.method === "POST") {
          req.signal.addEventListener("abort", () => demoAbortedGate.resolve(), {
            once: true,
          });
          demoStartedGate.resolve();
          await demoAbortedGate.promise;
          return Response.json({ detail: "aborted" }, { status: 499 });
        }

        return Response.json({ ok: true });
      },
    });

    const gw = await startCrbnGatewayServer({
      port: 0,
      hostname: "127.0.0.1",
      dataDir: path.join(tempRoot, "gw-data"),
      adminKey: "gw-secret",
      enableRefresher: false,
      rpcTimeoutMs: 500,
      fetch: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
    });

    let observedPollCalls = 0;
    const firstPollObserved = Promise.withResolvers<void>();
    const tunnel = new WorkspaceTunnelManager();

    try {
      const syncRes = await fetch(`${gw.url}/admin/tenants/proj-arduino/sync`, {
        method: "POST",
        headers: {
          Authorization: "Bearer gw-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          credentials: [
            { provider: "openai", credential: { type: "api_key", key: "sk-1", source: "login" } },
          ],
        }),
      });
      const { bearerToken } = (await syncRes.json()) as { bearerToken: string };

      const connected = await tunnel.ensureConnected({
        gatewayBaseUrl: gw.url,
        bearerToken,
        projectPath: workspaceDir,
        projectName: "learn-arduino",
        backendBaseUrl: `http://127.0.0.1:${mockMediaBackend.port}`,
        jobFirstWaitMs: 10,
        onToolRequestObserved: (toolName) => {
          if (toolName === "__job_poll") {
            observedPollCalls++;
            firstPollObserved.resolve();
          }
        },
      });
      expect(connected).toBe(true);

      const registered = new Map<
        string,
        {
          execute: (
            id: string,
            params: unknown,
            signal?: AbortSignal
          ) => Promise<{ content: Array<{ type: string; text?: string }> }>;
        }
      >();
      const fakePi = {
        registerTool(def: {
          name: string;
          execute: (
            id: string,
            params: unknown,
            signal?: AbortSignal
          ) => Promise<{ content: Array<{ type: string; text?: string }> }>;
        }) {
          registered.set(def.name, def);
        },
      };

      registerCrbnWorkspaceTools(
        fakePi as never,
        {
          url: `${gw.url}/v1/workspace-tool`,
          project: "learn-arduino",
          agentId: "creative",
          token: bearerToken,
          jobPollWaitMs: 10,
        },
        {},
        () => {}
      );

      // 1. Start `compose`, wait deterministically until at least one `__job_poll` frame occurs, then release!
      const composePromise = registered.get("crbn_media")!.execute("call-compose-1", {
        op: "compose",
        spec: {
          aspect: "16:9",
          scenes: [{ kind: "ai_clip", clipRelPath: "a.mp4", durationSec: 4 }],
        },
        out: "company/artifacts/growth/master-16x9.mp4",
      });

      await composeEnteredGate.promise;
      await firstPollObserved.promise;
      expect(observedPollCalls).toBeGreaterThanOrEqual(1);
      composeReleaseGate.resolve();

      const composeRes = await composePromise;
      const composeJson = JSON.parse(composeRes.content[0]?.text || "{}");
      expect(composeJson.success).toBe(true);
      expect(composeJson.sceneCount).toBe(5);
      expect(capturedRenderBodies[0]).toEqual({
        mode: "compose",
        storySpec: {
          aspect: "16:9",
          scenes: [{ kind: "ai_clip", clipRelPath: "a.mp4", durationSec: 4 }],
        },
        outRelPath: "company/artifacts/growth/master-16x9.mp4",
      });

      // 2. `ai_clip` sends `action: "ai-clip"` + `projectName` to `/api/media-proxy`
      const clipRes = await registered.get("crbn_media")!.execute("call-clip-1", {
        op: "ai_clip",
        prompt: "Warm sunlit workbench with breadboard LEDs",
        aspect: "16:9",
        duration: 5,
        out: "company/artifacts/growth/clips/bench.mp4",
      });
      const clipJson = JSON.parse(clipRes.content[0]?.text || "{}");
      expect(clipJson.success).toBe(true);
      expect(capturedProxyBodies[0]?.action).toBe("ai-clip");
      expect(capturedProxyBodies[0]?.projectName).toBe("learn-arduino");

      // 3. Aborting caller signal during `crbn_demo record` sends `__job_cancel` and aborts host render!
      const abortCtrl = new AbortController();
      const cancelPromise = registered
        .get("crbn_demo")!
        .execute(
          "call-demo-cancel",
          { op: "record", route: "/", out: "company/artifacts/growth/cancelled.mp4" },
          abortCtrl.signal
        )
        .then(
          () => null,
          (err) => err as Error
        );

      await demoStartedGate.promise;
      abortCtrl.abort();
      await demoAbortedGate.promise;
      const cancelErr = await cancelPromise;
      expect(cancelErr).not.toBeNull();
    } finally {
      tunnel.closeAll();
      gw.stop();
    }
  });

  test("elevates bash timeout ceiling automatically for crbn-demo / crbn-media CLI invocations while keeping standard commands at 60s", () => {
    expect(resolveBashTimeoutSeconds(undefined, ["blackboard"])).toBe(60);
    expect(resolveBashTimeoutSeconds(undefined, ["crbn-demo"])).toBe(600);
    expect(resolveBashTimeoutSeconds(undefined, ["crbn-media"])).toBe(600);
    expect(resolveBashTimeoutSeconds(900, ["crbn-media"])).toBe(600);
    expect(resolveBashTimeoutSeconds(30, ["crbn-media"])).toBe(30);

    const executor = new LocalWorkspaceExecutor({
      projectPath: workspaceDir,
      projectName: "learn-arduino",
    });
    expect(executor).toBeDefined();
  });
});
