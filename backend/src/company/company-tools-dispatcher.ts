import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getAugmentedEnv } from "../runtime-env";
import {
  BlackboardArtifactSpec,
  BlackboardTaskStatusSpec,
  canonicalizeCompanyRole,
  isCompanyToolAllowedForRole,
  type CompanyDomainToolName,
} from "./company-tools-domain";
import { getLocalProxyBearerToken } from "./crbn-gateway-sync";
import { resolveAgentMetadata, type ResolvedAgentMeta } from "./templates";
import { validateCompanyDeliverable } from "./artifact-validator";

export interface DomainToolExecutionContext {
  rootAbs: string;
  projectName: string;
  actorAgentId: string;
  backendBaseUrl: string;
  checkWriteFileAllowed: (
    relPath: string,
    actorRole: string
  ) => Promise<{ allowed: boolean; absPath: string; reason?: string }>;
}

export interface DomainToolResult {
  ok: boolean;
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
  details?: Record<string, unknown>;
}

interface ResolvedCallerIdentity {
  canonicalRole: string;
  workflowId?: string;
  agentName?: string;
}

function okJson(payload: unknown, details?: Record<string, unknown>): DomainToolResult {
  const text =
    typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  return {
    ok: true,
    content: [{ type: "text", text }],
    ...(details ? { details } : {}),
  };
}

function failResult(message: string): DomainToolResult {
  return {
    ok: false,
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

function extractHttpErrorDetail(status: number, rawBody: string): string {
  const trimmed = rawBody.trim();
  if (!trimmed) return `HTTP ${status}`;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed.detail === "string" && parsed.detail.trim()) {
      return `HTTP ${status}: ${parsed.detail.trim()}`;
    }
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      const extra =
        typeof parsed.message === "string" ? `: ${parsed.message}` : "";
      return `HTTP ${status} (${parsed.error.trim()}${extra})`;
    }
  } catch {}
  return `HTTP ${status}: ${trimmed.slice(0, 600)}`;
}

async function resolveCallerIdentity(
  rootAbs: string,
  actorAgentId: string
): Promise<ResolvedCallerIdentity> {
  let companyAgents: Array<Partial<ResolvedAgentMeta>> | undefined;
  const sidecarPath = path.join(rootAbs, ".80degrees_company.json");
  if (fsSync.existsSync(sidecarPath)) {
    try {
      const parsed = JSON.parse(await fs.readFile(sidecarPath, "utf-8")) as {
        agents?: Array<Partial<ResolvedAgentMeta>>;
      };
      if (Array.isArray(parsed.agents)) {
        companyAgents = parsed.agents;
      }
    } catch {}
  }

  const meta = resolveAgentMetadata(actorAgentId, companyAgents);
  const canonicalRole = canonicalizeCompanyRole(meta?.id || actorAgentId);
  return {
    canonicalRole,
    workflowId: meta?.workflowId,
    agentName: meta?.name,
  };
}

