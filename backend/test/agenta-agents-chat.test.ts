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
import { isProtectedWorkspaceRelPath } from "../src/company/local-workspace-executor";
import {
  appendFallbackInvokeTurn,
  mirrorProjectSessions,
  queryMirroredSessions,
  readMirroredSessionRecords,
} from "../src/company/company-sessions-store";
import {
  agentaSessionsApi,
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
import {
  answerLinkedPaths,
  drivePathFromToolPath,
  fileCandidate,
  isExternalHref,
  isProtocolRelativeHref,
  normalizeChatFilePath,
  renderChatMarkdownHtml,
} from "../../frontend/src/lib/agenta-chat-links.js";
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

  test("resolves chat file links, inline code file references, protocol-relative link gates, and turn timestamps/copyText", async () => {
    // 1. Protocol-relative host targets are blocked (#6666 parity)
    const blockedTargets = [
      "//evil.com/x",
      "..//evil.com/x",
      "a/..//evil.com/x",
      "//EVIL.com/x",
      "%2F%2Fevil.com",
      "%2f%2fevil.com",
      "\\\\evil.com",
      "/\\evil.com",
      "  //evil.com/x",
    ];
    for (const target of blockedTargets) {
      expect(isProtocolRelativeHref(target)).toBe(true);
    }

    // 2. External links and drive paths are distinguished accurately
    expect(isProtocolRelativeHref("https://example.com//deep/report.md")).toBe(false);
    expect(isExternalHref("https://example.com//deep/report.md")).toBe(true);
    expect(isProtocolRelativeHref("/agent-files/report.md")).toBe(false);
    expect(isExternalHref("/agent-files/report.md")).toBe(false);

    // 3. Tool path and percent-encoded drive href normalization
    expect(normalizeChatFilePath("/agent-files/my%20report.md")).toBe("agent-files/my report.md");
    expect(
      drivePathFromToolPath(
        "/var/lib/agenta/mounts/scope_123/mount_456-agent/02-specs/PRD.md"
      )
    ).toEqual({
      origin: "agent",
      path: "02-specs/PRD.md",
    });
    expect(
      normalizeChatFilePath(
        "/var/lib/agenta/mounts/scope_123/mount_456-agent/02-specs/PRD.md"
      )
    ).toBe("agent-files/02-specs/PRD.md");

    // 4. Inline code file candidate detection
    expect(fileCandidate("agent-files/COMPANY.md")).toBe("agent-files/COMPANY.md");
    expect(fileCandidate("agent-files/dashboards/growth.json")).toBe(
      "agent-files/dashboards/growth.json"
    );
    expect(fileCandidate("src/components/App.jsx")).toBe("src/components/App.jsx");
    expect(fileCandidate("console.log")).toBeNull();
    expect(fileCandidate("user.name")).toBeNull();
    expect(fileCandidate("3.14")).toBeNull();

    // 5. Answer-linked paths and buildTurnViewModels timestamp + copyText + writtenFiles
    const linked = answerLinkedPaths([
      "See [PRD](/agent-files/02-specs/PRD.md) and [External](https://example.com/doc.md) or [Blocked](//evil.com/bad.md).",
    ]);
    expect(linked).toEqual(["agent-files/02-specs/PRD.md"]);

    const turnId = "turn-ts-1";
    const turnsMap = new Map([
      [
        turnId,
        {
          id: turnId,
          turn_id: turnId,
          start_time: "2026-11-24T10:15:00.000Z",
          end_time: "2026-11-24T10:15:05.000Z",
        },
      ],
    ]);
    const vms = buildTurnViewModels(
      [
        {
          id: "u-ts-1",
          role: "user",
          parts: [{ type: "text", text: "Draft the PRD" }],
          metadata: { turnId },
        },
        {
          id: "a-ts-1",
          role: "assistant",
          parts: [
            {
              type: "tool-write_file",
              toolCallId: "tc-w1",
              toolName: "write_file",
              input: {
                file_path:
                  "/var/lib/agenta/mounts/s1/m1-agent/02-specs/PRD.md",
              },
              state: "output-available",
            },
            {
              type: "text",
              text: "I drafted the PRD and linked [Roadmap](/agent-files/02-specs/ROADMAP.md).",
            },
          ],
          metadata: { turnId },
        },
      ],
      { busy: false, turnsById: turnsMap }
    );

    expect(vms[0]?.createdAt).toBe("2026-11-24T10:15:00.000Z");
    expect(vms[0]?.copyText).toBe("Draft the PRD");
    expect(vms[1]?.createdAt).toBe("2026-11-24T10:15:00.000Z");
    expect(vms[1]?.copyText).toContain("I drafted the PRD");
    expect(vms[1]?.writtenFiles.map((f: { path: string }) => f.path)).toEqual([
      "agent-files/02-specs/PRD.md",
      "agent-files/02-specs/ROADMAP.md",
    ]);

    // 6. Verify getDepartmentArtifact resolves local mount / vault files when opened from chat
    const prdDir = path.join(tempDir, ".80degrees", "mounts", "product", "agent-files", "02-specs");
    await fs.mkdir(prdDir, { recursive: true });
    await fs.writeFile(path.join(prdDir, "PRD.md"), "# Product Spec\n\nShip v1.", "utf-8");

    const artRes = await companyService.getDepartmentArtifact(
      tempDir,
      "orbit-crm",
      "product",
      "agent-files/02-specs/PRD.md",
      undefined,
      "product"
    );
    expect(artRes.found).toBe(true);
    expect(artRes.content).toContain("# Product Spec");

    // 7. Verify MarkdownRenderer HTML output for external links, drive file links, inline code files, and blocked links
    const renderedHtml = renderChatMarkdownHtml(
      "Check [Report](/agent-files/my%20report.md), [Docs](https://example.com/docs), [Evil](//evil.com/x), and `agent-files/COMPANY.md`."
    );
    expect(renderedHtml).toContain('data-file-path="agent-files/my report.md"');
    expect(renderedHtml).toContain('href="https://example.com/docs"');
    expect(renderedHtml).toContain('target="_blank"');
    expect(renderedHtml).toContain('rel="noopener noreferrer"');
    expect(renderedHtml).toContain("[blocked]");
    expect(renderedHtml).not.toContain('href="//evil.com/x"');
    expect(renderedHtml).toContain('data-file-path="agent-files/COMPANY.md"');
  });

  test("mirrors Agenta sessions and transcripts locally, falls back offline, and sends nested query filters for turns/interactions", async () => {
    expect(isProtectedWorkspaceRelPath(".80degrees/company-sessions")).toBe(true);
    expect(isProtectedWorkspaceRelPath(".80degrees/company-sessions/index.json")).toBe(true);

    const wfCreative = "01a218f9-c70e-7283-a77e-4e302734abe6";
    const wfCopywriter = "2856f981-b69a-5459-bb65-fc9d34619488";
    const sidCreative = "39db71ff-6d78-4841-8f46-0bfe65b7a00c";
    const sidCopywriter = "f363fa38-9d7e-419c-b498-0fac4c8d1e5c";

    await mirrorProjectSessions(tempDir, [
      {
        session_id: sidCreative,
        name: "PulseBoard launch creative pack",
        agent_id: "creative",
        workflow_id: wfCreative,
        references: [{ id: wfCreative, key: "workflow" }],
        created_at: "2026-11-26T17:52:51.000Z",
        updated_at: "2026-11-26T17:58:52.000Z",
      },
      {
        session_id: sidCopywriter,
        name: "PulseBoard Launch Copy & Video Kit",
        agent_id: "copywriter",
        workflow_id: wfCopywriter,
        references: [{ id: wfCopywriter, key: "workflow" }],
        created_at: "2026-11-26T18:01:00.000Z",
        updated_at: "2026-11-26T18:05:00.000Z",
      },
    ]);
    await appendFallbackInvokeTurn({
      projectPath: tempDir,
      sessionId: sidCreative,
      agentId: "creative",
      workflowId: wfCreative,
      userText: "Create demo video",
      assistantText: "Demo video rendered.",
    });
    const scopedCreative = await queryMirroredSessions(tempDir, { workflowIds: [wfCreative] });
    expect(scopedCreative.length).toBe(1);
    expect(scopedCreative[0]?.session_id).toBe(sidCreative);
    expect(scopedCreative[0]?.record_count).toBe(2);

    const mirroredRecs = await readMirroredSessionRecords(tempDir, sidCreative);
    expect(mirroredRecs.records.length).toBe(2);

    // Offline route fallback when Agenta is disconnected (`!liveSessionsCtx`)
    const offlineQueryReq = new Request(
      "http://127.0.0.1:8000/api/projects/orbit-crm/company/sessions/query",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ turn_references: [{ id: wfCreative }], include_ended: true }),
      }
    );
    const offlineQueryRes = await handleAgentaCompanyRoute({
      req: offlineQueryReq,
      url: new URL(offlineQueryReq.url),
      projectManager: mockProjectManager,
      modelsService,
      corsHeaders,
    });
    expect(offlineQueryRes?.status).toBe(200);
    const offlineSessions = (await offlineQueryRes?.json()) as {
      source?: string;
      sessions?: Array<{ session_id: string; record_count?: number }>;
    };
    expect(offlineSessions.source).toBe("local_mirror");
    expect(offlineSessions.sessions?.map((s) => s.session_id)).toEqual([sidCreative]);
    expect(offlineSessions.sessions?.[0]?.record_count).toBe(2);

    const offlineRecordsReq = new Request(
      "http://127.0.0.1:8000/api/projects/orbit-crm/company/sessions/records/query",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sidCreative }),
      }
    );
    const offlineRecordsRes = await handleAgentaCompanyRoute({
      req: offlineRecordsReq,
      url: new URL(offlineRecordsReq.url),
      projectManager: mockProjectManager,
      modelsService,
      corsHeaders,
    });
    expect(offlineRecordsRes?.status).toBe(200);
    const offlineRecordsData = (await offlineRecordsRes?.json()) as {
      records?: Array<Record<string, unknown>>;
    };
    const rebuilt = transcriptToMessages(offlineRecordsData.records || []);
    expect(rebuilt.length).toBe(2);

    // Verify frontend agentaSessionsApi wire contracts
    const capturedCalls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      const parsedBody =
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      capturedCalls.push({ url: urlStr, body: parsedBody });
      if (urlStr.includes("/streams?session_id=")) {
        return Response.json({ stream: { session_id: sidCreative, flags: { is_running: false } } });
      }
      return Response.json({ sessions: [], turns: [], interactions: [] });
    }) as typeof fetch;
    try {
      await agentaSessionsApi.querySessions("orbit-crm", { workflowId: wfCreative });
      await agentaSessionsApi.queryTurns("orbit-crm", sidCreative);
      await agentaSessionsApi.queryInteractions("orbit-crm", sidCreative);
      const snap = await agentaSessionsApi.fetchSnapshot("orbit-crm", sidCreative);
      expect(snap?.session?.session_id).toBe(sidCreative);
    } finally {
      globalThis.fetch = origFetch;
    }

    expect(capturedCalls[0]?.body?.exclude).toBeUndefined();
    expect(capturedCalls[1]?.body).toEqual({ query: { session_id: sidCreative } });
    expect(capturedCalls[2]?.body).toEqual({ query: { session_id: sidCreative } });
  });
});
