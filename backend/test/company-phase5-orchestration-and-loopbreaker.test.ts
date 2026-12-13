import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CheckpointManager } from "../src/checkpoint-manager";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { listCompanyEvents, MAX_EVENT_HOP_COUNT } from "../src/company/company-events";
import {
  isCompanyTestIsolationEnabled,
  setCompanyTestIsolation,
} from "../src/company/company-runtime-config";
import { companyService } from "../src/company/company-service";
import { closeCompanyStateDb } from "../src/company/company-state-db";
import { LOCAL_ENGINEERING_UUID } from "../src/company/templates";

const PROJ_ID = "55555555-5555-4555-8555-555555555555";
const GROWTH_WF_ID = "22222222-2222-4222-8222-222222222222";
const QA_WF_ID = "33333333-3333-4333-8333-333333333333";
const OPS_WF_ID = "11111111-1111-4111-8111-111111111111";
const PRODUCT_WF_ID = "44444444-4444-4444-8444-444444444444";
const COPYWRITER_WF_ID = "66666666-6666-4666-8666-666666666666";
const CHANGELOG_WF_ID = "77777777-7777-4777-8777-777777777777";
const SALES_WF_ID = "88888888-8888-4888-8888-888888888888";

async function seedCompanyWorkspace(tempDir: string): Promise<void> {
  execSync("git init", { cwd: tempDir, stdio: "ignore" });
  execSync('git config user.email "test@80degrees.ai"', { cwd: tempDir, stdio: "ignore" });
  execSync('git config user.name "Test Runner"', { cwd: tempDir, stdio: "ignore" });
  await fs.writeFile(path.join(tempDir, "README.md"), "# Phase 5 App\n", "utf-8");
  execSync('git add -A && git commit -m "init"', { cwd: tempDir, stdio: "ignore" });

  await fs.writeFile(
    path.join(tempDir, ".80degrees_company.json"),
    JSON.stringify(
      {
        name: "Phase5Co",
        projectName: "phase5co",
        projectPath: tempDir,
        status: "active",
        seeded: true,
        autoTrigger: true,
        autoTriggerAgents: true,
        autoTriggerOnCommit: false,
        agentaProjectId: PROJ_ID,
        agentaWorkspaceId: "99999999-9999-4999-8999-999999999999",
        agentaUserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        agentaApiKey: "test-key",
        agentaUrl: `http://localhost/m/w/99999999-9999-4999-8999-999999999999/p/${PROJ_ID}/agents`,
        agents: [
          {
            id: "ops",
            name: "Chief of Staff",
            role: "Operations",
            initials: "CS",
            color: "#111",
            workflowId: OPS_WF_ID,
          },
          {
            id: "engineering",
            name: "Engineering",
            role: "CTO",
            initials: "EN",
            color: "#222",
            workflowId: LOCAL_ENGINEERING_UUID,
            isEngineering: true,
          },
          {
            id: "growth",
            name: "Growth",
            role: "GTM",
            initials: "GR",
            color: "#333",
            workflowId: GROWTH_WF_ID,
          },
          {
            id: "qa",
            name: "QA",
            role: "QA Lead",
            initials: "QA",
            color: "#444",
            workflowId: QA_WF_ID,
          },
          {
            id: "product",
            name: "Product",
            role: "PM",
            initials: "PM",
            color: "#555",
            workflowId: PRODUCT_WF_ID,
          },
          {
            id: "copywriter",
            name: "Copywriter",
            role: "Copy",
            initials: "CW",
            color: "#666",
            workflowId: COPYWRITER_WF_ID,
          },
          {
            id: "changelog",
            name: "Changelog",
            role: "Release Manager",
            initials: "RM",
            color: "#777",
            workflowId: CHANGELOG_WF_ID,
          },
          {
            id: "sales",
            name: "Sales",
            role: "SDR",
            initials: "SL",
            color: "#888",
            workflowId: SALES_WF_ID,
          },
        ],
      },
      null,
      2
    ),
    "utf-8"
  );
}