function buildBackendHeaders(canonicalRole: string, extra?: Record<string, string>): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${getLocalProxyBearerToken()}`,
    "x-crbn-agent-role": canonicalRole,
    ...(extra || {}),
  };
}

async function readProductTruthFromWorkspace(rootAbs: string): Promise<Record<string, unknown> | null> {
  for (const rel of ["company/PRODUCT_TRUTH.json", "PRODUCT_TRUTH.json"]) {
    const full = path.join(rootAbs, rel);
    if (fsSync.existsSync(full)) {
      try {
        return JSON.parse(await fs.readFile(full, "utf-8")) as Record<string, unknown>;
      } catch {}
    }
  }
  return null;
}

/**
 * Executes structured, schema-validated CRBN company domain tools directly without
 * spawning `/bin/bash -c` or string-escaping JSON arguments.
 */
export class CompanyDomainToolDispatcher {
  constructor(private readonly ctx: DomainToolExecutionContext) {}

  async dispatch(
    tool: CompanyDomainToolName,
    input: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<DomainToolResult> {
    const caller = await resolveCallerIdentity(this.ctx.rootAbs, this.ctx.actorAgentId);

    if (!isCompanyToolAllowedForRole(tool, caller.canonicalRole)) {
      return failResult(
        `Permission denied: role '${caller.canonicalRole}' is not permitted to invoke '${tool}'.`
      );
    }

    switch (tool) {
      case "blackboard":
        return await this.execBlackboard(input, caller);
      case "crbn_demo":
        return await this.execDemo(input, caller, signal);
      case "crbn_media":
        return await this.execMedia(input, caller, signal);
      case "crbn_research":
        return await this.execResearch(input, caller, signal);
      case "crbn_leads":
        return await this.execLeads(input, caller);
      case "crbn_release":
        return await this.execRelease(caller);
      case "crbn_engineering":
        return await this.execEngineering(input, caller);
    }
  }

  private get projectApiBase(): string {
    const base = this.ctx.backendBaseUrl.replace(/\/+$/, "");
    return `${base}/api/projects/${encodeURIComponent(this.ctx.projectName)}/company`;
  }

  private async execBlackboard(
    input: Record<string, unknown>,
    caller: ResolvedCallerIdentity
  ): Promise<DomainToolResult> {
    const rawAction = typeof input.action === "string" ? input.action : "briefing";
    const action = rawAction.trim().toLowerCase().replace(/-/g, "_");
    const bbBase = `${this.projectApiBase}/blackboard`;
    const headers = buildBackendHeaders(caller.canonicalRole);

    const callBb = async (
      subPath: string,
      method = "GET",
      body?: unknown
    ): Promise<DomainToolResult> => {
      const res = await fetch(`${bbBase}${subPath}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(20_000),
      });
      const text = await res.text();
      if (!res.ok) {
        return failResult(`[blackboard] ${extractHttpErrorDetail(res.status, text)}`);
      }
      return okJson(text);
    };

    if (action === "briefing") {
      return await callBb("/briefing");
    }
    if (action === "agents") {
      const res = await fetch(`${bbBase}/briefing`, {
        headers,
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      if (!res.ok) return failResult(`[blackboard] ${extractHttpErrorDetail(res.status, text)}`);
      try {
        const parsed = JSON.parse(text) as { agents?: unknown };
        return okJson({ agents: parsed.agents ?? [] });
      } catch {
        return okJson(text);
      }
    }
    if (action === "tasks" || action === "task_list") {
      const qs =
        typeof input.status === "string" && input.status.trim()
          ? `?status=${encodeURIComponent(BlackboardTaskStatusSpec.normalize(input.status))}`
          : "";
      return await callBb(`/tasks${qs}`);
    }
    if (action === "task_create") {
      const title = typeof input.title === "string" ? input.title.trim() : "";
      if (!title) return failResult("[blackboard] task_create requires non-empty 'title'.");
      const priority =
        typeof input.priority === "string" && input.priority.trim()
          ? input.priority.trim().toLowerCase()
          : "medium";
      const deps = Array.isArray(input.dependencies)
        ? input.dependencies.map((d) => String(d).trim()).filter(Boolean)
        : typeof input.dependencies === "string"
        ? input.dependencies.split(",").map((s) => s.trim()).filter(Boolean)
        : [];
      const assignee =
        typeof input.assignee === "string" && input.assignee.trim()
          ? input.assignee.trim()
          : undefined;
      return await callBb("/tasks", "POST", {
        title,
        ...(typeof input.description === "string" && input.description.trim()
          ? { description: input.description.trim() }
          : {}),
        priority,
        dependencies: deps,
        ...(assignee ? { assignee } : {}),
      });
    }
    if (action === "task_update") {
      const taskId =
        (typeof input.taskId === "string" && input.taskId.trim()) ||
        (typeof input.task_id === "string" && input.task_id.trim()) ||
        "";
      if (!taskId) return failResult("[blackboard] task_update requires 'taskId'.");
      const status = BlackboardTaskStatusSpec.normalize(input.status);
      const commitHash =
        (typeof input.commitHash === "string" && input.commitHash.trim()) ||
        (typeof input.commit_hash === "string" && input.commit_hash.trim()) ||
        undefined;
      const assignee =
        typeof input.assignee === "string" && input.assignee.trim()
          ? input.assignee.trim()
          : undefined;
      return await callBb(`/tasks/${encodeURIComponent(taskId)}`, "PATCH", {
        status,
        ...(commitHash ? { commit_hash: commitHash } : {}),
        ...(assignee ? { assignee } : {}),
      });
    }
    if (action === "artifacts" || action === "artifact_list") {
      const qs =
        typeof input.type === "string" && input.type.trim()
          ? `?type=${encodeURIComponent(input.type.trim())}`
          : "";
      return await callBb(`/artifacts${qs}`);
    }
    if (action === "artifact_create") {
      const normalized = BlackboardArtifactSpec.normalize({
        type: input.type,
        title: input.title,
        data: input.data,
        agentRole: caller.canonicalRole,
        agentName: caller.agentName,
        agentId: caller.workflowId,
        taskId: input.taskId ?? input.task_id,
      });
      const artifactValidation = await validateCompanyDeliverable({
        projectPath: this.ctx.rootAbs,
        kind: normalized.type,
        title: normalized.title,
        payload: normalized.data,
      });
      if (!artifactValidation.valid) {
        return failResult(`[blackboard] ${artifactValidation.fixSummary}`);
      }
      return await callBb("/artifacts", "POST", normalized);
    }
    if (action === "approvals" || action === "approval_list") {
      const qs =
        typeof input.status === "string" && input.status.trim()
          ? `?status=${encodeURIComponent(input.status.trim())}`
          : "";
      return await callBb(`/approvals${qs}`);
    }
    if (action === "approval_request") {
      const actionType =
        (typeof input.actionType === "string" && input.actionType.trim()) ||
        (typeof input.action_type === "string" && input.action_type.trim()) ||
        "";
      if (!actionType) {
        return failResult("[blackboard] approval_request requires 'actionType'.");
      }
      const rawPayload =
        input.payload && typeof input.payload === "object" && !Array.isArray(input.payload)
          ? { ...(input.payload as Record<string, unknown>) }
          : {};
      if (typeof input.title === "string" && input.title.trim() && !rawPayload.title) {
        rawPayload.title = input.title.trim();
      }
      if (!rawPayload.agent_role) rawPayload.agent_role = caller.canonicalRole;
      if (caller.agentName && !rawPayload.agent_name) rawPayload.agent_name = caller.agentName;
      const approvalValidation = await validateCompanyDeliverable({
        projectPath: this.ctx.rootAbs,
        kind: actionType,
        title: typeof rawPayload.title === "string" ? rawPayload.title : undefined,
        payload: rawPayload,
      });
      if (!approvalValidation.valid) {
        return failResult(`[blackboard] ${approvalValidation.fixSummary}`);
      }

      const taskId =
        (typeof input.taskId === "string" && input.taskId.trim()) ||
        (typeof input.task_id === "string" && input.task_id.trim()) ||
        "";
      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

      return await callBb("/approvals", "POST", {
        action_type: actionType,
        payload: rawPayload,
        ...(caller.workflowId && uuidRe.test(caller.workflowId)
          ? { agent_id: caller.workflowId }
          : {}),
        ...(taskId && uuidRe.test(taskId) ? { task_id: taskId } : {}),
      });
    }
    if (action === "event_emit") {
      const topic = typeof input.topic === "string" ? input.topic.trim() : "";
      if (!topic) return failResult("[blackboard] event_emit requires 'topic'.");
      const payload =
        input.payload && typeof input.payload === "object" && !Array.isArray(input.payload)
          ? input.payload
          : {};
      const res = await fetch(`${this.projectApiBase}/events`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          topic,
          producer: caller.canonicalRole,
          payload,
          hop_count: typeof input.hopCount === "number" ? input.hopCount : 0,
          ...(typeof input.correlationId === "string" && input.correlationId.trim()
            ? { correlation_id: input.correlationId.trim() }
            : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (!res.ok) return failResult(`[blackboard] ${extractHttpErrorDetail(res.status, text)}`);
      return okJson(text);
    }

    return failResult(
      `[blackboard] Unknown action '${rawAction}'. Valid actions: briefing, agents, tasks, task_create, task_update, artifacts, artifact_create, approvals, approval_request, event_emit.`
    );
  }

  private async execDemo(
    input: Record<string, unknown>,
    caller: ResolvedCallerIdentity,
    signal?: AbortSignal
  ): Promise<DomainToolResult> {
    const rawOp = typeof input.op === "string" ? input.op.trim().toLowerCase() : "screenshot";
    const op = rawOp.replace(/_/g, "-");
    const route = typeof input.route === "string" && input.route.trim() ? input.route.trim() : "/";
    const aspect = typeof input.aspect === "string" && input.aspect.trim() ? input.aspect.trim() : "16:9";
    const baseUrl =
      typeof input.baseUrl === "string" && input.baseUrl.trim() ? input.baseUrl.trim() : undefined;
    if (op === "check-preview") {
      const truth = await readProductTruthFromWorkspace(this.ctx.rootAbs);
      const dep =
        truth?.deployment && typeof truth.deployment === "object"
          ? (truth.deployment as Record<string, unknown>)
          : null;
      return okJson({
        live_url: dep?.status === "live" ? dep.url : truth?.live_url ?? null,
        stage: truth?.stage ?? "unknown",
        screenshots: Array.isArray(truth?.screenshots) ? truth.screenshots : [],
      });
    }

    const headers = buildBackendHeaders(caller.canonicalRole);

    if (op === "inspect") {
      const inspectTimeout = AbortSignal.timeout(45_000);
      const inspectSig = signal
        ? AbortSignal.any([signal, inspectTimeout])
        : inspectTimeout;
      const res = await fetch(`${this.projectApiBase}/media/inspect`, {
        method: "POST",
        headers,
        body: JSON.stringify({ route, ...(baseUrl ? { baseUrl } : {}) }),
        signal: inspectSig,
      });
      const text = await res.text();
      if (!res.ok) {
        return failResult(`[crbn_demo inspect] ${extractHttpErrorDetail(res.status, text)}`);
      }
      return okJson(text);
    }

    if (op !== "screenshot" && op !== "record") {
      return failResult(
        `[crbn_demo] Unknown op '${rawOp}'. Valid ops: inspect, screenshot, record, check_preview.`
      );
    }

    const defaultExt = op === "screenshot" ? ".png" : ".mp4";
    const defaultPrefix = op === "screenshot" ? "screenshot-" : "demo-";
    const outRelPath = (
      typeof input.out === "string" && input.out.trim()
        ? input.out.trim()
        : `company/artifacts/growth/${defaultPrefix}${aspect.replace(":", "x")}${defaultExt}`
    ).replace(/^agent-files\/+/, "");

    const demoTimeout = AbortSignal.timeout(600_000);
    const demoSignal = signal ? AbortSignal.any([signal, demoTimeout]) : demoTimeout;

    const res = await fetch(`${this.projectApiBase}/media/demo`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        op,
        route,
        aspect,
        ...(baseUrl ? { baseUrl } : {}),
        hookText: typeof input.hook === "string" ? input.hook : "",
        ctaText: typeof input.cta === "string" ? input.cta : "",
        steps: Array.isArray(input.steps) ? input.steps : [],
        captions: Array.isArray(input.captions) ? input.captions : [],
        ...(typeof input.voiceover === "string" && input.voiceover.trim()
          ? { voiceoverRelPath: input.voiceover.trim().replace(/^agent-files\/+/, "") }
          : {}),
        outRelPath,
      }),
      signal: demoSignal,
    });
    const text = await res.text();
    if (!res.ok) {
      return failResult(`[crbn_demo ${op}] ${extractHttpErrorDetail(res.status, text)}`);
    }
    return okJson(text);
  }

  private async execMedia(
    input: Record<string, unknown>,
    caller: ResolvedCallerIdentity,
    signal?: AbortSignal
  ): Promise<DomainToolResult> {
    const rawOp = typeof input.op === "string" ? input.op.trim().toLowerCase() : "";
    const mode = rawOp.replace(/_/g, "-");
    const VALID_MEDIA_MODES: Record<string, true> = {
      models: true,
      card: true,
      carousel: true,
      compose: true,
      "ai-clip": true,
      tts: true,
      music: true,
      "bg-image": true,
    };
    if (!Object.hasOwn(VALID_MEDIA_MODES, mode)) {
      return failResult(
        `[crbn_media] Unknown op '${rawOp}'. Valid ops: models, ai_clip, compose, tts, music, card, carousel, bg_image.`
      );
    }

    const base = this.ctx.backendBaseUrl.replace(/\/+$/, "");
    const headers = buildBackendHeaders(caller.canonicalRole, {
      "x-crbn-project": this.ctx.projectName,
    });

    if (mode === "models") {
      const modelsTimeout = AbortSignal.timeout(15_000);
      const modelsSig = signal ? AbortSignal.any([signal, modelsTimeout]) : modelsTimeout;
      const res = await fetch(`${base}/api/media-proxy`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "models",
          projectName: this.ctx.projectName,
          agentId: caller.canonicalRole,
        }),
        signal: modelsSig,
      });
      const text = await res.text();
      if (!res.ok) {
        return failResult(`[crbn_media models] ${extractHttpErrorDetail(res.status, text)}`);
      }
      return okJson(text);
    }

    const rawSpec =
      input.spec && typeof input.spec === "object" && !Array.isArray(input.spec)
        ? { ...(input.spec as Record<string, unknown>) }
        : {};
    if (typeof input.prompt === "string" && input.prompt.trim()) rawSpec.prompt = input.prompt.trim();
    if (typeof input.progression === "string" && input.progression.trim()) {
      rawSpec.progression = input.progression.trim();
    }
    if (typeof input.text === "string" && input.text.trim()) rawSpec.text = input.text.trim();
    if (typeof input.voice === "string" && input.voice.trim()) rawSpec.voice = input.voice.trim();
    if (typeof input.aspect === "string" && input.aspect.trim()) rawSpec.aspect = input.aspect.trim();
    if (typeof input.model === "string" && input.model.trim()) rawSpec.model = input.model.trim();
    if (typeof input.duration === "number" && input.duration > 0) rawSpec.durationSec = input.duration;
    if (typeof input.image === "string" && input.image.trim()) {
      rawSpec.referenceImageRelPath = input.image.trim();
    }
    const spec = rawSpec;
    const defaultOut =
      mode === "carousel"
        ? "company/artifacts/growth/carousel"
        : mode === "tts"
        ? "company/artifacts/growth/voiceover.mp3"
        : mode === "music"
        ? "company/artifacts/growth/music.mp3"
        : mode === "ai-clip"
        ? "company/artifacts/growth/clips/ai-scene.mp4"
        : mode === "compose"
        ? "company/artifacts/growth/story-video.mp4"
        : mode === "bg-image"
        ? "company/artifacts/growth/bg.png"
        : "company/artifacts/growth/card.png";

    const canonicalOut = (
      typeof input.out === "string" && input.out.trim() ? input.out.trim() : defaultOut
    ).replace(/^agent-files\/+/, "");

    const isMediaProxy =
      mode === "tts" || mode === "bg-image" || mode === "ai-clip" || mode === "music";

    const endpoint = isMediaProxy
      ? `${base}/api/media-proxy`
      : `${this.projectApiBase}/media/render`;

    const payload = isMediaProxy
      ? {
          action: mode,
          projectName: this.ctx.projectName,
          agentId: caller.canonicalRole,
          outRelPath: canonicalOut,
          ...spec,
        }
      : mode === "compose"
      ? { mode: "compose", storySpec: spec, outRelPath: canonicalOut }
      : mode === "carousel"
      ? { mode: "carousel", carouselSpec: spec, outRelPath: canonicalOut }
      : { mode: "card", cardSpec: spec, outRelPath: canonicalOut };

    const mediaTimeout = AbortSignal.timeout(600_000);
    const mediaSignal = signal ? AbortSignal.any([signal, mediaTimeout]) : mediaTimeout;

    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: mediaSignal,
    });

    if (!res.ok) {
      const errText = await res.text();
      return failResult(`[crbn_media ${mode}] ${extractHttpErrorDetail(res.status, errText)}`);
    }

    if (isMediaProxy) {
      const writeGuard = await this.ctx.checkWriteFileAllowed(
        canonicalOut,
        caller.canonicalRole
      );
      if (!writeGuard.allowed) {
        return failResult(writeGuard.reason || `Write denied on '${canonicalOut}'.`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      await fs.mkdir(path.dirname(writeGuard.absPath), { recursive: true });
      await fs.writeFile(writeGuard.absPath, buf);
      return okJson({
        success: true,
        mode,
        path: canonicalOut,
        ...(res.headers.get("x-crbn-keyframe-path")
          ? { keyframePath: res.headers.get("x-crbn-keyframe-path") }
          : {}),
        ...(res.headers.get("x-crbn-media-model")
          ? { modelUsed: res.headers.get("x-crbn-media-model") }
          : {}),
        ...(res.headers.get("x-crbn-media-mode")
          ? { videoMode: res.headers.get("x-crbn-media-mode") }
          : {}),
        mimeType: res.headers.get("content-type") || "application/octet-stream",
        size: buf.byteLength,
      });
    }

    return okJson(await res.text());
  }

  private async execResearch(
    input: Record<string, unknown>,
    caller: ResolvedCallerIdentity,
    signal?: AbortSignal
  ): Promise<DomainToolResult> {
    const rawSource = typeof input.source === "string" ? input.source.trim().toLowerCase() : "hn";
    const source = rawSource.replace(/_/g, "-");
    const query = typeof input.query === "string" ? input.query.trim() : "";
    const url = typeof input.url === "string" ? input.url.trim() : undefined;
    const runId = typeof input.runId === "string" ? input.runId.trim() : undefined;
    const runA = typeof input.runA === "string" ? input.runA.trim() : undefined;
    const runB = typeof input.runB === "string" ? input.runB.trim() : undefined;
    const ids = Array.isArray(input.ids)
      ? input.ids.filter((x): x is string => typeof x === "string")
      : undefined;
    const platform = typeof input.platform === "string" ? input.platform.trim() : undefined;
    const sort =
      input.sort === "top" || input.sort === "newest" || input.sort === "longest_running"
        ? input.sort
        : undefined;
    const areas = Array.isArray(input.areas)
      ? input.areas.filter((x): x is string => typeof x === "string")
      : undefined;
    const handles =
      input.handles && typeof input.handles === "object" && !Array.isArray(input.handles)
        ? (input.handles as Record<string, string>)
        : undefined;
    const maxCredits =
      typeof input.maxCredits === "number" && input.maxCredits >= 0
        ? Math.floor(input.maxCredits)
        : undefined;
    const limit = typeof input.limit === "number" && input.limit > 0 ? Math.floor(input.limit) : 10;
    const minDaysActive =
      typeof input.minDaysActive === "number" && input.minDaysActive > 0
        ? Math.floor(input.minDaysActive)
        : 30;
    if (source === "seo-audit") {
      const truth = await readProductTruthFromWorkspace(this.ctx.rootAbs);
      if (truth) {
        const sdks =
          truth.installed_sdks && typeof truth.installed_sdks === "object"
            ? (truth.installed_sdks as Record<string, unknown>)
            : {};
        const checks = [
          { id: "og_tags", label: "Open Graph tags", passed: Boolean(sdks.has_og_tags) },
          { id: "llms_txt", label: "public/llms.txt", passed: Boolean(sdks.has_llms_txt) },
          { id: "sitemap_xml", label: "public/sitemap.xml", passed: Boolean(sdks.has_sitemap) },
          { id: "analytics", label: "Analytics SDK", passed: Boolean(sdks.analytics) },
          {
            id: "ad_pixels",
            label: "Conversion Ad Pixels",
            passed: Array.isArray(sdks.ad_pixels) && sdks.ad_pixels.length > 0,
          },
        ];
        const passed = checks.filter((c) => c.passed).length;
        return okJson({
          source: "seo-audit",
          stage: truth.stage,
          live_url: truth.live_url,
          score: Math.round((passed / checks.length) * 100),
          checks,
        });
      }
    }

    const researchTimeout = AbortSignal.timeout(300_000);
    const researchSignal = signal
      ? AbortSignal.any([signal, researchTimeout])
      : researchTimeout;

    const res = await fetch(`${this.projectApiBase}/research`, {
      method: "POST",
      headers: buildBackendHeaders(caller.canonicalRole),
      body: JSON.stringify({
        source,
        query,
        ...(url ? { url } : {}),
        ...(runId ? { runId } : {}),
        ...(runA ? { runA } : {}),
        ...(runB ? { runB } : {}),
        ...(ids ? { ids } : {}),
        ...(platform ? { platform } : {}),
        ...(sort ? { sort } : {}),
        ...(areas ? { areas } : {}),
        ...(handles ? { handles } : {}),
        ...(maxCredits !== undefined ? { maxCredits } : {}),
        limit,
        minDaysActive,
        includeComments: true,
      }),
      signal: researchSignal,
    });
    const text = await res.text();
    if (!res.ok) {
      return failResult(`[crbn_research ${source}] ${extractHttpErrorDetail(res.status, text)}`);
    }
    return okJson(text);
  }

  private async execLeads(
    input: Record<string, unknown>,
    caller: ResolvedCallerIdentity
  ): Promise<DomainToolResult> {
    const rawAction = typeof input.action === "string" ? input.action.trim().toLowerCase() : "list";
    const normAction = rawAction.replace(/_/g, "-");
    const action = normAction === "sync" ? "sync-crm" : normAction;
    const payload: Record<string, unknown> = { action };
    if (typeof input.query === "string" && input.query.trim()) payload.query = input.query.trim();
    if (typeof input.target === "string" && input.target.trim()) payload.target = input.target.trim();
    if (typeof input.stage === "string" && input.stage.trim()) payload.stage = input.stage.trim();
    if (typeof input.limit === "number" && Number.isFinite(input.limit)) payload.limit = input.limit;
    if (typeof input.minScore === "number" && Number.isFinite(input.minScore)) {
      payload.minScore = input.minScore;
    }
    if (input.provider === "hubspot" || input.provider === "attio") {
      payload.provider = input.provider;
    }
    if (input.lead && typeof input.lead === "object") payload.lead = input.lead;
    if (Array.isArray(input.leads)) payload.leads = input.leads;
    if (typeof input.email === "string" && input.email.trim()) payload.email = input.email.trim();
    if (typeof input.domain === "string" && input.domain.trim()) payload.domain = input.domain.trim();
    if (typeof input.reason === "string" && input.reason.trim()) payload.reason = input.reason.trim();
    const res = await fetch(`${this.projectApiBase}/leads`, {
      method: "POST",
      headers: buildBackendHeaders(caller.canonicalRole),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (!res.ok) {
      return failResult(`[crbn_leads ${action}] ${extractHttpErrorDetail(res.status, text)}`);
    }
    return okJson(text);
  }

  private async execRelease(caller: ResolvedCallerIdentity): Promise<DomainToolResult> {
    const truth = await readProductTruthFromWorkspace(this.ctx.rootAbs);
    const releaseState =
      truth?.release_state && typeof truth.release_state === "object"
        ? (truth.release_state as Record<string, unknown>)
        : null;

    let localTags: string[] = [];
    let unreleasedLog = "";
    if (fsSync.existsSync(path.join(this.ctx.rootAbs, ".git"))) {
      try {
        const tagProc = Bun.spawn(["git", "tag", "-l", "--sort=-creatordate"], {
          cwd: this.ctx.rootAbs,
          stdout: "pipe",
          stderr: "pipe",
          env: getAugmentedEnv({ GIT_TERMINAL_PROMPT: "0" }),
        });
        const tagOut = await new Response(tagProc.stdout).text();
        if ((await tagProc.exited) === 0) {
          localTags = tagOut
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 15);
        }

        const suggestedRange =
          typeof releaseState?.suggested_git_range === "string"
            ? releaseState.suggested_git_range
            : null;
        const logArgs =
          suggestedRange && suggestedRange !== "HEAD"
            ? ["log", "--stat", "--date=short", "--pretty=format:%h | %ad | %s%n%b", suggestedRange]
            : ["log", "-n", "20", "--stat", "--date=short", "--pretty=format:%h | %ad | %s%n%b"];
        const logProc = Bun.spawn(["git", ...logArgs], {
          cwd: this.ctx.rootAbs,
          stdout: "pipe",
          stderr: "pipe",
          env: getAugmentedEnv({ GIT_TERMINAL_PROMPT: "0" }),
        });
        const logOut = await new Response(logProc.stdout).text();
        if ((await logProc.exited) === 0) {
          unreleasedLog = logOut.trim().slice(0, 30_000);
        }
      } catch {}
    }

    let github: Record<string, unknown> = {
      connected: false,
      github_repo: null,
      github_url: null,
      latest_releases: [],
      recent_merged_prs: [],
    };
    try {
      const res = await fetch(`${this.projectApiBase}/releases`, {
        headers: buildBackendHeaders(caller.canonicalRole),
        signal: AbortSignal.timeout(6_000),
      });
      if (res.ok) {
        const data = (await res.json()) as { github?: Record<string, unknown> };
        if (data?.github) github = data.github;
      }
    } catch {}

    return okJson({
      release_state: releaseState,
      local_git_tags: localTags,
      github,
      unreleased_git_log: unreleasedLog,
    });
  }

  private async execEngineering(
    input: Record<string, unknown>,
    caller: ResolvedCallerIdentity
  ): Promise<DomainToolResult> {
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!prompt) {
      return failResult("[crbn_engineering] 'prompt' is required.");
    }
    const taskId =
      (typeof input.taskId === "string" && input.taskId.trim()) ||
      (typeof input.task_id === "string" && input.task_id.trim()) ||
      undefined;

    const res = await fetch(`${this.projectApiBase}/dispatch-engineering`, {
      method: "POST",
      headers: buildBackendHeaders(caller.canonicalRole),
      body: JSON.stringify({
        prompt,
        ...(taskId ? { taskId } : {}),
        requestedBy: caller.canonicalRole,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) {
      return failResult(`[crbn_engineering] ${extractHttpErrorDetail(res.status, text)}`);
    }
    return okJson(text);
  }
}
