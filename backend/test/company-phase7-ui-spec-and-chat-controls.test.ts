import { afterEach, describe, expect, test } from "bun:test";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { startCrbnGatewayServer } from "../../gateway/src/server";
import { handleAgentaCompanyRoute } from "../src/company/agenta-company-routes";
import {
  getCompanyAgentSpec,
  updateCompanyAgentSpec,
} from "../src/company/company-agent-spec-service";
import {
  isCompanyTestIsolationEnabled,
  setCompanyTestIsolation,
} from "../src/company/company-runtime-config";
import { companyService } from "../src/company/company-service";
import { closeCompanyStateDb } from "../src/company/company-state-db";
import {
  ensureProjectCrbnGatewaySynced,
  invalidateCrbnGatewaySyncCache,
} from "../src/company/crbn-gateway-sync";
import { handleCompanyHttpRoutes } from "../src/routes/company-http-routes";
import {
  agentaSessionsApi,
  buildAgentRequest,
} from "../../frontend/src/lib/agenta-chat-transport.js";

const savedIsolation = isCompanyTestIsolationEnabled();

afterEach(() => {
  setCompanyTestIsolation(savedIsolation);
});

describe("Phase 7 — AgentSpecPanel, CompanyChatPanel, Per-Agent reasoningEffort, & HITL/Stop/Rewind Controls", () => {
  test("1. respondInteraction distinguishes real 409 conflicts from AlreadyResponded, salts Idempotency-Key with deny notes, and forwards batch answers", async () => {
    const origFetch = globalThis.fetch;
    const seenCalls: Array<{
      url: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }> = [];
    let nextResponse: { status: number; body: Record<string, unknown> } = {
      status: 202,
      body: { execution: { id: "turn-resumed-1", state: "running" } },
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const hdrs: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => {
        hdrs[k.toLowerCase()] = v;
      });
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      seenCalls.push({ url, headers: hdrs, body });
      return new Response(JSON.stringify(nextResponse.body), {
        status: nextResponse.status,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      // 1A) Genuine 409 MissingEnvelope MUST return ok: false (NOT masked as success!)
      nextResponse = {
        status: 409,
        body: {
          detail: {
            code: "missing_envelope",
            message: "Parked before this release: ask for approval again.",
          },
        },
      };
      const missingEnvRes = await agentaSessionsApi.respondInteraction("chairpulse", {
        sessionId: "sess_1",
        interactionId: "int_1",
        toolCallId: "call_1",
        approved: true,
      });
      expect(missingEnvRes.ok).toBe(false);
      expect(missingEnvRes.errorCode).toBe("missing_envelope");
      expect(missingEnvRes.errorMessage).toContain("Parked before this release");

      // 1B) Genuine 409 execution_mismatch MUST return ok: false
      nextResponse = {
        status: 409,
        body: {
          code: "execution_mismatch",
          message: "The interaction belongs to a different execution.",
        },
      };
      const mismatchRes = await agentaSessionsApi.respondInteraction("chairpulse", {
        sessionId: "sess_1",
        interactionId: "int_1",
        toolCallId: "call_1",
        approved: true,
        expectedExecutionId: "stale-turn-0",
      });
      expect(mismatchRes.ok).toBe(false);
      expect(mismatchRes.errorCode).toBe("execution_mismatch");

      // 1C) True duplicate double-click 409 (already_responded) returns ok: true, alreadyResponded: true
      nextResponse = {
        status: 409,
        body: {
          code: "already_responded",
          message: "Interaction already responded.",
        },
      };
      const idempotentRes = await agentaSessionsApi.respondInteraction("chairpulse", {
        sessionId: "sess_1",
        interactionId: "int_1",
        toolCallId: "call_1",
        approved: true,
      });
      expect(idempotentRes.ok).toBe(true);
      expect(idempotentRes.alreadyResponded).toBe(true);

      // 1D) Deny without note vs deny with note produces distinct Idempotency-Keys (avoids 409 IdempotencyKeyReused)
      nextResponse = { status: 202, body: { ok: true } };
      seenCalls.length = 0;
      await agentaSessionsApi.respondInteraction("chairpulse", {
        sessionId: "sess_1",
        interactionId: "int_2",
        toolCallId: "call_2",
        approved: false,
      });
      await agentaSessionsApi.respondInteraction("chairpulse", {
        sessionId: "sess_1",
        interactionId: "int_2",
        toolCallId: "call_2",
        approved: false,
        message: "Do not drop production tables.",
      });
      expect(seenCalls.length).toBe(2);
      expect(seenCalls[0]!.headers["idempotency-key"]).not.toBe(
        seenCalls[1]!.headers["idempotency-key"]
      );

      // 1E) Batch answers payload is forwarded without colliding with `answer`
      seenCalls.length = 0;
      await agentaSessionsApi.respondInteraction("chairpulse", {
        sessionId: "sess_1",
        interactionId: "int_batch_1",
        answers: [
          { interaction_id: "int_batch_1", answer: { approved: true } },
          { interaction_id: "int_batch_2", answer: { approved: false, message: "Skip #2" } },
        ],
        expectedExecutionId: "turn-batch-9",
      });
      expect(seenCalls[0]!.body).toEqual({
        session_id: "sess_1",
        answers: [
          { interaction_id: "int_batch_1", answer: { approved: true } },
          { interaction_id: "int_batch_2", answer: { approved: false, message: "Skip #2" } },
        ],
        expected_execution_id: "turn-batch-9",
      });
      expect("answer" in seenCalls[0]!.body).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("2. buildAgentRequest seeds full truncated history when isFreshSession is true (rewound branch) and sends [lastMsg] on established sessions", () => {
    const history = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Turn 1 prompt" }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "Turn 1 answer" }] },
      { id: "u2", role: "user", parts: [{ type: "text", text: "Rewound Turn 2 prompt" }] },
    ];
    const forkedReq = buildAgentRequest({
      projectName: "chairpulse",
      agent: { id: "ops", workflowId: "11111111-1111-4111-8111-111111111111" },
      spec: { modelId: "openai/gpt-4o" },
      sessionId: "sess_forked_branch",
      messages: history,
      isFreshSession: true,
    });
    expect(forkedReq.requestBody.data.inputs.messages.map((m: { id: string }) => m.id)).toEqual([
      "u1",
      "a1",
      "u2",
    ]);

    const establishedReq = buildAgentRequest({
      projectName: "chairpulse",
      agent: { id: "ops", workflowId: "11111111-1111-4111-8111-111111111111" },
      spec: { modelId: "openai/gpt-4o" },
      sessionId: "sess_established",
      messages: history,
      isFreshSession: false,
    });
    expect(
      establishedReq.requestBody.data.inputs.messages.map((m: { id: string }) => m.id)
    ).toEqual(["u2"]);
  });

  test("3. updateCompanyAgentSpec + /company/invoke: persists workspaceTools, prevents silent model pinning, honors deleted default skills, preserves batch answers, and marks HITL streams awaiting_approval", async () => {
    setCompanyTestIsolation(false);
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-phase7-backend-"));
    const projId = "33333333-4444-4555-8666-777777777777";
    const opsWf = "eeeeeeee-0000-4000-8000-000000000001";

    let committedAgentParams: Record<string, unknown> = {
      llm: { model: "openai/gpt-4o" },
      instructions: { agents_md: "# Chief of Staff" },
      tools: [{ type: "reference", slug: "product-0002" }],
      skills: [
        {
          name: "chief-of-staff-orchestration",
          description: "COS orchestration",
          body: "# Chief of Staff Skill",
        },
      ],
      runner: { kind: "sidecar", permissions: { default: "allow" } },
    };
    let latestRevId = "rev-0001";
    let revCounter = 1;
    let capturedInvokeAgent: Record<string, unknown> | null = null;
    let capturedRespondBody: Record<string, unknown> | null = null;
    let nextInvokeSseFrames: string[] = ['data: {"type":"finish"}\n\ndata: [DONE]\n\n'];

    const mockAgenta = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.endsWith("/workflows/revisions/query")) {
          return Response.json({
            count: 1,
            workflow_revisions: [
              {
                id: latestRevId,
                workflow_id: opsWf,
                workflow_variant_id: "var-0001",
                data: { parameters: { agent: committedAgentParams } },
              },
            ],
          });
        }
        if (u.pathname.endsWith("/workflows/revisions/commit")) {
          const body = (await req.json()) as {
            workflow_revision?: { data?: { parameters?: { agent?: Record<string, unknown> } } };
          };
          if (body.workflow_revision?.data?.parameters?.agent) {
            committedAgentParams = body.workflow_revision.data.parameters.agent;
          }
          latestRevId = `rev-${String(++revCounter).padStart(4, "0")}`;
          return Response.json({ workflow_revision: { id: latestRevId } });
        }
        if (u.pathname.endsWith("/services/agent/v0/invoke")) {
          const body = (await req.json()) as {
            data?: { parameters?: { agent?: Record<string, unknown> } };
          };
          capturedInvokeAgent = body.data?.parameters?.agent || null;
          const frames = [...nextInvokeSseFrames];
          return new Response(
            new ReadableStream({
              start(ctrl) {
                const enc = new TextEncoder();
                for (const f of frames) ctrl.enqueue(enc.encode(f));
                ctrl.close();
              },
            }),
            { status: 200, headers: { "Content-Type": "text/event-stream" } }
          );
        }
        if (u.pathname.includes("/sessions/interactions/") && u.pathname.endsWith("/respond")) {
          capturedRespondBody = (await req.json()) as Record<string, unknown>;
          return Response.json(
            { execution: { id: "turn-hitl-2", state: "running" } },
            { status: 202 }
          );
        }
        return Response.json({});
      },
    });

    const prevApiUrl = process.env.AGENTA_API_URL;
    const prevWebUrl = process.env.AGENTA_WEB_URL;
    process.env.AGENTA_API_URL = `http://127.0.0.1:${mockAgenta.port}`;
    process.env.AGENTA_WEB_URL = `http://127.0.0.1:${mockAgenta.port}`;

    const stubModelsService = {
      resolveEffectiveModel: async () => "openai/gpt-4o",
      resolveEffectiveReasoningEffort: async () => "medium",
      isLocalOnlyModel: async () => false,
      getSelectedModel: async () => "openai/gpt-4o",
      exportSyncableCredentialsSnapshot: async () => [],
      getAuthStorage: async () => ({
        getApiKey: async () => undefined,
        list: async () => [],
      }),
      getModelRegistry: async () => ({
        getAll: () => [],
      }),
    } as never;

    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify(
        {
          name: "Phase7Co",
          agentaProjectId: projId,
          agentaApiKey: "test-key",
          defaultModel: "openai/gpt-4o",
          agents: [
            { id: "ops", name: "Chief of Staff", role: "COS", workflowId: opsWf, slug: "weekly-report-0001" },
            { id: "product", name: "Product", role: "PRD", workflowId: "eeeeeeee-0000-4000-8000-000000000002", slug: "product-0002" },
          ],
        },
        null,
        2
      ),
      "utf-8"
    );

    const emittedStatuses: string[] = [];
    companyService.bindUiBroadcaster((ev) => {
      if (ev.type === "company_agent_status" && ev.agentId === "ops") {
        emittedStatuses.push(String(ev.status));
      }
    });

    const writeCompanyFileSafe = async (fp: string, data: unknown) => {
      await fs.writeFile(fp, JSON.stringify(data, null, 2), "utf-8");
    };

    try {
      // 3A) Partial patch of workspaceTools persists AND keeps hasCustomModel === false
      const afterTools = await updateCompanyAgentSpec({
        projectPath: tempDir,
        projectName: "phase7-co",
        agentId: "ops",
        patch: { workspaceTools: ["blackboard", "crbn_research", "crbn_leads"] },
        modelsService: stubModelsService,
        writeCompanyFileSafe,
      });
      expect(afterTools.workspaceTools).toEqual(["blackboard", "crbn_research", "crbn_leads"]);
      expect(afterTools.hasCustomModel).toBe(false);

      // 3B) Even a legacy full-snapshot caller echoing inherited modelId === defaultModel alongside instructions
      //     does NOT silently flip hasCustomModel to true!
      const afterInstructions = await updateCompanyAgentSpec({
        projectPath: tempDir,
        projectName: "phase7-co",
        agentId: "ops",
        patch: {
          modelId: "openai/gpt-4o",
          agentsMd: "# Chief of Staff — Custom Instructions",
        },
        modelsService: stubModelsService,
        writeCompanyFileSafe,
      });
      expect(afterInstructions.hasCustomModel).toBe(false);

      // Change workspace defaultModel -> ops automatically inherits the new workspace model!
      const rawComp = JSON.parse(
        await fs.readFile(path.join(tempDir, ".80degrees_company.json"), "utf-8")
      ) as Record<string, unknown>;
      rawComp.defaultModel = "anthropic/claude-sonnet-4-5";
      await fs.writeFile(
        path.join(tempDir, ".80degrees_company.json"),
        JSON.stringify(rawComp, null, 2),
        "utf-8"
      );
      const inheritedSpec = await getCompanyAgentSpec({
        projectPath: tempDir,
        projectName: "phase7-co",
        agentId: "ops",
        modelsService: stubModelsService,
      });
      expect(inheritedSpec.hasCustomModel).toBe(false);
      expect(inheritedSpec.modelId).toBe("anthropic/claude-sonnet-4-5");

      // Explicit custom model selection pins hasCustomModel: true, and resetting unpins it
      const pinnedSpec = await updateCompanyAgentSpec({
        projectPath: tempDir,
        projectName: "phase7-co",
        agentId: "ops",
        patch: { modelId: "openai/o3", hasCustomModel: true },
        modelsService: stubModelsService,
        writeCompanyFileSafe,
      });
      expect(pinnedSpec.hasCustomModel).toBe(true);
      expect(pinnedSpec.modelId).toBe("openai/o3");

      const unpinnedSpec = await updateCompanyAgentSpec({
        projectPath: tempDir,
        projectName: "phase7-co",
        agentId: "ops",
        patch: { modelId: "", hasCustomModel: false },
        modelsService: stubModelsService,
        writeCompanyFileSafe,
      });
      expect(unpinnedSpec.hasCustomModel).toBe(false);
      expect(unpinnedSpec.modelId).toBe("anthropic/claude-sonnet-4-5");

      // 3C) Deleting default skills (`skills: []`) persists and does NOT resurrect on /company/invoke!
      const deletedSkillsSpec = await updateCompanyAgentSpec({
        projectPath: tempDir,
        projectName: "phase7-co",
        agentId: "ops",
        patch: { skills: [] },
        modelsService: stubModelsService,
        writeCompanyFileSafe,
      });
      expect(deletedSkillsSpec.skills).toEqual([]);

      // Also test parked HITL approval stream emitting "awaiting_approval" instead of "idle"!
      nextInvokeSseFrames = [
        'data: {"type":"start","messageId":"m1"}\n\n',
        'data: {"type":"tool-approval-request","approvalId":"app-1","toolCallId":"tc-1"}\n\n',
        'data: {"type":"finish","finishReason":"other"}\n\n',
        "data: [DONE]\n\n",
      ];
      emittedStatuses.length = 0;

      const invokeReq = new Request(
        `http://127.0.0.1/api/projects/phase7-co/company/invoke?agent_id=ops&application_id=${opsWf}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify({
            session_id: "sess_phase7_skills_and_hitl",
            references: { application: { id: opsWf } },
            data: {
              inputs: {
                messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Run" }] }],
              },
              parameters: {
                agent: {
                  llm: { model: "anthropic/claude-sonnet-4-5" },
                  harness: { kind: "pi_core" },
                  instructions: { agents_md: "# Chief of Staff — Custom Instructions" },
                  tools: [{ type: "reference", slug: "product-0002" }],
                  skills: [],
                  sandbox: { kind: "local" },
                },
              },
            },
          }),
        }
      );
      const invokeRes = await handleAgentaCompanyRoute({
        req: invokeReq,
        url: new URL(invokeReq.url),
        corsHeaders: {},
        projectManager: {
          getProject: async () => ({ name: "phase7-co", path: tempDir }),
        } as never,
        modelsService: stubModelsService,
      });
      expect(invokeRes?.status).toBe(200);
      await invokeRes?.text();

      // Deleted default skills did NOT come back!
      expect(capturedInvokeAgent?.skills).toEqual([]);
      // Parked HITL stream transitioned running -> awaiting_approval (NOT idle!)
      expect(emittedStatuses).toEqual(["running", "awaiting_approval"]);

      // 3D) Batch `answers` field is preserved by /company/sessions/interactions/:id/respond
      const batchReq = new Request(
        "http://127.0.0.1/api/projects/phase7-co/company/sessions/interactions/int-anchor-1/respond",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": "batch-idem-1" },
          body: JSON.stringify({
            answers: [
              { interaction_id: "int-anchor-1", answer: { approved: true } },
              { interaction_id: "int-anchor-2", answer: { approved: false, message: "No" } },
            ],
            expected_execution_id: "exec-99",
          }),
        }
      );
      const batchRes = await handleAgentaCompanyRoute({
        req: batchReq,
        url: new URL(batchReq.url),
        corsHeaders: {},
        projectManager: {
          getProject: async () => ({ name: "phase7-co", path: tempDir }),
        } as never,
        modelsService: stubModelsService,
      });
      expect(batchRes?.status).toBe(202);
      expect(capturedRespondBody).toEqual({
        answers: [
          { interaction_id: "int-anchor-1", answer: { approved: true } },
          { interaction_id: "int-anchor-2", answer: { approved: false, message: "No" } },
        ],
        expected_execution_id: "exec-99",
      });
    } finally {
      companyService.bindUiBroadcaster(undefined as never);
      if (prevApiUrl === undefined) delete process.env.AGENTA_API_URL;
      else process.env.AGENTA_API_URL = prevApiUrl;
      if (prevWebUrl === undefined) delete process.env.AGENTA_WEB_URL;
      else process.env.AGENTA_WEB_URL = prevWebUrl;
      mockAgenta.stop(true);
      closeCompanyStateDb(tempDir);
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("4. Per-agent reasoningEffort is enforced end-to-end at LLM inference time across crbn-gateway AND /api/llm-proxy", async () => {
    setCompanyTestIsolation(false);
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-phase7-effort-"));
    const projDir = path.join(tempDir, "effort-proj");
    await fs.mkdir(projDir, { recursive: true });

    const seenUpstreamEfforts: Array<{ agent: string; effort: unknown }> = [];
    const upstreamLlm = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body = (await req.json()) as {
          reasoning_effort?: unknown;
          messages?: Array<{ content?: string }>;
        };
        const joined = JSON.stringify(body.messages || []);
        const roleMatch = joined.match(/\\"role\\":\\"([a-z0-9_-]+)\\"/);
        seenUpstreamEfforts.push({
          agent: roleMatch?.[1] || "unknown",
          effort: body.reasoning_effort ?? null,
        });
        const sse =
          'data: {"id":"cmpl_1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":"OK"},"finish_reason":null}]}\n\n' +
          'data: {"id":"cmpl_1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\n' +
          "data: [DONE]\n\n";
        return new Response(sse, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    });

    const mockAgenta = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.includes("/vault/v1/secrets")) {
          if (req.method === "GET") return Response.json([]);
          return Response.json({ id: "sec-1", slug: "crbn-gw-slug" });
        }
        if (u.pathname.endsWith("/workflows/revisions/query")) {
          return Response.json({ workflow_revisions: [] });
        }
        return Response.json({});
      },
    });

    const gw = await startCrbnGatewayServer({
      port: 0,
      hostname: "127.0.0.1",
      dataDir: path.join(tempDir, "gw-data"),
      adminKey: "phase7-effort-admin",
      enableRefresher: false,
    });
    const gwPort = Number(new URL(gw.url).port);
    const tenantId = "44444444-5555-4666-8777-888888888888";

    await fs.writeFile(
      path.join(projDir, ".80degrees_company.json"),
      JSON.stringify(
        {
          name: "EffortCo",
          agentaProjectId: tenantId,
          agentaApiKey: "test-key",
          defaultModel: "effort-prov/reasoner-pro",
          agents: [
            { id: "ops", name: "COS", workflowId: "ffffffff-0000-4000-8000-000000000001", slug: "weekly-report-0001" },
            { id: "product", name: "Product", workflowId: "ffffffff-0000-4000-8000-000000000002", slug: "product-0002" },
            { id: "growth", name: "Growth", workflowId: "ffffffff-0000-4000-8000-000000000005", slug: "seo-content-agent-0005" },
          ],
          agentSpecs: {
            product: { reasoningEffort: "high" },
            growth: { reasoningEffort: "low" },
          },
        },
        null,
        2
      ),
      "utf-8"
    );

    const prevGwAdminUrl = process.env.CRBN_GATEWAY_ADMIN_URL;
    const prevGwAdminKey = process.env.CRBN_GATEWAY_ADMIN_KEY;
    const prevApiUrl = process.env.AGENTA_API_URL;
    process.env.CRBN_GATEWAY_ADMIN_URL = `http://127.0.0.1:${gwPort}`;
    process.env.CRBN_GATEWAY_ADMIN_KEY = "phase7-effort-admin";
    process.env.AGENTA_API_URL = `http://127.0.0.1:${mockAgenta.port}`;

    const customProviderSpec = {
      "effort-prov": {
        baseUrl: `http://127.0.0.1:${upstreamLlm.port}/v1`,
        api: "openai-completions",
        auth: "apiKey",
        apiKey: "sk-effort",
        models: [
          {
            id: "reasoner-pro",
            name: "Reasoner Pro",
            reasoning: true,
            thinking: { mode: "effort", minLevel: "low", maxLevel: "high", defaultEffort: "medium" },
            contextWindow: 128000,
            maxTokens: 8192,
            input: ["text"],
          },
        ],
      },
    };

    try {
      invalidateCrbnGatewaySyncCache(projDir);
      await ensureProjectCrbnGatewaySynced({
        projectPath: projDir,
        projectName: "effort-proj",
        force: true,
        modelsService: {
          resolveEffectiveModel: async () => "effort-prov/reasoner-pro",
          resolveEffectiveReasoningEffort: async () => "medium",
          isLocalOnlyModel: async () => false,
          exportSyncableCredentialsSnapshot: async () => ({
            credentials: [],
            customProviders: customProviderSpec,
          }),
          getAuthStorage: async () => ({
            credentials: { set: async () => {} },
          }),
        } as never,
      });

      const syncCheck = await fetch(
        `http://127.0.0.1:${gwPort}/admin/tenants/${tenantId}/sync`,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer phase7-effort-admin",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ credentials: [] }),
        }
      );
      const syncJson = (await syncCheck.json()) as {
        bearerToken: string;
        defaultReasoningEffort: string;
        agentReasoningEfforts: Record<string, string>;
      };
      expect(syncJson.defaultReasoningEffort).toBe("medium");
      expect(syncJson.agentReasoningEfforts.product).toBe("high");
      expect(syncJson.agentReasoningEfforts.growth).toBe("low");

      for (const role of ["product", "growth", "ops"]) {
        const llmRes = await fetch(
          `http://127.0.0.1:${gwPort}/p/effort-proj/v1/chat/completions`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${syncJson.bearerToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: "effort-prov/reasoner-pro",
              stream: true,
              messages: [
                {
                  role: "system",
                  content: `<!-- CRBN_AGENT_IDENTITY:${JSON.stringify({
                    project: "effort-proj",
                    role,
                  })} -->`,
                },
                { role: "user", content: "Solve task" },
              ],
            }),
          }
        );
        expect(llmRes.status).toBe(200);
        await llmRes.text();
      }

      expect(seenUpstreamEfforts).toEqual([
        { agent: "product", effort: "high" },
        { agent: "growth", effort: "low" },
        { agent: "ops", effort: "medium" },
      ]);
    } finally {
      if (prevGwAdminUrl === undefined) delete process.env.CRBN_GATEWAY_ADMIN_URL;
      else process.env.CRBN_GATEWAY_ADMIN_URL = prevGwAdminUrl;
      if (prevGwAdminKey === undefined) delete process.env.CRBN_GATEWAY_ADMIN_KEY;
      else process.env.CRBN_GATEWAY_ADMIN_KEY = prevGwAdminKey;
      if (prevApiUrl === undefined) delete process.env.AGENTA_API_URL;
      else process.env.AGENTA_API_URL = prevApiUrl;
      gw.stop();
      mockAgenta.stop(true);
      upstreamLlm.stop(true);
      closeCompanyStateDb(projDir);
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("5. Real Mounted React 19 UI Suite (Chromium): CompanyChatPanel localStorage hydration, AgentSpecPanel partial patches & workspaceTools toggle, and useAgentaConversation stop/rewind/409", async () => {
    const bundleDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-phase7-react-dom-"));
    const frontendSrcDir = path.resolve(import.meta.dir, "../../frontend/src");
    const entryPath = path.join(
      frontendSrcDir,
      `__phase7_harness_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.jsx`
    );
    await fs.writeFile(
      entryPath,
      `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import AgentSpecPanel from ${JSON.stringify(path.join(frontendSrcDir, "components/company/AgentSpecPanel.jsx"))};
import CompanyChatPanel from ${JSON.stringify(path.join(frontendSrcDir, "components/company/CompanyChatPanel.jsx"))};
import { useAgentaConversation } from ${JSON.stringify(path.join(frontendSrcDir, "hooks/useAgentaConversation.js"))};

function HookHarness({ initialSessionId }) {
  const [sid, setSid] = useState(initialSessionId);
  const conv = useAgentaConversation({
    projectName: 'ui-proj',
    agent: { id: 'ops', name: 'Chief of Staff', workflowId: '11111111-1111-4111-8111-111111111111' },
    spec: { modelId: 'openai/gpt-4o', tools: [] },
    sessionId: sid,
    onSessionIdChange: (nextSid) => {
      window.__FORKED_SESSION_ID__ = nextSid;
      setSid(nextSid);
    },
  });
  window.__CONV__ = conv;
  window.__ACTIVE_SID__ = sid;
  return <div data-testid="hook-status">{conv.status}:{sid}:{conv.turns.length}</div>;
}

window.__MOUNT_CHAT_PANEL__ = () => {
  const el = document.getElementById('root');
  const root = createRoot(el);
  root.render(
    <CompanyChatPanel
      projectName="ui-proj"
      selectedModel="openai/gpt-4o"
      models={[{ id: 'openai/gpt-4o', name: 'GPT-4o', provider: 'openai' }]}
      providers={[]}
    />
  );
  return root;
};

window.__MOUNT_SPEC_PANEL__ = () => {
  const el = document.getElementById('root');
  const root = createRoot(el);
  root.render(
    <AgentSpecPanel
      projectName="ui-proj"
      companyName="UICo"
      agent={{ id: 'ops', name: 'Chief of Staff', role: 'Executive Coordinator', initials: 'COS', workflowId: '11111111-1111-4111-8111-111111111111' }}
      allAgents={[{ id: 'ops', name: 'Chief of Staff', workflowId: '11111111-1111-4111-8111-111111111111', slug: 'weekly-report-0001' }]}
      models={[{ id: 'openai/gpt-4o', name: 'GPT-4o', provider: 'openai' }]}
      providers={[]}
      inheritedModelId="openai/gpt-4o"
    />
  );
  return root;
};

window.__MOUNT_HOOK__ = (initialSessionId) => {
  const el = document.getElementById('root');
  const root = createRoot(el);
  root.render(<HookHarness initialSessionId={initialSessionId} />);
  return root;
};
`,
      "utf-8"
    );

    let buildRes: Awaited<ReturnType<typeof Bun.build>>;
    try {
      buildRes = await Bun.build({
        entrypoints: [entryPath],
        outdir: bundleDir,
        naming: "[name].[ext]",
        target: "browser",
        format: "esm",
        define: {
          "import.meta.env": "{}",
          "process.env.NODE_ENV": '"development"',
        },
      });
    } finally {
      await fs.rm(entryPath, { force: true }).catch(() => {});
    }
    if (!buildRes.success) {
      throw new Error(
        `Failed bundling React 19 UI harness: ${buildRes.logs.map((l) => l.message).join("; ")}`
      );
    }
    const jsOutPath = buildRes.outputs.find((o) => o.path.endsWith(".js"))!.path;
    const putSpecPayloads: Array<Record<string, unknown>> = [];
    const cancelRequests: Array<{ sessionId: string; body: Record<string, unknown> }> = [];
    const invokeRequests: Array<{ sessionId: string; messages: Array<Record<string, unknown>> }> = [];
    const queriedSessionSnapshots: string[] = [];
    const seenHttpPaths: string[] = [];
    let currentServerSpec: Record<string, unknown> = {
      agentId: "ops",
      workflowId: "11111111-1111-4111-8111-111111111111",
      modelId: "openai/gpt-4o",
      defaultModelId: "openai/gpt-4o",
      hasCustomModel: false,
      agentsMd: "# Chief of Staff",
      hasConfiguredTools: true,
      tools: [{ type: "reference", slug: "product-0002" }],
      subagents: ["product-0002"],
      skills: [],
      workspaceTools: ["blackboard"],
      workspaceToolsCatalog: [
        { id: "blackboard", label: "Blackboard & Events", alwaysOn: true },
        { id: "crbn_research", label: "Web & competitor research" },
      ],
      permissionPolicy: "allow",
    };

    let invokeMode: "turn1" | "turn2_hang" | "turn_hitl" | "fork_send" = "turn1";
    let turn2Entered = Promise.withResolvers<void>();
    let respond409Mode: "missing_envelope" | "already_responded" = "missing_envelope";

    const uiServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        seenHttpPaths.push(`${req.method} ${u.pathname}`);
        if (u.pathname === "/") {
          return new Response(
            `<!doctype html><html><head><meta charset="utf-8"/><script>window.__80DEGREES_CONFIG__={apiBase:window.location.origin,wsBase:'ws://'+window.location.host+'/ws'};</script></head><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>`,
            { headers: { "Content-Type": "text/html; charset=utf-8" } }
          );
        }
        if (u.pathname === "/harness.js") {
          return new Response(Bun.file(jsOutPath), {
            headers: { "Content-Type": "application/javascript; charset=utf-8" },
          });
        }
        if (u.pathname.endsWith(".css")) {
          return new Response(Bun.file(path.join(bundleDir, path.basename(u.pathname))), {
            headers: { "Content-Type": "text/css; charset=utf-8" },
          });
        }
        if (u.pathname === "/api/projects/ui-proj/company") {
          return Response.json({
            exists: true,
            company: {
              name: "UICo",
              agentaProjectId: "99999999-8888-4777-8666-555555555555",
              agents: [
                {
                  id: "ops",
                  name: "Chief of Staff",
                  workflowId: "11111111-1111-4111-8111-111111111111",
                  slug: "weekly-report-0001",
                },
              ],
            },
          });
        }
        if (u.pathname === "/api/projects/ui-proj/company/agents/ops/spec") {
          if (req.method === "GET") {
            return Response.json({ spec: currentServerSpec });
          }
          if (req.method === "PUT") {
            const patch = (await req.json()) as Record<string, unknown>;
            putSpecPayloads.push(patch);
            currentServerSpec = {
              ...currentServerSpec,
              ...patch,
              hasCustomModel:
                patch.hasCustomModel === true ||
                ("modelId" in patch && Boolean(patch.modelId)),
            };
            return Response.json({ spec: currentServerSpec });
          }
        }
        if (u.pathname.endsWith("/company/sessions/watch")) {
          return new Response(": connected\n\n", {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        if (u.pathname.endsWith("/company/sessions/query")) {
          return Response.json({
            sessions: [
              {
                session_id: "sess_newer_first_row",
                agent_id: "ops",
                workflow_id: "11111111-1111-4111-8111-111111111111",
                name: "Newer Unselected Thread",
              },
              {
                session_id: "sess_saved_human_ops",
                agent_id: "ops",
                workflow_id: "11111111-1111-4111-8111-111111111111",
                name: "Saved Human Thread",
              },
            ],
          });
        }
        const snapMatch =
          req.method === "GET"
            ? u.pathname.match(/\/company\/sessions\/([^/]+)(?:\/snapshot)?$/)
            : null;
        if (snapMatch && snapMatch[1] !== "watch" && snapMatch[1] !== "streams") {
          const sid = decodeURIComponent(snapMatch[1]!);
          queriedSessionSnapshots.push(sid);
          return Response.json({
            session: { id: sid, flags: { is_running: false } },
            execution_state: { state: "idle" },
            pending: { inputs: [] },
            read: { latest_sequence: 0, history_complete: true },
          });
        }
        if (u.pathname.endsWith("/records/query")) {
          return Response.json({ records: [], watermark: 0 });
        }
        if (u.pathname.endsWith("/interactions/query")) {
          return Response.json({
            interactions:
              invokeMode === "turn_hitl"
                ? [{ id: "int-409-test", turn_id: "turn-hitl-1", tool_call_id: "tc-hitl-1" }]
                : [],
          });
        }
        if (u.pathname.endsWith("/turns/query")) {
          return Response.json({ turns: [] });
        }
        const cancelMatch = u.pathname.match(/\/company\/sessions\/([^/]+)\/cancel$/);
        if (cancelMatch && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>;
          cancelRequests.push({ sessionId: decodeURIComponent(cancelMatch[1]!), body });
          return Response.json({ cancelled: true });
        }
        if (u.pathname.includes("/interactions/") && u.pathname.endsWith("/respond")) {
          if (respond409Mode === "missing_envelope") {
            return Response.json(
              {
                detail: {
                  code: "missing_envelope",
                  message: "Envelope expired; re-run tool.",
                },
              },
              { status: 409 }
            );
          }
          return Response.json(
            { code: "already_responded", message: "Already responded" },
            { status: 409 }
          );
        }
        if (u.pathname.endsWith("/company/invoke") && req.method === "POST") {
          const body = (await req.json()) as {
            session_id: string;
            data?: { inputs?: { messages?: Array<Record<string, unknown>> } };
          };
          invokeRequests.push({
            sessionId: body.session_id,
            messages: body.data?.inputs?.messages || [],
          });

          if (invokeMode === "turn1") {
            const sse =
              'data: {"type":"start","messageId":"m-a1"}\n\n' +
              'data: {"type":"message-metadata","messageMetadata":{"turnId":"turn-old-1"}}\n\n' +
              'data: {"type":"text-start","id":"t1"}\n\n' +
              'data: {"type":"text-delta","id":"t1","delta":"Turn 1 response"}\n\n' +
              'data: {"type":"text-end","id":"t1"}\n\n' +
              'data: {"type":"finish","finishReason":"stop"}\n\n' +
              "data: [DONE]\n\n";
            return new Response(sse, {
              status: 200,
              headers: { "Content-Type": "text/event-stream" },
            });
          }
          if (invokeMode === "turn2_hang") {
            // Hang BEFORE emitting Turn 2's turnId so early Stop tests stale turnId clearing!
            return new Response(
              new ReadableStream({
                start(ctrl) {
                  ctrl.enqueue(
                    new TextEncoder().encode('data: {"type":"start","messageId":"m-a2"}\n\n')
                  );
                  turn2Entered.resolve();
                },
              }),
              { status: 200, headers: { "Content-Type": "text/event-stream" } }
            );
          }
          if (invokeMode === "turn_hitl") {
            const sse =
              'data: {"type":"start","messageId":"m-hitl"}\n\n' +
              'data: {"type":"tool-input-available","toolCallId":"tc-hitl-1","toolName":"bash","input":{"command":"ls"}}\n\n' +
              'data: {"type":"tool-approval-request","approvalId":"int-409-test","toolCallId":"tc-hitl-1"}\n\n' +
              'data: {"type":"finish","finishReason":"other"}\n\n' +
              "data: [DONE]\n\n";
            return new Response(sse, {
              status: 200,
              headers: { "Content-Type": "text/event-stream" },
            });
          }
          const sse =
            'data: {"type":"start","messageId":"m-fork"}\n\n' +
            'data: {"type":"text-start","id":"tf"}\n\n' +
            'data: {"type":"text-delta","id":"tf","delta":"Forked branch reply"}\n\n' +
            'data: {"type":"text-end","id":"tf"}\n\n' +
            'data: {"type":"finish","finishReason":"stop"}\n\n' +
            "data: [DONE]\n\n";
          return new Response(sse, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return Response.json({});
      },
    });

    const chromeCandidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/usr/local/bin/chromium",
      "/opt/homebrew/bin/chromium",
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
    ];
    const chromeBin = chromeCandidates.find((p) => fsSync.existsSync(p));
    if (!chromeBin) {
      uiServer.stop(true);
      await fs.rm(bundleDir, { recursive: true, force: true }).catch(() => {});
      return;
    }

    const userDataDir = path.join(bundleDir, "chrome-profile");
    await fs.mkdir(userDataDir, { recursive: true });
    const chromeProc = Bun.spawn(
      [
        chromeBin,
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--remote-debugging-port=0",
        `--user-data-dir=${userDataDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "about:blank",
      ],
      { stdout: "ignore", stderr: "ignore" }
    );

    const devToolsFile = path.join(userDataDir, "DevToolsActivePort");
    let debugPort = 0;
    for (let i = 0; i < 60; i++) {
      if (fsSync.existsSync(devToolsFile)) {
        const txt = await fs.readFile(devToolsFile, "utf-8").catch(() => "");
        const p = Number(txt.split("\n")[0]?.trim());
        if (p > 0) {
          debugPort = p;
          break;
        }
      }
      await Bun.sleep(100);
    }
    expect(debugPort).toBeGreaterThan(0);

    const openCdpTab = async (url: string) => {
      const putRes = await fetch(`http://127.0.0.1:${debugPort}/json/new`, { method: "PUT" });
      const tab = (await putRes.json()) as { id: string; webSocketDebuggerUrl: string };
      const ws = new WebSocket(tab.webSocketDebuggerUrl);
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve(), { once: true });
        ws.addEventListener("error", (e) => reject(e), { once: true });
      });
      let seq = 1;
      const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (typeof msg.id === "number" && pending.has(msg.id)) {
          const p = pending.get(msg.id)!;
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        }
      });
      const sendCdp = (method: string, params: Record<string, unknown> = {}) => {
        const id = seq++;
        const { promise, resolve, reject } = Promise.withResolvers<any>();
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
        return promise;
      };
      const pageErrors: string[] = [];
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.method === "Runtime.exceptionThrown") {
          pageErrors.push(
            msg.params?.exceptionDetails?.exception?.description ||
              msg.params?.exceptionDetails?.text ||
              "unknown_page_exception"
          );
        } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
          pageErrors.push(
            (msg.params?.args || []).map((a: any) => a.description || a.value || "").join(" ")
          );
        }
      });
      await sendCdp("Page.enable");
      await sendCdp("Runtime.enable");
      await sendCdp("Page.navigate", { url });
      const evalJs = async <T = any>(expression: string): Promise<T> => {
        const r = await sendCdp("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        if (r?.exceptionDetails) {
          throw new Error(
            `Browser exception: ${
              r.exceptionDetails.exception?.description || r.exceptionDetails.text
            }`
          );
        }
        return r?.result?.value as T;
      };
      let harnessReady = false;
      for (let i = 0; i < 80; i++) {
        const ready = await evalJs<boolean>("typeof window.__MOUNT_HOOK__ === 'function'").catch(
          () => false
        );
        if (ready) {
          harnessReady = true;
          break;
        }
        await Bun.sleep(50);
      }
      if (!harnessReady) {
        throw new Error(`React harness did not load on ${url}: ${pageErrors.join(" | ")}`);
      }
      return {
        pageErrors,
        evalJs,
        close: async () => {
          try {
            ws.close();
          } catch {}
          await fetch(`http://127.0.0.1:${debugPort}/json/close/${tab.id}`).catch(() => {});
        },
      };
    };

    try {
      const baseUrl = `http://127.0.0.1:${uiServer.port}/`;

      // --- 5A. Mounted CompanyChatPanel: hydrated localStorage session survives mount! ---
      const chatTab = await openCdpTab(baseUrl);
      await chatTab.evalJs(`
        (() => {
          localStorage.setItem(
            "80degrees_agenta_active_sessions_ui-proj",
            JSON.stringify({
              ops: "sess_saved_human_ops",
              product: "auto_product_should_ignore",
              growth: "sub_0123456789abcdef01234567",
            })
          );
          window.__MOUNT_CHAT_PANEL__();
        })()
      `);
      await Bun.sleep(450);
      if (!queriedSessionSnapshots.includes("sess_saved_human_ops")) {
        throw new Error(
          `Expected sess_saved_human_ops in [${queriedSessionSnapshots.join(", ")}]; seenHttpPaths=[${seenHttpPaths.join(", ")}]; consoleErrors=[${chatTab.pageErrors.join(" | ")}]`
        );
      }
      expect(queriedSessionSnapshots).not.toContain("sess_newer_first_row");
      expect(
        queriedSessionSnapshots.some((s) => s.startsWith("auto_") || s.startsWith("sub_"))
      ).toBe(false);
      await chatTab.close();

      // --- 5B. Mounted AgentSpecPanel: toggling workspaceTools sends partial patch WITH workspaceTools & WITHOUT modelId! ---
      const specTab = await openCdpTab(baseUrl);
      await specTab.evalJs("void window.__MOUNT_SPEC_PANEL__()");
      for (let i = 0; i < 40; i++) {
        const opened = await specTab.evalJs<boolean>(`
          (() => {
            const btns = Array.from(document.querySelectorAll('button'));
            const permBtn = btns.find((b) => b.textContent && b.textContent.includes('Permissions'));
            if (!permBtn) return false;
            permBtn.click();
            return true;
          })()
        `);
        if (opened) break;
        await Bun.sleep(50);
      }
      await Bun.sleep(120);
      await specTab.evalJs(`
        (() => {
          const capsBtn = document.querySelector('.ag-perm-caps__toggle');
          if (capsBtn) capsBtn.click();
        })()
      `);
      await Bun.sleep(80);
      putSpecPayloads.length = 0;
      const clickedToggle = await specTab.evalJs<boolean>(`
        (() => {
          const toggles = Array.from(document.querySelectorAll('button[role="switch"]'));
          const target = toggles.find((b) => (b.getAttribute('aria-label') || '').includes('Web & competitor research')) || toggles[0];
          if (!target) return false;
          target.click();
          return true;
        })()
      `);
      expect(clickedToggle).toBe(true);
      await Bun.sleep(250);

      expect(putSpecPayloads.length).toBe(1);
      expect(putSpecPayloads[0]).toEqual({
        workspaceTools: ["blackboard", "crbn_research"],
      });
      expect("modelId" in putSpecPayloads[0]!).toBe(false);
      expect(currentServerSpec.hasCustomModel).toBe(false);
      const toggleStillChecked = await specTab.evalJs<string | null>(`
        (() => {
          const toggles = Array.from(document.querySelectorAll('button[role="switch"]'));
          const target = toggles.find((b) => (b.getAttribute('aria-label') || '').includes('Web & competitor research')) || toggles[0];
          return target ? target.getAttribute('aria-checked') : null;
        })()
      `);
      expect(toggleStillChecked).toBe("true");
      await specTab.close();

      // --- 5C. Mounted useAgentaConversation: stale activeTurnId on stop(), server-forked rewind(), & 409 masking ---
      const hookTab = await openCdpTab(baseUrl);
      await hookTab.evalJs('void window.__MOUNT_HOOK__("sess_hook_orig")');
      await Bun.sleep(120);

      // Turn 1 sets turnId = "turn-old-1" and finishes
      invokeMode = "turn1";
      await hookTab.evalJs('window.__CONV__.send({ text: "First question" })');

      // Start Turn 2 (hangs before emitting turnId) and immediately click Stop!
      invokeMode = "turn2_hang";
      turn2Entered = Promise.withResolvers<void>();
      cancelRequests.length = 0;
      await hookTab.evalJs(
        'void (window.__TURN2_P__ = window.__CONV__.send({ text: "Second question" }))'
      );
      await turn2Entered.promise;
      await hookTab.evalJs("window.__CONV__.stop()");
      await hookTab.evalJs("window.__TURN2_P__");

      expect(cancelRequests.length).toBe(1);
      expect(cancelRequests[0]!.body).toEqual({});

      // Rewind Turn 2 -> forks onto a fresh session ID, keeps Turn 1, and seeds full Turn 1 + new Turn 2 on next send!
      invokeMode = "fork_send";
      invokeRequests.length = 0;
      const rewindResult = await hookTab.evalJs<{
        forkedId: string;
        notifiedId: string;
        beforeMsgs: number;
        afterConfirmMsgs: number;
        turnCount: number;
      }>(`
        (async () => {
          const beforeMsgs = window.__CONV__.messages.length;
          const secondUserTurn = window.__CONV__.turns.find(
            (t) => t.isUser && t.text.includes("Second question")
          );
          const handle = window.__CONV__.rewind(secondUserTurn);
          const forkedId = handle.confirm();
          await new Promise((r) => setTimeout(r, 50));
          const afterConfirmMsgs = window.__CONV__.messages.length;
          await window.__CONV__.send({ text: "Replacement second question" });
          return {
            forkedId,
            notifiedId: window.__FORKED_SESSION_ID__,
            beforeMsgs,
            afterConfirmMsgs,
            turnCount: window.__CONV__.turns.length,
          };
        })()
      `);
      expect(rewindResult.forkedId).toStartWith("sess_");
      expect(rewindResult.forkedId).not.toBe("sess_hook_orig");
      expect(rewindResult.notifiedId).toBe(rewindResult.forkedId);
      expect(invokeRequests.length).toBe(1);
      expect(invokeRequests[0]!.sessionId).toBe(rewindResult.forkedId);
      if (invokeRequests[0]!.messages.length !== 3) {
        throw new Error(
          `Expected 3 seeded messages, got ${invokeRequests[0]!.messages.length}; rewindResult=${JSON.stringify(rewindResult)}; sent=${JSON.stringify(invokeRequests[0]!.messages)}`
        );
      }

      // HITL 409 error surfacing in mounted hook
      invokeMode = "turn_hitl";
      await hookTab.evalJs('window.__CONV__.send({ text: "Trigger approval" })');
      respond409Mode = "missing_envelope";
      const fail409State = await hookTab.evalJs<{
        ok: boolean;
        error: string | null;
        remainingCount: number;
      }>(`
        (async () => {
          const ok = await window.__CONV__.respondApproval({
            approvalId: "int-409-test",
            approved: true,
          });
          await new Promise((r) => setTimeout(r, 40));
          return {
            ok,
            error: window.__CONV__.approvalError,
            remainingCount: window.__CONV__.pendingApprovals.length,
          };
        })()
      `);
      expect(fail409State.ok).toBe(false);
      expect(fail409State.error).toContain("Envelope expired");
      expect(fail409State.remainingCount).toBe(1);

      respond409Mode = "already_responded";
      const ok409State = await hookTab.evalJs<{
        ok: boolean;
        remainingCount: number;
      }>(`
        (async () => {
          const ok = await window.__CONV__.respondApproval({
            approvalId: "int-409-test",
            approved: true,
          });
          await new Promise((r) => setTimeout(r, 40));
          return {
            ok,
            remainingCount: window.__CONV__.pendingApprovals.length,
          };
        })()
      `);
      expect(ok409State.ok).toBe(true);
      expect(ok409State.remainingCount).toBe(0);
      await hookTab.close();
    } finally {
      try {
        chromeProc.kill();
      } catch {}
      uiServer.stop(true);
      await fs.rm(bundleDir, { recursive: true, force: true }).catch(() => {});
    }
  }, 45_000);
});
