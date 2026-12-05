import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  getWorkspaceToolSpecsForRole,
  registerCrbnWorkspaceTools,
} from "../../../agenta/services/runner/src/extensions/crbn-workspace-bridge.ts";
import { LocalWorkspaceExecutor } from "../src/company/local-workspace-executor";
import { WorkspaceJobRegistry } from "../src/company/workspace-job-registry";
import { runCompanyResearch } from "../src/company/research-service";

describe("REM Phase 2.5 — Async crbn_research Bridge Polling & End-to-End Teardown Execution", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-rem-bridge-e2e-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("executes long-running crbn_research teardown asynchronously via acceptAsyncJob + __job_poll without single-hop timeout", async () => {
    const growthSpecs = getWorkspaceToolSpecsForRole("growth");
    const researchSpec = growthSpecs.find((s) => s.name === "crbn_research");
    expect(researchSpec).toBeDefined();

    // Start a mock backend HTTP endpoint handling `/api/projects/chairpulse/company/research`
    const releaseGate = Promise.withResolvers<void>();
    let backendReceivedSource = "";
    const backendServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/api/projects/chairpulse/company/research" && req.method === "POST") {
          const body = (await req.json()) as { source?: string; url?: string };
          backendReceivedSource = body.source || "";
          // Hold until first wait window forces asyncJob envelope, then resolve deterministically
          await releaseGate.promise;
          const res = await runCompanyResearch({
            source: "teardown",
            url: body.url || "notion.so",
            projectPath: tempDir,
            httpOptions: {
              resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
              fetchImpl: (async (rawUrl: string | URL | Request) => {
                const u = new URL(typeof rawUrl === "string" ? rawUrl : rawUrl.toString());
                if (u.hostname === "notion.so" && u.pathname === "/") {
                  return new Response(
                    `<html><head><title>Notion — Connected Workspace</title></head><body><h1>Write, plan, organize</h1><a href="/templates">Templates</a></body></html>`,
                    { status: 200 }
                  );
                }
                return new Response("404", { status: 404 });
              }) as unknown as typeof fetch,
            },
          });
          return Response.json(res);
        }
        return new Response("404", { status: 404 });
      },
    });

    const jobRegistry = new WorkspaceJobRegistry();
    const executor = new LocalWorkspaceExecutor({
      projectPath: tempDir,
      projectName: "chairpulse",
      backendBaseUrl: `http://127.0.0.1:${backendServer.port}`,
      jobRegistry,
      // 1ms initial wait guarantees the initial RPC returns `{ asyncJob: { status: "running" } }`
      jobFirstWaitMs: 1,
    });

    const observedFrames: string[] = [];
    const bridgeServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body = (await req.json()) as {
          tool: "crbn_research" | "__job_poll" | "__job_cancel";
          agentId?: string;
          input?: Record<string, unknown>;
          acceptAsyncJob?: boolean;
          idempotencyKey?: string;
        };
        observedFrames.push(body.tool);
        if (body.tool === "__job_poll") {
          // Unblock the in-flight teardown as soon as the runner bridge enters `__job_poll`
          releaseGate.resolve();
        }
        const execRes = await executor.execute({
          tool: body.tool,
          input: body.input ?? {},
          actorAgentId: body.agentId ?? "growth",
          acceptAsyncJob: body.acceptAsyncJob,
          idempotencyKey: body.idempotencyKey,
        });
        return Response.json(execRes);
      },
    });

    const registeredTools = new Map<
      string,
      { execute: (id: string, params: unknown) => Promise<{ content: Array<{ type: string; text?: string }> }> }
    >();
    registerCrbnWorkspaceTools(
      {
        registerTool(def: {
          name: string;
          execute: (id: string, params: unknown) => Promise<{ content: Array<{ type: string; text?: string }> }>;
        }) {
          registeredTools.set(def.name, def);
        },
      } as never,
      {
        url: `http://127.0.0.1:${bridgeServer.port}/v1/workspace-tool`,
        project: "chairpulse",
        agentId: "growth",
        token: "test_bridge_token",
        jobPollWaitMs: 50,
      },
      {},
      () => {}
    );

    try {
      const toolDef = registeredTools.get("crbn_research")!;
      const finalOut = await toolDef.execute("call_rem_1", {
        source: "teardown",
        url: "notion.so",
      });

      expect(backendReceivedSource).toBe("teardown");
      // Proves initial call returned asyncJob: "running" and runner bridge polled via `__job_poll`!
      expect(observedFrames[0]).toBe("crbn_research");
      expect(observedFrames).toContain("__job_poll");

      const parsedPayload = JSON.parse(finalOut.content[0]?.text || "{}") as {
        source?: string;
        teardown?: { brand?: string; scorecard?: unknown[] };
      };
      expect(parsedPayload.source).toBe("teardown");
      expect(parsedPayload.teardown?.brand).toBe("Notion");
      expect(parsedPayload.teardown?.scorecard).toHaveLength(21);
    } finally {
      bridgeServer.stop(true);
      backendServer.stop(true);
    }
  });
});
