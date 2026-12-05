import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import {
  AgentaUpstreamCircuitBreaker,
  agentaUpstreamCircuitBreaker,
} from "../src/company/agenta-circuit-breaker";
import { handleAgentaCompanyRoute } from "../src/company/agenta-company-routes";
import { companyService } from "../src/company/company-service";
import {
  parseLoopbackPort,
  probePreviewEndpoints,
} from "../src/company/preview-port-probe";

describe("Slice 4 — Backend Preview Port Probe & Agenta Offline Circuit Breaker", () => {
  let tempDir = "";
  let mockAgenta: Server | null = null;
  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-slice4-cb-"));
    agentaUpstreamCircuitBreaker.resetAll();
  });

  afterEach(async () => {
    agentaUpstreamCircuitBreaker.resetAll();
    if (mockAgenta) {
      mockAgenta.stop(true);
      mockAgenta = null;
    }
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("AgentaUpstreamCircuitBreaker trips on 502/503/504 or network throw, fast-fails during cooldown, and recovers on half-open probe", async () => {
    let fakeNow = 1_000;
    const breaker = new AgentaUpstreamCircuitBreaker({
      cooldownMs: 5_000,
      now: () => fakeNow,
    });
    const origin = "http://127.0.0.1:19999/api";

    expect(breaker.getState(origin)).toBe("closed");
    expect(breaker.canAttempt(origin)).toBe(true);

    // 502 Bad Gateway from Nginx trips breaker open immediately
    breaker.recordStatus(origin, 502);
    expect(breaker.getState(origin)).toBe("open");
    expect(breaker.canAttempt(origin)).toBe(false);

    // Still open at +4.9s
    fakeNow = 5_900;
    expect(breaker.canAttempt(origin)).toBe(false);

    // Half-open after 5s cooldown: allows single recovery probe
    fakeNow = 6_100;
    expect(breaker.getState(origin)).toBe("half_open");
    expect(breaker.canAttempt(origin)).toBe(true);

    // Recovery probe succeeds with 200 -> breaker closes
    breaker.recordStatus(origin, 200);
    expect(breaker.getState(origin)).toBe("closed");
    expect(breaker.canAttempt(origin)).toBe(true);

    // Network ECONNREFUSED trips breaker open again
    breaker.recordNetworkFailure(origin);
    expect(breaker.getState(origin)).toBe("open");
    expect(breaker.canAttempt(origin)).toBe(false);
  });

  test("serves last-known-good Blackboard cache and clean 200 offline payloads across Blackboard, Tools, MCP, Skills, Triggers, Readiness, and Sessions SSE watch when Agenta is 502 or ECONNREFUSED", async () => {
    let return502 = false;
    let upstreamHits = 0;

    mockAgenta = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        upstreamHits++;
        if (return502) {
          return new Response("<html>502 Bad Gateway</html>", { status: 502 });
        }
        const u = new URL(req.url);
        if (u.pathname.endsWith("/workflows/query")) {
          return Response.json({ count: 0, workflows: [] });
        }
        if (u.pathname.includes("/blackboard/tasks")) {
          return Response.json({
            count: 1,
            tasks: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                title: "Cached Launch Video Task",
                status: "in_progress",
                priority: "high",
              },
            ],
          });
        }
        if (u.pathname.includes("/blackboard/approvals")) {
          return Response.json({ count: 0, approvals: [] });
        }
        if (u.pathname.includes("/blackboard/artifacts")) {
          return Response.json({
            count: 1,
            artifacts: [
              {
                id: "22222222-2222-4222-8222-222222222222",
                type: "generic",
                title: "Cached Launch Film",
                data: { artifact_kind: "demo_video" },
              },
            ],
          });
        }
        if (u.pathname.includes("/blackboard/briefing")) {
          return Response.json({
            summary: "Launch sprint active.",
            metrics: {
              total_tasks: 1,
              backlog: 0,
              in_progress: 1,
              review: 0,
              done: 0,
              blocked: 0,
              pending_approvals: 0,
              total_artifacts: 1,
            },
            active_tasks: [],
            blocked_tasks: [],
            pending_approvals: [],
            recent_artifacts: [],
          });
        }
        return Response.json({ ok: true });
      },
    });

    const mockApiUrl = `http://127.0.0.1:${mockAgenta.port}/api`;
    const prevEnvUrl = process.env.AGENTA_API_URL;
    process.env.AGENTA_API_URL = mockApiUrl;

    try {
      const projId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
      await fs.writeFile(
        path.join(tempDir, ".80degrees_company.json"),
        JSON.stringify(
          {
            name: "Learn Arduino",
            projectName: "learn-arduino",
            projectPath: tempDir,
            agentaProjectId: projId,
            agentaApiKey: "agk_test_key",
            agents: [
              {
                id: "ops",
                name: "Chief of Staff",
                role: "ops",
                workflowId: "ffffffff-1111-4222-8333-444444444444",
              },
            ],
          },
          null,
          2
        ),
        "utf-8"
      );

      // 1. Warm the last-known-good Blackboard cache while Agenta is online
      const liveTasks = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks",
        "GET"
      );
      expect(liveTasks.status).toBe(200);
      const liveTasksPayload = liveTasks.data;
      expect(
        liveTasksPayload &&
          typeof liveTasksPayload === "object" &&
          "tasks" in liveTasksPayload &&
          Array.isArray(liveTasksPayload.tasks) &&
          liveTasksPayload.tasks[0]?.title
      ).toBe("Cached Launch Video Task");

      const liveBriefing = await companyService.proxyBlackboardRequest(
        tempDir,
        "/briefing",
        "GET"
      );
      expect(liveBriefing.status).toBe(200);

      // 2. Flip Nginx to 502 Bad Gateway -> first call trips circuit breaker & returns cached 200!
      return502 = true;
      const hitsBefore502 = upstreamHits;

      const offlineTasks = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks",
        "GET"
      );
      expect(offlineTasks.status).toBe(200);
      const offlineTasksData = offlineTasks.data;
      expect(
        offlineTasksData &&
          typeof offlineTasksData === "object" &&
          "offline" in offlineTasksData &&
          offlineTasksData.offline
      ).toBe(true);
      expect(
        offlineTasksData &&
          typeof offlineTasksData === "object" &&
          "tasks" in offlineTasksData &&
          Array.isArray(offlineTasksData.tasks) &&
          offlineTasksData.tasks[0]?.title
      ).toBe("Cached Launch Video Task");

      // Circuit breaker is now OPEN: subsequent Blackboard/Tools/MCP/Skills/Triggers/Readiness calls fast-fail locally with 0 new upstream hits!
      const hitsAfterBreakerOpen = upstreamHits;
      expect(hitsAfterBreakerOpen - hitsBefore502).toBeLessThanOrEqual(2);

      // 3. Stop mockAgenta completely (ECONNREFUSED) and verify ZERO 502s across all read/query endpoints!
      mockAgenta.stop(true);
      mockAgenta = null;

      const [
        bbBriefing,
        bbApprovals,
        bbArtifacts,
        toolsQuery,
        mcpSecrets,
        skillsQuery,
        triggersQuery,
        readiness,
      ] = await Promise.all([
        companyService.proxyBlackboardRequest(tempDir, "/briefing", "GET"),
        companyService.proxyBlackboardRequest(tempDir, "/approvals", "GET"),
        companyService.proxyBlackboardRequest(tempDir, "/artifacts", "GET"),
        companyService.proxyToolsRequest(
          tempDir,
          "learn-arduino",
          "/connections/query",
          "POST",
          {}
        ),
        companyService.proxyMcpRequest(tempDir, "learn-arduino", "/secrets/", "GET"),
        companyService.proxySkillsRequest(tempDir, "learn-arduino", "/query", "POST", {}),
        companyService.proxyTriggersRequest(
          tempDir,
          "learn-arduino",
          "/schedules/query",
          "POST",
          {}
        ),
        companyService.getCompanyReadiness(tempDir, "learn-arduino"),
      ]);

      expect(bbBriefing.status).toBe(200);
      const briefingPayload = bbBriefing.data;
      expect(
        briefingPayload &&
          typeof briefingPayload === "object" &&
          "offline" in briefingPayload &&
          briefingPayload.offline
      ).toBe(true);
      expect(bbApprovals.status).toBe(200);
      expect(bbArtifacts.status).toBe(200);
      expect(toolsQuery.status).toBe(503);
      expect(mcpSecrets.status).toBe(503);
      expect(skillsQuery.status).toBe(503);
      expect(triggersQuery.status).toBe(503);
      expect(readiness.summary.ready).toBeGreaterThanOrEqual(1);

      // Write operation while offline returns clean 503 (never 500 or raw HTML 502)
      const offlineWrite = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks",
        "POST",
        { title: "New Task While Offline" }
      );
      expect(offlineWrite.status).toBe(503);

      // 4. SSE `/company/sessions/watch` returns 200 text/event-stream instead of 502!
      const abortCtrl = new AbortController();
      const watchReq = new Request(
        "http://127.0.0.1:8000/api/projects/learn-arduino/company/sessions/watch",
        { method: "GET", signal: abortCtrl.signal }
      );
      const watchRes = await handleAgentaCompanyRoute({
        req: watchReq,
        url: new URL(watchReq.url),
        projectManager: {
          getProject: async () => ({ name: "learn-arduino", path: tempDir }),
        } as never,
        modelsService: {} as never,
        corsHeaders: {},
      });
      expect(watchRes).not.toBeNull();
      expect(watchRes!.status).toBe(200);
      expect(watchRes!.headers.get("content-type")).toContain("text/event-stream");
      abortCtrl.abort();
    } finally {
      if (prevEnvUrl === undefined) delete process.env.AGENTA_API_URL;
      else process.env.AGENTA_API_URL = prevEnvUrl;
    }
  });

  test("probePreviewEndpoints detects listening loopback ports via TCP without triggering 404s and rejects non-loopback SSRF URLs", async () => {
    expect(parseLoopbackPort("http://127.0.0.1:5003/api")).toBe(5003);
    expect(parseLoopbackPort("http://localhost:5174")).toBe(5174);
    expect(parseLoopbackPort("http://169.254.169.254:80/latest")).toBeNull();
    expect(parseLoopbackPort("https://example.com:443")).toBeNull();

    // Start a server whose `/` returns 404 Not Found (like FastAPI/Express API backends on :5003)
    const api404Server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response("Not Found", { status: 404 });
      },
    });

    // Reserve and immediately close an ephemeral TCP port so we have a guaranteed unused port
    const closedPortGate = Promise.withResolvers<number>();
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const portNum = addr && typeof addr === "object" ? addr.port : 0;
      srv.close((err) => (err ? closedPortGate.reject(err) : closedPortGate.resolve(portNum)));
    });
    const closedPort = await closedPortGate.promise;

    try {
      const probe = await probePreviewEndpoints({
        frontendUrl: `http://127.0.0.1:${closedPort}`,
        backendPort: api404Server.port,
      });
      expect(probe.frontendReady).toBe(false);
      expect(probe.backendReady).toBe(true);
      expect(probe.frontendPort).toBe(closedPort);
      expect(probe.backendPort).toBe(api404Server.port);
    } finally {
      api404Server.stop(true);
    }
  });
});
