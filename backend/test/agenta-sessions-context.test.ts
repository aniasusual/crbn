import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { handleAgentaCompanyRoute } from "../src/company/agenta-company-routes";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { companyService } from "../src/company/company-service";
import { ModelsService } from "../src/models-service";
import {
  isCompanyTestIsolationEnabled,
  setCompanyTestIsolation,
} from "../src/company/company-runtime-config";
import type { ProjectManager } from "../src/project-manager";
import {
  agentaSessionsApi,
  buildAgentRequest,
} from "../../frontend/src/lib/agenta-chat-transport.js";
import { buildTurnViewModels } from "../../frontend/src/lib/agenta-transcript.js";

describe("Agenta Sessions, Context Stability & Live SSE Regressions", () => {
  let tempDir: string;
  let mockProjectManager: ProjectManager;
  let modelsService: ModelsService;
  const corsHeaders = { "Access-Control-Allow-Origin": "*" };

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "agenta-sess-ctx-test-"));
    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({ name: "dentflow", description: "Dental clinic SaaS" }, null, 2),
      "utf-8"
    );
    mockProjectManager = {
      getProject: async (name: string) => ({
        name,
        path: tempDir,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
    } as unknown as ProjectManager;
    modelsService = new ModelsService();
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("setSessionHeader and archiveSession pass session_id and name_source in URL query params", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ url, method, body });
      if (url.includes("/streams/header")) {
        return Response.json({ stream: { session_id: "sess_abc123", name: "Q4 Launch Plan" } });
      }
      return Response.json({ ok: true });
    }) as typeof fetch;

    try {
      const renamed = await agentaSessionsApi.setSessionHeader("dentflow", {
        sessionId: "sess_abc123",
        name: "Q4 Launch Plan",
      });
      expect(renamed?.name).toBe("Q4 Launch Plan");
      const headerCall = calls[0]!;
      const headerUrl = new URL(headerCall.url);
      expect(headerCall.method).toBe("PUT");
      expect(headerUrl.searchParams.get("session_id")).toBe("sess_abc123");
      expect(headerUrl.searchParams.get("name_source")).toBe("manual");
      // Must NOT send extra forbidden keys in JSON body (FastAPI extra="forbid")
      expect(headerCall.body).toEqual({ name: "Q4 Launch Plan" });

      const archived = await agentaSessionsApi.archiveSession("dentflow", "sess_abc123", true);
      expect(archived).toBe(true);
      const archUrl = new URL(calls[1]!.url);
      expect(archUrl.pathname.endsWith("/archive")).toBe(true);
      expect(archUrl.searchParams.get("session_id")).toBe("sess_abc123");

      const unarchived = await agentaSessionsApi.archiveSession("dentflow", "sess_abc123", false);
      expect(unarchived).toBe(true);
      const unarchUrl = new URL(calls[2]!.url);
      expect(unarchUrl.pathname.endsWith("/unarchive")).toBe(true);
      expect(unarchUrl.searchParams.get("session_id")).toBe("sess_abc123");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("fetchSnapshot prefers canonical GET /sessions/:id snapshot with watermark and pending inputs", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/company/sessions/sess_human_1")) {
        return Response.json({
          session: { session_id: "sess_human_1", name: "Roadmap", flags: { is_running: true } },
          execution_state: { id: "exec-99", state: "running" },
          pending: {
            inputs: [
              {
                id: "inp-1",
                session_id: "sess_human_1",
                content: { data: { inputs: { messages: [{ role: "user", content: "Next step" }] } } },
                position: 0,
                state: "pending",
                policy: "queue",
              },
            ],
            interactions: [],
          },
          read: { latest_sequence: 93, history_complete: true },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    try {
      const snap = await agentaSessionsApi.fetchSnapshot("dentflow", "sess_human_1");
      expect(snap?.session?.session_id).toBe("sess_human_1");
      expect(snap?.execution_state?.state).toBe("running");
      expect(snap?.read?.latest_sequence).toBe(93);
      expect(snap?.pending?.inputs?.length).toBe(1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("buildAgentRequest omits empty tools/mcps/skills/runner when spec is still loading so Turn 1 keeps committed tools and stable configFingerprint", () => {
    const unloadedReq = buildAgentRequest({
      projectName: "dentflow",
      agent: { id: "ops", workflowId: "01a24a7a-7dbf-7e52-be06-18554191ddc7" },
      spec: { modelId: "google/gemini-4-argon", provider: "openai", namespace: "custom" },
      sessionId: "sess_12345",
      messages: [
        {
          id: "msg-1",
          role: "user",
          parts: [{ type: "text", text: "Hello Chief of Staff" }],
        },
      ],
    });

    const agentParams = (unloadedReq.requestBody.data.parameters as Record<string, Record<string, unknown>>).agent;
    expect(agentParams.tools).toBeUndefined();
    expect(agentParams.mcps).toBeUndefined();
    expect(agentParams.skills).toBeUndefined();
    expect(agentParams.runner).toBeUndefined();
    expect(unloadedReq.requestBody.data.inputs.messages.length).toBe(1);
  });

  test("buildTurnViewModels joins turn usage and duration by normalized 32-hex trace_id as well as turn_id", () => {
    const turnsById = new Map<string, Record<string, unknown>>();
    const turnRow = {
      turn_id: "2e1f0f6a-555f-4397-9b2b-ab1e28791032",
      trace_id: "18c63241-4fb0-cecf-7a9a-356094153d4a",
      start_time: "2026-12-08T16:49:17.000Z",
      end_time: "2026-12-08T16:49:25.500Z",
      usage: {
        input_tokens: 14200,
        output_tokens: 620,
        total_tokens: 14820,
        cost: 0.014,
      },
    };
    turnsById.set(turnRow.turn_id, turnRow);
    turnsById.set(turnRow.trace_id, turnRow);
    turnsById.set(turnRow.trace_id.replace(/-/g, ""), turnRow);

    // Live streamed message carries normalized 32-hex traceId without hyphens and no turnId yet
    const vms = buildTurnViewModels(
      [
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "Check pipeline" }],
        },
        {
          id: "a1",
          role: "assistant",
          parts: [{ type: "text", text: "Pipeline is green.", state: "done" }],
          metadata: { traceId: "18c632414fb0cecf7a9a356094153d4a" },
        },
      ],
      { busy: false, turnsById }
    );

    const assistantVm = vms.find((t: { isUser: boolean }) => !t.isUser);
    expect(assistantVm?.usage).toEqual({
      input: 14200,
      output: 620,
      total: 14820,
      cost: 0.014,
    });
    expect(assistantVm?.durationMs).toBe(8500);
  });

  test("dispatchAgentTurn mints isolated auto_<role>_<hex> session instead of hijacking user chat sessions", async () => {
    const realProjId = crypto.randomUUID();
    const realWfId = crypto.randomUUID();
    const wasIsolated = isCompanyTestIsolationEnabled();
    setCompanyTestIsolation(false);
    const requestedUrls: string[] = [];
    let capturedInvokeBody: Record<string, unknown> | null = null;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/workflows/revisions/query")) {
        return Response.json({
          workflow_revisions: [
            {
              id: "cccccccc-dddd-4eee-8fff-000000000000",
              workflow_variant_id: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
              data: { parameters: { agent: { llm: { model: "openai/gpt-5" } } } },
            },
          ],
        });
      }
      if (url.includes("/services/agent/v0/invoke")) {
        capturedInvokeBody = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        const stream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(
              new TextEncoder().encode(
                'data: {"type":"message-metadata","messageMetadata":{"turnId":"turn-auto-1"}}\n\n'
              )
            );
            ctrl.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return Response.json({});
    }) as typeof fetch;

    const origFetchAgents = agentaProvisioner.fetchLiveProjectAgents.bind(agentaProvisioner);
    (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
      async () =>
        [
          {
            id: "ops",
            name: "Chief of Staff",
            initials: "COS",
            workflowId: realWfId,
          },
        ] as never;

    try {
      const res = await agentaProvisioner.dispatchAgentTurn(
        realProjId,
        "ops",
        "[Company Event: spec.approved]",
        {
          authContext: { apiKey: "test-api-key-123" },
        }
      );
      expect(res.dispatched).toBe(true);
      expect(res.sessionId).toMatch(/^auto_ops_[0-9a-f]{16}$/);
      expect(capturedInvokeBody?.session_id).toBe(res.sessionId);
      // Must NEVER query /sessions/query to grab the user's latest human session!
      expect(requestedUrls.some((u) => u.includes("/sessions/query"))).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
      (agentaProvisioner as unknown as { fetchLiveProjectAgents: typeof origFetchAgents }).fetchLiveProjectAgents =
        origFetchAgents;
      setCompanyTestIsolation(wasIsolated);
    }
  });

  test("company sessions SSE proxy keeps stream alive past 4.5s once connected instead of aborting on connect timeout", async () => {
    const realProjId = crypto.randomUUID();
    const realWfId = crypto.randomUUID();
    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify(
        {
          name: "Dentflow",
          status: "active",
          agentaProjectId: realProjId,
          agentaWorkspaceId: "22222222-3333-4444-8555-666666666666",
          agentaApiKey: "live-key-abc",
          agentaUrl: `http://localhost/m/w/22222222-3333-4444-8555-666666666666/p/${realProjId}/agents`,
          agents: [{ id: "ops", name: "Chief of Staff", workflowId: realWfId }],
        },
        null,
        2
      ),
      "utf-8"
    );

    const wasIsolated = isCompanyTestIsolationEnabled();
    setCompanyTestIsolation(false);
    const origFetch = globalThis.fetch;

    let upstreamSignalAborted = false;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener("abort", () => {
        upstreamSignalAborted = true;
      });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const enc = new TextEncoder();
          controller.enqueue(enc.encode("event: ready\ndata: {}\n\n"));
          setTimeout(() => {
            if (!upstreamSignalAborted) {
              controller.enqueue(enc.encode('event: session-changed\ndata: {"type":"session-changed"}\n\n'));
            }
          }, 4300);
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    const clientAbort = new AbortController();
    try {
      const watchUrl = new URL("http://127.0.0.1:8000/api/projects/dentflow/company/sessions/watch");
      const req = new Request(watchUrl.toString(), {
        headers: { Accept: "text/event-stream" },
        signal: clientAbort.signal,
      });
      const res = await handleAgentaCompanyRoute({
        req,
        url: watchUrl,
        projectManager: mockProjectManager,
        modelsService,
        corsHeaders,
      });
      expect(res?.status).toBe(200);
      const reader = res!.body!.getReader();
      const dec = new TextDecoder();
      let collected = "";
      const deadline = Date.now() + 4700;
      while (Date.now() < deadline) {
        const { done, value } = await reader.read();
        if (done) break;
        collected += dec.decode(value, { stream: true });
        if (collected.includes("session-changed")) break;
      }
      expect(upstreamSignalAborted).toBe(false);
      expect(collected).toContain("event: session-changed");
    } finally {
      clientAbort.abort();
      globalThis.fetch = origFetch;
      setCompanyTestIsolation(wasIsolated);
    }
  }, 10000);

  test("ensureCompanyProvisioned self-heals a company marked seeded:true when all agent workflowIds are null", async () => {
    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify(
        {
          name: "Pulseboard",
          tagline: "Live metrics",
          status: "active",
          seeded: true,
          seededBaselineIds: [
            "ops",
            "product",
            "changelog",
            "qa",
            "growth",
            "copywriter",
            "creative",
            "sales",
            "support",
            "finance",
          ],
          agentaProjectId: null,
          agentaWorkspaceId: null,
          agentaUrl: "http://localhost/m",
          agents: [
            { id: "ops", name: "Chief of Staff", workflowId: null },
            { id: "product", name: "Product Lead", workflowId: null },
          ],
        },
        null,
        2
      ),
      "utf-8"
    );

    const healed = await companyService.ensureCompanyProvisioned(tempDir, "pulseboard");
    expect(healed).not.toBeNull();
    const provisionedCount = (healed?.agents || []).filter(
      (a) => a.id !== "engineering" && Boolean(a.workflowId)
    ).length;
    expect(provisionedCount).toBeGreaterThanOrEqual(10);
  });
});