describe("Phase 5 — Orchestration, Engineering Handoff, Dedupe & Event Loop-Breaker", () => {
  let tempDir = "";
  let savedIsolation = true;
  const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
  const origDispatchTurn = agentaProvisioner.dispatchAgentTurn.bind(agentaProvisioner);
  const origFetchLiveAgents = agentaProvisioner.fetchLiveProjectAgents.bind(agentaProvisioner);

  beforeEach(async () => {
    savedIsolation = isCompanyTestIsolationEnabled();
    setCompanyTestIsolation(true);
    companyService.clearDispatchCooldowns();
    companyService.stopAllBlackboardWatches();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-phase5-"));
    await seedCompanyWorkspace(tempDir);
  });

  afterEach(async () => {
    companyService.stopAllBlackboardWatches();
    companyService.bindEngineeringDispatcher(undefined as any);
    companyService.bindUiBroadcaster(undefined as any);
    companyService.clearDispatchCooldowns();
    agentaProvisioner.callBlackboardApi = origCallBb;
    agentaProvisioner.dispatchAgentTurn = origDispatchTurn;
    agentaProvisioner.fetchLiveProjectAgents = origFetchLiveAgents;
    closeCompanyStateDb(tempDir);
    setCompanyTestIsolation(savedIsolation);
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("1. [Delegated by Chief of Staff · Blackboard Task #<uuid>] header is parsed by CheckpointManager and auto-closes the exact Kanban ticket", async () => {
    const engTaskId = "f8b31234-5678-4abc-9def-0123456789ab";
    const growthTaskId = "a9c41234-5678-4abc-9def-0123456789cd";

    let capturedEngineeringPrompt = "";
    companyService.bindEngineeringDispatcher(async ({ promptText }) => {
      capturedEngineeringPrompt = promptText;
      return { dispatched: true };
    });

    await companyService.dispatchTaskToEngineering({
      projectPath: tempDir,
      projectName: "phase5co",
      promptText: "Implement webhook signature verification",
      taskId: engTaskId,
      agentaProjectId: PROJ_ID,
    });
    expect(capturedEngineeringPrompt).toContain(
      `[Delegated by Chief of Staff · Blackboard Task #${engTaskId}]`
    );

    const tasksState = new Map<string, Record<string, unknown>>([
      [
        engTaskId,
        {
          id: engTaskId,
          project_id: PROJ_ID,
          // Deliberately use a completely different title on the board to prove UUID tag extraction (NOT title substring fallback!) matched it
          title: "Ticket #404 Internal Ref",
          status: "in_progress",
          assignee_agent_id: LOCAL_ENGINEERING_UUID,
          dependencies: [],
        },
      ],
      [
        growthTaskId,
        {
          id: growthTaskId,
          project_id: PROJ_ID,
          title: "Announce webhook security upgrade",
          status: "blocked",
          assignee_agent_id: GROWTH_WF_ID,
          dependencies: [engTaskId],
        },
      ],
    ]);

    const dispatchedCloudAgents: string[] = [];
    agentaProvisioner.fetchLiveProjectAgents = async () => null as any;
    agentaProvisioner.dispatchAgentTurn = async (_projId, targetAgent, promptText) => {
      dispatchedCloudAgents.push(`${targetAgent}:${promptText.slice(0, 40)}`);
      return { dispatched: true, agentId: targetAgent, sessionId: "sess_1", turnId: "turn_1" };
    };
    agentaProvisioner.callBlackboardApi = async (_projId, subPath, method = "GET", body) => {
      if (method === "GET" && subPath.startsWith("/tasks?status=")) {
        const wanted = decodeURIComponent(subPath.split("status=")[1] || "");
        return {
          status: 200,
          data: {
            tasks: [...tasksState.values()].filter((t) => t.status === wanted),
          },
        };
      }
      if (method === "POST" && subPath === "/artifacts") {
        return { status: 201, data: { artifact: { id: crypto.randomUUID(), ...(body as object) } } };
      }
      const patchMatch = method === "PATCH" ? subPath.match(/^\/tasks\/([^/?]+)/) : null;
      if (patchMatch) {
        const id = decodeURIComponent(patchMatch[1]!);
        const existing = tasksState.get(id);
        if (!existing) return { status: 404, data: { detail: "Not found" } };
        const updated = { ...existing, ...(body as Record<string, unknown>) };
        tasksState.set(id, updated);
        if (updated.status === "done") {
          for (const cand of tasksState.values()) {
            const deps = Array.isArray(cand.dependencies) ? cand.dependencies : [];
            if (cand.status === "blocked" && deps.includes(id)) {
              cand.status = "in_progress";
            }
          }
        }
        return { status: 200, data: { task: updated } };
      }
      return { status: 200, data: {} };
    };

    // Simulate Engineering modifying code and CheckpointManager committing with the delegated prompt
    await fs.writeFile(path.join(tempDir, "webhook.ts"), "export const ok = true;\n", "utf-8");
    const step = await CheckpointManager.createCheckpoint(tempDir, capturedEngineeringPrompt, null, {
      skipContextSync: true,
    });
    expect(step).not.toBeNull();
    // Commit summary must strip the bracketed [Delegated by Chief of Staff · Blackboard Task #<uuid>] prefix
    expect(step!.prompt.includes("Blackboard Task #")).toBe(false);

    // Wait briefly for fire-and-forget recordGitMilestoneOnBlackboard promise to settle
    for (let i = 0; i < 30 && tasksState.get(engTaskId)?.status !== "done"; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }

    expect(tasksState.get(engTaskId)?.status).toBe("done");
    expect(tasksState.get(engTaskId)?.commit_hash).toBe(step!.commit_hash);
    expect(tasksState.get(growthTaskId)?.status).toBe("in_progress");
    expect(dispatchedCloudAgents.some((entry) => entry.startsWith(`${GROWTH_WF_ID}:`))).toBe(true);
  });

  test("2. Bidirectional unblocking: Engineering task_completed wakes blocked specialists AND PRD completion wakes blocked Engineering", async () => {
    const engTask1 = "10000000-0000-4000-8000-000000000101";
    const qaTask1 = "10000000-0000-4000-8000-000000000102";
    const prdTask2 = "10000000-0000-4000-8000-000000000201";
    const engTask2 = "10000000-0000-4000-8000-000000000202";

    const tasksState = new Map<string, Record<string, unknown>>([
      [
        engTask1,
        {
          id: engTask1,
          title: "Build billing checkout endpoint",
          status: "in_progress",
          assignee_agent_id: LOCAL_ENGINEERING_UUID,
          dependencies: [],
        },
      ],
      [
        qaTask1,
        {
          id: qaTask1,
          title: "Verify billing checkout edge cases",
          status: "blocked",
          assignee_agent_id: QA_WF_ID,
          dependencies: [engTask1],
        },
      ],
      [
        prdTask2,
        {
          id: prdTask2,
          title: "Write SSO SAML PRD",
          status: "in_progress",
          assignee_agent_id: PRODUCT_WF_ID,
          dependencies: [],
        },
      ],
      [
        engTask2,
        {
          id: engTask2,
          title: "Implement SSO SAML callback route",
          description: "Follow company/artifacts/product/prd-sso.md",
          status: "blocked",
          assignee_agent_id: LOCAL_ENGINEERING_UUID,
          dependencies: [prdTask2],
        },
      ],
    ]);

    const cloudDispatches: string[] = [];
    const engDispatches: Array<{ taskId?: string; promptText: string }> = [];

    companyService.bindEngineeringDispatcher(async ({ taskId, promptText }) => {
      engDispatches.push({ taskId, promptText });
      return { dispatched: true };
    });
    agentaProvisioner.fetchLiveProjectAgents = async () => null as any;
    agentaProvisioner.dispatchAgentTurn = async (_projId, targetAgent) => {
      cloudDispatches.push(targetAgent);
      return { dispatched: true, agentId: targetAgent, sessionId: "s1", turnId: "t1" };
    };
    agentaProvisioner.callBlackboardApi = async (_projId, subPath, method = "GET", body) => {
      if (method === "GET" && subPath.startsWith("/tasks?status=")) {
        const wanted = decodeURIComponent(subPath.split("status=")[1] || "");
        return {
          status: 200,
          data: { tasks: [...tasksState.values()].filter((t) => t.status === wanted) },
        };
      }
      const patchMatch = method === "PATCH" ? subPath.match(/^\/tasks\/([^/?]+)/) : null;
      if (patchMatch) {
        const id = decodeURIComponent(patchMatch[1]!);
        const existing = tasksState.get(id);
        if (!existing) return { status: 404, data: { detail: "Not found" } };
        const updated = { ...existing, ...(body as Record<string, unknown>) };
        tasksState.set(id, updated);
        if (updated.status === "done") {
          for (const cand of tasksState.values()) {
            const deps = Array.isArray(cand.dependencies) ? cand.dependencies : [];
            if (cand.status === "blocked" && deps.includes(id)) {
              cand.status = "in_progress";
            }
          }
        }
        return { status: 200, data: { task: updated } };
      }
      return { status: 200, data: {} };
    };

    // Direction A: Engineering calls notifyChiefOfStaffFromEngineering(task_completed) -> wakes QA AND Chief of Staff
    const notifyRes = await companyService.notifyChiefOfStaffFromEngineering({
      projectPath: tempDir,
      projectName: "phase5co",
      event: "task_completed",
      summary: "Shipped Stripe checkout handler",
      taskId: engTask1,
    });
    expect(notifyRes.dispatched).toBe(true);
    expect(tasksState.get(engTask1)?.status).toBe("done");
    expect(tasksState.get(qaTask1)?.status).toBe("in_progress");
    expect(cloudDispatches).toContain(QA_WF_ID);
    expect(cloudDispatches).toContain("ops");

    // Direction B: Product marks PRD done via proxyBlackboardRequest -> wakes blocked local Engineering task!
    const prdPatchRes = await companyService.proxyBlackboardRequest(
      tempDir,
      `/tasks/${prdTask2}`,
      "PATCH",
      { status: "done" }
    );
    expect(prdPatchRes.status).toBe(200);
    expect(tasksState.get(engTask2)?.status).toBe("in_progress");
    expect(engDispatches.length).toBe(1);
    expect(engDispatches[0]?.taskId).toBe(engTask2);
    expect(engDispatches[0]?.promptText).toContain("Implement SSO SAML callback route");
  });

  test("3. Unified HTTP + SSE deduplication prevents double-dispatch AND recovers cleanly when Studio tab was initially closed", async () => {
    const taskHttpAndSse = "30000000-0000-4000-8000-000000000301";
    const taskClosedTab = "30000000-0000-4000-8000-000000000302";

    let studioTabOpen = true;
    const dispatchedTaskIds: string[] = [];
    companyService.bindEngineeringDispatcher(async ({ taskId }) => {
      if (!studioTabOpen) {
        return { dispatched: false, reason: "No active Studio WebSocket session" };
      }
      dispatchedTaskIds.push(taskId || "unknown");
      return { dispatched: true };
    });

    agentaProvisioner.fetchLiveProjectAgents = async () => null as any;
    agentaProvisioner.callBlackboardApi = async (_projId, subPath, method = "GET", body) => {
      if (method === "POST" && subPath === "/tasks") {
        return {
          status: 201,
          data: {
            task: {
              id: taskHttpAndSse,
              project_id: PROJ_ID,
              ...(body as Record<string, unknown>),
              assignee_agent_id: LOCAL_ENGINEERING_UUID,
              status: "in_progress",
            },
          },
        };
      }
      if (method === "PATCH") {
        return { status: 200, data: { task: { ...(body as object) } } };
      }
      return { status: 200, data: {} };
    };

    // Part A: Create Engineering task via HTTP proxy (dispatches once), then emit SSE task_created for the SAME task
    const createRes = await companyService.proxyBlackboardRequest(tempDir, "/tasks", "POST", {
      title: "Add rate limiting middleware",
      assignee: "engineering",
      status: "in_progress",
    });
    expect(createRes.status).toBe(201);
    expect(dispatchedTaskIds).toEqual([taskHttpAndSse]);

    // Now stream SSE events:
    //  1) Duplicate task_created for taskHttpAndSse -> MUST NOT dispatch a second time!
    //  2) task_created for taskClosedTab while studioTabOpen = false -> fails dispatch, MUST NOT blacklist!
    //  3) task_updated for taskClosedTab after studioTabOpen flips true -> MUST succeed!
    let sseController!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder();
    const sseStream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        sseController = ctrl;
      },
    });

    companyService.startBlackboardWatch(tempDir, "phase5co", {
      apiUrl: "http://127.0.0.1:59999/api",
      authHeader: "ApiKey test-key",
      projectId: PROJ_ID,
      maxReconnects: 0,
      fetchImpl: (async () =>
        new Response(sseStream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        })) as unknown as typeof fetch,
    });

    const emitSseEvent = (event: string, task: Record<string, unknown>) => {
      const frame = `data: ${JSON.stringify({
        type: "blackboard_event",
        entity: "task",
        event,
        data: task,
      })}\n\n`;
      sseController.enqueue(encoder.encode(frame));
    };

    // 1) Duplicate SSE event for already-dispatched HTTP task
    emitSseEvent("task_created", {
      id: taskHttpAndSse,
      title: "Add rate limiting middleware",
      assignee_agent_id: LOCAL_ENGINEERING_UUID,
      status: "in_progress",
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(dispatchedTaskIds).toEqual([taskHttpAndSse]);

    // 2) Studio tab closed when taskClosedTab arrives
    studioTabOpen = false;
    emitSseEvent("task_created", {
      id: taskClosedTab,
      title: "Fix dark-mode contrast on settings modal",
      assignee_agent_id: LOCAL_ENGINEERING_UUID,
      status: "backlog",
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(dispatchedTaskIds).toEqual([taskHttpAndSse]);

    // 3) User opens Studio tab; task_updated / retry arrives -> NOT blacklisted, dispatches cleanly!
    studioTabOpen = true;
    emitSseEvent("task_updated", {
      id: taskClosedTab,
      title: "Fix dark-mode contrast on settings modal",
      assignee_agent_id: LOCAL_ENGINEERING_UUID,
      status: "backlog",
    });
    for (let i = 0; i < 30 && !dispatchedTaskIds.includes(taskClosedTab); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(dispatchedTaskIds).toEqual([taskHttpAndSse, taskClosedTab]);

    try {
      sseController.close();
    } catch {}
    companyService.stopBlackboardWatch(tempDir);
  });

  test("4. Server-enforced event-bus loop breaker increments hop_count across artifact-triggered cascades and agent omissions, tripping dead-letter at hop 5", async () => {
    const deadLetterUiEvents: Array<Record<string, unknown>> = [];
    companyService.bindUiBroadcaster((ev) => {
      if (ev.type === "company_event_dead_letter") {
        deadLetterUiEvents.push(ev);
      }
    });

    agentaProvisioner.fetchLiveProjectAgents = async () => null as any;
    agentaProvisioner.callBlackboardApi = async (_projId, subPath, method = "GET", body) => {
      if (method === "POST" && subPath === "/artifacts") {
        return {
          status: 201,
          data: {
            artifact: {
              id: crypto.randomUUID(),
              ...(body as Record<string, unknown>),
            },
          },
        };
      }
      return { status: 200, data: {} };
    };

    // Simulate an autonomous ping-pong cascade where woken agents NEVER pass hop_count
    // (or pass hop_count: 0) AND bounce through Blackboard artifacts:
    //   Hop 0: release.shipped (root) -> wakes "growth" (nextHop = 1)
    //   Hop 1: growth publishes social_intel_report artifact (no hop_count!) -> emits warm_threads.detected (hop 1) -> wakes "sales" (nextHop = 2)
    //   Hop 2: sales calls emitProjectCompanyEvent(hop_count: 0!) -> server enforces hop 2! (margin.alert -> wakes "ops", nextHop = 3)
    //   Hop 3: ops publishes prd/spec artifact (no hop_count!) -> emits spec.approved (hop 3) -> wakes "ops" (nextHop = 4)
    //   Hop 4: ops publishes social_intel_report artifact -> emits warm_threads.detected (hop 4 == MAX_EVENT_HOP_COUNT) -> wakes "sales" (nextHop = 5)
    //   Hop 5: sales emits event (hop_count: 0!) -> server enforces hop 5 > MAX_EVENT_HOP_COUNT -> DEAD-LETTERED & HALTED!
    let totalDispatches = 0;
    let growthTriggeredOnce = false;
    agentaProvisioner.dispatchAgentTurn = async (_projId, targetAgent) => {
      totalDispatches++;
      // Hard safety ceiling so test itself could never hang even if loop-breaker were broken
      if (totalDispatches > 25) {
        throw new Error("Infinite event cascade escaped loop-breaker!");
      }
      if (targetAgent === "growth" && !growthTriggeredOnce) {
        growthTriggeredOnce = true;
        queueMicrotask(() => {
          void companyService.proxyBlackboardRequest(
            tempDir,
            "/artifacts",
            "POST",
            {
              type: "research",
              title: "Reddit Warm Threads",
              data: {
                artifact_kind: "social_intel_report",
                agent_role: "growth",
                warm_threads: [{ url: "https://reddit.com/r/saas/1" }],
              },
            },
            undefined,
            { actorRole: "growth" }
          );
        });
      }
      return { dispatched: true, agentId: targetAgent, sessionId: "s_loop", turnId: `t_${totalDispatches}` };
    };

    // Kick off Hop 0: release.shipped -> subscribers: ["qa", "changelog", "growth"]
    const hop0 = await companyService.emitProjectCompanyEvent(tempDir, "phase5co", {
      topic: "release.shipped",
      producer: "engineering",
      isRootTrigger: true,
      payload: { version: "v0.3.0" },
    });
    expect(hop0.hop_count).toBe(0);
    expect(hop0.status).toBe("delivered");

    // Wait for Growth's microtask artifact -> warm_threads.detected (Hop 1)
    for (let i = 0; i < 30; i++) {
      const log = await listCompanyEvents(tempDir, { topic: "warm_threads.detected" });
      if (log.events.length > 0) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    const afterHop1 = await listCompanyEvents(tempDir, { topic: "warm_threads.detected" });
    expect(afterHop1.events.length).toBe(1);
    const hop1 = afterHop1.events[0]!;
    expect(hop1.hop_count).toBe(1);
    expect(hop1.correlation_id).toBe(hop0.correlation_id);

    // Hop 2: "sales" (woken by warm_threads.detected at hop 1) tries to emit with hop_count: 0!
    const hop2 = await companyService.emitProjectCompanyEvent(tempDir, "phase5co", {
      topic: "margin.alert",
      producer: "sales",
      actorRole: "sales",
      hop_count: 0, // Adversarial reset attempt!
      payload: { margin: 38 },
    });
    expect(hop2.hop_count).toBe(2);
    expect(hop2.correlation_id).toBe(hop0.correlation_id);
    expect(hop2.status).toBe("delivered");

    // Hop 3: "ops" (woken by margin.alert at hop 2) publishes a spec artifact via Blackboard proxy (no hop_count!)
    const specArtRes = await companyService.proxyBlackboardRequest(
      tempDir,
      "/artifacts",
      "POST",
      {
        type: "generic",
        title: "Cost Guardrail Spec",
        data: {
          artifact_kind: "prd",
          agent_role: "ops",
          summary: "Cap daily token burn",
        },
      },
      undefined,
      { actorRole: "ops" }
    );
    expect(specArtRes.status).toBe(201);
    const specEvents = await listCompanyEvents(tempDir, { topic: "spec.approved" });
    expect(specEvents.events[0]?.hop_count).toBe(3);
    expect(specEvents.events[0]?.correlation_id).toBe(hop0.correlation_id);

    // Hop 4: "ops" (woken by spec.approved at hop 3) emits warm_threads.detected without hop_count -> hop 4 (at MAX_EVENT_HOP_COUNT)
    const hop4 = await companyService.emitProjectCompanyEvent(tempDir, "phase5co", {
      topic: "warm_threads.detected",
      producer: "ops",
      actorRole: "ops",
      payload: { threads: [] },
    });
    expect(hop4.hop_count).toBe(MAX_EVENT_HOP_COUNT);
    expect(hop4.status).toBe("delivered");

    const dispatchesBeforeBreach = totalDispatches;

    // Hop 5: "sales" (woken at hop 4 -> nextHop = 5) emits again with hop_count: 0 -> DEAD-LETTERED!
    const hop5 = await companyService.emitProjectCompanyEvent(tempDir, "phase5co", {
      topic: "margin.alert",
      producer: "sales",
      actorRole: "sales",
      hop_count: 0,
      payload: { loop: true },
    });
    expect(hop5.hop_count).toBe(MAX_EVENT_HOP_COUNT + 1);
    expect(hop5.correlation_id).toBe(hop0.correlation_id);
    expect(hop5.status).toBe("dead_lettered");
    expect(hop5.dead_letter_reason).toContain("Loop-breaker tripped");
    // Zero subscriber wakeups occurred on the dead-lettered event
    expect(totalDispatches).toBe(dispatchesBeforeBreach);
    expect(deadLetterUiEvents.length).toBe(1);

    const fullLog = await listCompanyEvents(tempDir, { limit: 20 });
    expect(fullLog.deadLetters.some((d) => d.id === hop5.id)).toBe(true);

    // Starting a fresh human interactive cloud chat turn clears that agent's event hop context back to 0
    await companyService.beginCloudAgentTurn(tempDir, "phase5co", "sales");
    const freshHumanTurnEvt = await companyService.emitProjectCompanyEvent(tempDir, "phase5co", {
      topic: "margin.alert",
      producer: "sales",
      actorRole: "sales",
      payload: { manual: true },
    });
    expect(freshHumanTurnEvt.hop_count).toBe(0);
    expect(freshHumanTurnEvt.status).toBe("delivered");
  });
});
