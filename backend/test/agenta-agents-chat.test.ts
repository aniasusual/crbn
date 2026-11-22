import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import {
  AGENTA_CANONICAL_PROVIDERS,
  buildCompleteAgentaModelCatalog,
} from "../src/company/agenta-model-catalog";
import {
  handleAgentaCompanyRoute,
  normalizeLlmForRealAgenta,
} from "../src/company/agenta-company-routes";
import { companyService } from "../src/company/company-service";
import { ModelsService } from "../src/models-service";
import type { ProjectManager } from "../src/project-manager";
import {
  applyUiMessageChunk,
  batchResponseToChunks,
  buildAgentRequest,
  normalizePendingInputs,
} from "../../frontend/src/lib/agenta-chat-transport.js";
import {
  buildTurnViewModels,
  getPendingApprovals,
  getPendingClientTools,
  reconcileMessagesWithInteractions,
  transcriptToMessages,
} from "../../frontend/src/lib/agenta-transcript.js";
import {
  describeApproval,
  resolveToolDisplay,
} from "../../frontend/src/lib/agenta-tool-skin.js";
import { isModelSetupRefusal } from "../../frontend/src/components/company/chat/AgentaInteractionDocks.jsx";

describe("Agenta Chat Transport, Transcript Replay & Canonical Catalog", () => {
  let tempDir: string;
  let mockProjectManager: ProjectManager;
  let modelsService: ModelsService;
  const corsHeaders = { "Access-Control-Allow-Origin": "*" };

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "agenta-chat-test-"));
    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({ name: "orbit-crm", description: "Autonomous B2B CRM" }, null, 2),
      "utf-8"
    );
    await companyService.initializeCompany(tempDir, "orbit-crm");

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

  async function callRoute(subUrl: string, init: RequestInit = {}): Promise<Response> {
    const fullUrl = new URL(`http://127.0.0.1:8000/api/projects/orbit-crm/company${subUrl}`);
    const req = new Request(fullUrl.toString(), init);
    const res = await handleAgentaCompanyRoute({
      req,
      url: fullUrl,
      projectManager: mockProjectManager,
      modelsService,
      corsHeaders,
    });
    if (!res) {
      throw new Error(`Route not matched: ${fullUrl.pathname}`);
    }
    return res;
  }

  test("excludes non-Agenta fallback providers from catalog and reflects Agenta Vault slugs", () => {
    const vaultMap = new Map([["gemini", "gemini-5dde8624a6d3"]]);
    const catalog = buildCompleteAgentaModelCatalog(
      {
        providers: [
          {
            id: "abliteration",
            label: "Abliteration",
            env_var: null,
            has_auth: false,
            is_custom: false,
          },
          {
            id: "nanogpt",
            label: "NanoGPT",
            env_var: "NANOGPT_API_KEY",
            has_auth: false,
            is_custom: false,
          },
          {
            id: "custom-self-hosted",
            label: "Local vLLM",
            env_var: null,
            has_auth: true,
            is_custom: true,
          },
        ],
        models: [
          {
            id: "qwen-coder",
            canonical_id: "custom-self-hosted/qwen-coder",
            name: "Qwen Coder",
            provider: "custom-self-hosted",
            supports_vision: false,
          },
        ] as never[],
      },
      vaultMap,
      [
        {
          key: "pi_core",
          capabilities: {
            default_models: { gemini: ["gemini/gemini-2.5-flash"] },
            models: { gemini: ["gemini/gemini-2.5-flash", "gemini/gemini-2.5-pro"] },
            model_catalog: [
              {
                id: "gemini/gemini-2.5-flash",
                provider: "gemini",
                name: "Gemini 2.5 Flash",
                context_window: 1048576,
              },
            ],
          },
        },
      ]
    );

    const kinds = catalog.providers.map((p) => p.kind);
    expect(kinds).not.toContain("abliteration");
    expect(kinds).not.toContain("nanogpt");
    expect(kinds).not.toContain("custom-self-hosted");
    expect(catalog.providers.length).toBe(AGENTA_CANONICAL_PROVIDERS.length);

    const geminiEntry = catalog.providers.find((p) => p.kind === "gemini");
    expect(geminiEntry?.hasAuth).toBe(true);
    expect(geminiEntry?.vaultSlug).toBe("gemini-5dde8624a6d3");
    expect(geminiEntry?.models.map((m) => m.id)).toEqual([
      "gemini/gemini-2.5-flash",
      "gemini/gemini-2.5-pro",
    ]);
  });

  test("builds Agenta /invoke requests with Idempotency-Key header and no hardcoded default models", () => {
    const builtReq = buildAgentRequest({
      projectName: "orbit-crm",
      agent: { id: "ops", workflowId: "36dfdc91-b1d0-5e4e-aea3-ee270d90a917" },
      spec: { modelId: "anthropic/claude-sonnet-4-5", permissionPolicy: "allow" },
      sessionId: "sess_alpha_1",
      messages: [
        { id: "msg-u-1", role: "user", parts: [{ type: "text", text: "First" }] },
        { id: "msg-a-1", role: "assistant", parts: [{ type: "text", text: "Reply 1" }] },
        { id: "msg-u-2", role: "user", parts: [{ type: "text", text: "Check Gmail" }] },
      ],
    });

    expect(builtReq.headers["Idempotency-Key"]).toBe("msg-u-2");
    expect(builtReq.requestBody.on_busy).toBe("queue");
    expect(builtReq.requestBody.data.inputs.messages.length).toBe(1);
    expect(builtReq.requestBody.references).toEqual({
      application: { id: "36dfdc91-b1d0-5e4e-aea3-ee270d90a917" },
    });
    expect("workflow" in builtReq.requestBody.references).toBe(false);

    const steerReq = buildAgentRequest({
      projectName: "orbit-crm",
      agent: { id: "ops", workflowId: "36dfdc91-b1d0-5e4e-aea3-ee270d90a917" },
      spec: { modelId: "anthropic/claude-sonnet-4-5", permissionPolicy: "allow" },
      sessionId: "sess_alpha_1",
      steer: true,
      messages: [{ id: "msg-u-3", role: "user", parts: [{ type: "text", text: "Steer now" }] }],
    });
    expect(steerReq.requestBody.on_busy).toBe("steer");
    expect("steer" in steerReq.requestBody).toBe(false);
    expect(builtReq.requestBody.data.inputs.messages[0]?.id).toBe("msg-u-2");
    expect(builtReq.requestBody.data.parameters.agent.llm.model).toBe(
      "anthropic/claude-sonnet-4-5"
    );

    const emptyLlm = normalizeLlmForRealAgenta({}, new Map());
    expect(emptyLlm.model).toBe("");

    const normalizedLlm = normalizeLlmForRealAgenta(
      { model: "google/gemini-2.5-pro" },
      new Map([["gemini", "gemini-5dde8624a6d3"]])
    );
    expect(normalizedLlm.model).toBe("gemini/gemini-2.5-pro");
    expect(normalizedLlm.provider).toBe("gemini");
    expect(normalizedLlm.connection).toEqual({
      mode: "agenta",
      slug: "gemini-5dde8624a6d3",
      namespace: "standard",
    });

    const reducedQueue = normalizePendingInputs([
      {
        id: "inp-2",
        state: "pending",
        position: 2,
        policy: "queue",
        content: {
          data: { inputs: { messages: [{ role: "user", content: "connect linear" }] } },
        },
      },
      {
        id: "inp-1",
        state: "promoted",
        position: 1,
        policy: "steer",
        promoted_execution_id: "exec-99",
        content: {
          data: { inputs: { messages: [{ role: "user", content: "disconnect gmail" }] } },
        },
      },
      {
        id: "inp-removed",
        state: "removed",
        position: 0,
        content: {
          data: { inputs: { messages: [{ role: "user", content: "old" }] } },
        },
      },
    ]);
    expect(reducedQueue).toEqual([
      {
        id: "inp-1",
        text: "disconnect gmail",
        state: "promoted",
        position: 1,
        policy: "steer",
        removable: false,
        editable: false,
        promotedExecutionId: "exec-99",
      },
      {
        id: "inp-2",
        text: "connect linear",
        state: "pending",
        position: 2,
        policy: "queue",
        removable: true,
        editable: true,
        promotedExecutionId: null,
      },
    ]);
  });

  test("replays real Agenta SessionRecord rows, SessionTurns, run_tool steps, and connect client_tool docks", () => {
    const sessionId = "sess_c7e8d599-711d-4a4f-a1e7-e2b295e39132";
    const turn1 = "fef889e2-dfa5-42cd-845e-bd9c41c503be";
    const turn2 = "38a73b70-7bb6-4485-b23f-971c1dd20961";

    const realAgentaRecords = [
      {
        record_id: "584a2d8f-1162-4140-80d4-14303776843a",
        session_id: sessionId,
        sequence: 1,
        timestamp: "2026-11-19T18:12:41.116000Z",
        record_type: "message",
        record_source: "user",
        turn_id: turn1,
        attributes: { text: "check gmail", type: "message", attachments: [] },
      },
      {
        record_id: "950f4fb4-8ffb-41f6-be13-61a1fd651405",
        session_id: sessionId,
        sequence: 2,
        timestamp: "2026-11-19T18:12:44.992000Z",
        record_type: "thought",
        record_source: "agent",
        turn_id: turn1,
        attributes: { text: "Searching Gmail tools.", type: "thought" },
      },
      {
        record_id: "run-tc-1",
        session_id: sessionId,
        sequence: 3,
        timestamp: "2026-11-19T18:12:46.515000Z",
        record_type: "tool_call",
        record_source: "agent",
        turn_id: turn1,
        attributes: {
          id: "run_tool_1",
          name: "run_tool",
          type: "tool_call",
          input: { integration: "gmail", tool: "FETCH_EMAILS", arguments: { query: "is:unread" } },
        },
      },
      {
        record_id: "run-tr-1",
        session_id: sessionId,
        sequence: 4,
        timestamp: "2026-11-19T18:12:49.000000Z",
        record_type: "tool_result",
        record_source: "agent",
        turn_id: turn1,
        attributes: { id: "run_tool_1", type: "tool_result", output: '{"messages":[]}', isError: false },
      },
      {
        record_id: "msg-a-rec-1",
        session_id: sessionId,
        sequence: 5,
        timestamp: "2026-11-19T18:12:55.000000Z",
        record_type: "message",
        record_source: "agent",
        turn_id: turn1,
        attributes: { text: "I found 5 unread emails.", type: "message" },
      },
      {
        record_id: "done-1",
        session_id: sessionId,
        sequence: 6,
        timestamp: "2026-11-19T18:12:56.000000Z",
        record_type: "done",
        record_source: "agent",
        turn_id: turn1,
        attributes: { type: "done", traceId: "ed5e188bc6e13145ff640719497a9ad7" },
      },
      {
        record_id: "u-2",
        session_id: sessionId,
        sequence: 7,
        timestamp: "2026-11-19T18:17:15.000000Z",
        record_type: "message",
        record_source: "user",
        turn_id: turn2,
        attributes: { text: "connect amplitude", type: "message", attachments: [] },
      },
      {
        record_id: "req-conn-call",
        session_id: sessionId,
        sequence: 8,
        timestamp: "2026-11-19T18:17:20.000000Z",
        record_type: "tool_call",
        record_source: "agent",
        turn_id: turn2,
        attributes: {
          id: "request_connection_1",
          name: "request_connection",
          type: "tool_call",
          input: { mode: "oauth", integration: "amplitude" },
        },
      },
      {
        record_id: "req-conn-ir",
        session_id: sessionId,
        sequence: 9,
        timestamp: "2026-11-19T18:17:20.500000Z",
        record_type: "interaction_request",
        record_source: "agent",
        turn_id: turn2,
        attributes: {
          id: "45290a57-1330-4d42-8856-a1dea700a915",
          kind: "client_tool",
          type: "interaction_request",
          payload: {
            input: { mode: "oauth", integration: "amplitude" },
            render: { kind: "connect" },
            toolName: "request_connection",
            toolCallId: "request_connection_1",
          },
        },
      },
      {
        record_id: "done-2",
        session_id: sessionId,
        sequence: 10,
        timestamp: "2026-11-19T18:17:21.000000Z",
        record_type: "done",
        record_source: "agent",
        turn_id: turn2,
        attributes: { type: "done", stopReason: "paused" },
      },
    ];

    const realInteractions = [
      {
        id: "01a1f507-0619-7ac0-8aa5-390b6451cb9c",
        token: "45290a57-1330-4d42-8856-a1dea700a915",
        session_id: sessionId,
        turn_id: turn2,
        kind: "client_tool",
        status: "pending",
        data: {
          request: {
            tool: "request_connection",
            args: { mode: "oauth", integration: "amplitude" },
            tool_call_id: "request_connection_1",
          },
          resolution: null,
        },
      },
    ];

    const realTurns = new Map([
      [
        turn1,
        {
          id: "01a1f502-c7ab-7d30-a2f7-437a31e9449a",
          turn_id: turn1,
          start_time: "2026-11-19T18:12:42.000Z",
          end_time: "2026-11-19T18:13:02.000Z",
          usage: {
            input_tokens: 266978,
            output_tokens: 1618,
            total_tokens: 268596,
            cost: 0.0841384,
          },
        },
      ],
    ]);

    const messages = transcriptToMessages(realAgentaRecords, realInteractions, {
      projectName: "orbit-crm",
    });
    expect(messages.length).toBe(4);

    const parked = getPendingClientTools(messages);
    expect(parked.length).toBe(1);
    expect(parked[0]?.renderKind).toBe("connection");
    expect(parked[0]?.interactionId).toBe("01a1f507-0619-7ac0-8aa5-390b6451cb9c");
    expect(parked[0]?.input?.integration).toBe("amplitude");

    const vms = buildTurnViewModels(messages, { busy: false, turnsById: realTurns });
    expect(vms.length).toBe(4);
    expect(vms[0]?.isUser).toBe(true);
    expect(vms[0]?.text).toBe("check gmail");
    expect(vms[1]?.copyText).toBe("I found 5 unread emails.");
    expect(vms[1]?.usage?.total).toBe(268596);
    expect(vms[1]?.durationMs).toBe(20000);
    expect(vms[1]?.steps[1]?.display.doneSentence).toBe("Ran Gmail · fetch emails");

    // Reconcile settled interaction
    const settled = reconcileMessagesWithInteractions(messages, [
      {
        ...realInteractions[0],
        status: "responded",
        data: {
          ...realInteractions[0].data,
          resolution: { outcome: "completed", output: { connected: true } },
        },
      },
    ]);
    expect(getPendingClientTools(settled).length).toBe(0);
  });

  test("distinguishes true model setup errors from general send refusals", () => {
    expect(
      isModelSetupRefusal({
        code: null,
        message: "Idempotency-Key is required when queueing input.",
      })
    ).toBe(false);

    expect(
      isModelSetupRefusal({
        code: "model_key_missing",
        message: "No API key configured for Gemini.",
      })
    ).toBe(true);
  });

  test("handles custom specialist agent CRUD, approval preview, and batch chunk reduction", async () => {
    const createAgRes = await callRoute("/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Compliance Sentinel",
        role: "SOC2 & GDPR Auditor",
        category: "Operations",
      }),
    });
    expect(createAgRes.status).toBe(201);
    const createdAg = (await createAgRes.json()) as { agent: { id: string; initials: string } };
    expect(createdAg.agent.id).toBe("compliance-sentinel");
    expect(createdAg.agent.initials).toBe("CS");

    const updateAgRes = await callRoute(`/agents/${createdAg.agent.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Enterprise Compliance Sentinel" }),
    });
    expect(updateAgRes.status).toBe(200);

    const subDisplay = resolveToolDisplay("compliance-sentinel", {}, [
      {
        id: "compliance-sentinel",
        name: "Enterprise Compliance Sentinel",
        initials: "ECS",
        color: "#2563EB",
      },
    ]);
    expect(subDisplay.icon).toBe("agent");
    expect(subDisplay.activeSentence).toBe("Delegating to Enterprise Compliance Sentinel");

    const delAgRes = await callRoute(`/agents/${createdAg.agent.id}`, {
      method: "DELETE",
    });
    expect(delAgRes.status).toBe(200);

    let draft = applyUiMessageChunk(null, { type: "start", messageId: "m-1" });
    draft = applyUiMessageChunk(draft, {
      type: "tool-input-available",
      toolCallId: "tc-b1",
      toolName: "bash",
      input: { command: "./deploy.sh" },
    });
    draft = applyUiMessageChunk(draft, {
      type: "tool-approval-request",
      toolCallId: "tc-b1",
      approvalId: "appr-1",
    });
    const approvals = getPendingApprovals([draft]);
    expect(approvals.length).toBe(1);
    expect(describeApproval(approvals[0]).eyebrow).toBe("Shell command");

    const batchChunks = batchResponseToChunks({
      session_id: "s-1",
      trace_id: "tr_99",
      data: { outputs: { messages: [{ id: "m_b1", role: "assistant", content: "Batch reply OK" }] } },
    });
    let batchMsg = null;
    for (const c of batchChunks) {
      batchMsg = applyUiMessageChunk(batchMsg, c);
    }
    expect(batchMsg.parts[0]?.text).toBe("Batch reply OK");
    expect(batchMsg.metadata.traceId).toBe("tr_99");
  });
});
