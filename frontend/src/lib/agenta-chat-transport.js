import { API_BASE_URL } from '../config';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SendRefusedError extends Error {
  constructor(message, { status = 422, refusalCode = null, detail = null } = {}) {
    super(message);
    this.name = 'SendRefusedError';
    this.status = status;
    this.refusalCode = refusalCode;
    this.detail = detail;
  }
}

export function generateId(prefix = '') {
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return prefix ? `${prefix}${uuid}` : uuid;
}

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function isUsableSkill(entry) {
  if (!isPlainObject(entry)) return false;
  if ('@ag.embed' in entry) return true;
  return Boolean(
    typeof entry.name === 'string' &&
      entry.name.trim() &&
      typeof entry.body === 'string' &&
      entry.body.trim()
  );
}

export function pruneBlankEntries(config) {
  if (!isPlainObject(config)) return {};
  const clone = { ...config };
  const target = isPlainObject(clone.agent) ? { ...clone.agent } : clone;

  if (Array.isArray(target.mcps)) {
    target.mcps = target.mcps.filter(
      (m) => isPlainObject(m) && typeof m.name === 'string' && m.name.trim()
    );
  }
  if (Array.isArray(target.skills)) {
    target.skills = target.skills.filter(isUsableSkill);
  }
  if (Array.isArray(target.tools)) {
    target.tools = target.tools.filter((t) => isPlainObject(t));
  }

  if (isPlainObject(clone.agent)) {
    return { ...clone, agent: target };
  }
  return target;
}

function isAnswerPart(part) {
  if (!isPlainObject(part)) return false;
  if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
    return true;
  }
  if (part.type === 'file' && typeof part.url === 'string' && part.url) {
    return true;
  }
  if (typeof part.type === 'string' && part.type.startsWith('tool-')) {
    return true;
  }
  return false;
}

export function hasAnswer(message) {
  if (!isPlainObject(message)) return false;
  if (message.role === 'user') return true;
  if (Array.isArray(message.parts)) {
    return message.parts.some(isAnswerPart);
  }
  if (typeof message.content === 'string') {
    return message.content.trim().length > 0;
  }
  return false;
}

function normalizeOutboundModel(modelId, provider, namespace) {
  let cleanModel = typeof modelId === 'string' ? modelId.trim() : '';
  let cleanProv = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
  if (namespace === 'standard' || namespace === 'builtin') {
    if (cleanProv === 'google') cleanProv = 'gemini';
    if (cleanModel.startsWith('google/')) {
      cleanModel = `gemini/${cleanModel.slice('google/'.length)}`;
    }
    return { model: cleanModel, provider: cleanProv };
  }
  return { model: cleanModel, provider: cleanProv || 'openai' };
}

/**
 * Builds the Agenta `/invoke` request envelope (`buildAgentRequest` parity),
 * always supplying `Idempotency-Key` required by Agenta's queued/steered input admission.
 */
export function buildAgentRequest({
  projectName,
  agent,
  spec,
  sessionId,
  messages = [],
  onBusy = 'queue',
  steer = false,
  idempotencyKey = null,
  isFreshSession = false,
}) {
  const agentId = agent?.id || 'ops';
  const workflowId =
    typeof agent?.workflowId === 'string' && UUID_RE.test(agent.workflowId)
      ? agent.workflowId
      : typeof spec?.workflowId === 'string' && UUID_RE.test(spec.workflowId)
      ? spec.workflowId
      : null;

  const effectiveNamespace = spec?.namespace || spec?.llm?.connection?.namespace || null;
  const { model: normalizedModel, provider: normalizedProv } = normalizeOutboundModel(
    spec?.modelId || spec?.llm?.model,
    spec?.provider || spec?.llm?.provider,
    effectiveNamespace
  );
  const llmConfig = isPlainObject(spec?.llm)
    ? {
        ...spec.llm,
        ...(normalizedModel ? { model: normalizedModel } : {}),
        ...(normalizedProv ? { provider: normalizedProv } : {}),
      }
    : {
        model: normalizedModel || '',
        ...(normalizedProv ? { provider: normalizedProv } : {}),
        ...(spec?.mode === 'self_managed' || spec?.slug
          ? {
              connection: {
                mode: spec?.mode === 'self_managed' ? 'self_managed' : 'agenta',
                ...(spec?.slug ? { slug: spec.slug } : {}),
                ...(spec?.namespace ? { namespace: spec.namespace } : {}),
              },
            }
          : {}),
      };

  const parameters = pruneBlankEntries({
    agent: {
      llm: llmConfig,
      harness: { kind: spec?.harness || 'pi_core' },
      ...(typeof spec?.agentsMd === 'string' && spec.agentsMd.trim()
        ? { instructions: { agents_md: spec.agentsMd } }
        : {}),
      ...(Array.isArray(spec?.tools) ? { tools: spec.tools } : {}),
      ...(Array.isArray(spec?.mcpServers) ? { mcps: spec.mcpServers } : {}),
      ...(Array.isArray(spec?.skills) ? { skills: spec.skills } : {}),
      ...(isPlainObject(spec?.buildKit) ? { build_kit: spec.buildKit } : {}),
      ...(isPlainObject(spec?.runner)
        ? { runner: spec.runner }
        : typeof spec?.permissionPolicy === 'string' && spec.permissionPolicy.trim()
        ? {
            runner: {
              kind: 'sidecar',
              permissions: { default: spec.permissionPolicy },
            },
          }
        : {}),
      sandbox: {
        kind: spec?.sandboxKind || 'local',
        ...(Array.isArray(spec?.customSecrets) && spec.customSecrets.length > 0
          ? { credentials: spec.customSecrets }
          : {}),
      },
    },
  });

  // Agenta's WorkflowsService strictly accepts ONLY ONE reference family
  // (`application`, `workflow`, or `evaluator`). Passing both `application` and `workflow`
  // breaks queued/promoted continuation delivery (`Received: workflow, application`).
  const references = workflowId
    ? {
        application: { id: workflowId },
        ...(spec?.workflowVariantId ? { application_variant: { id: spec.workflowVariantId } } : {}),
        ...(spec?.workflowRevisionId ? { application_revision: { id: spec.workflowRevisionId } } : {}),
      }
    : { application: { slug: agentId } };
  const cleanHistory = messages.filter(hasAnswer);
  const lastMsg = cleanHistory[cleanHistory.length - 1];
  const outboundMessages =
    sessionId && !(isFreshSession && cleanHistory.length > 1) && lastMsg?.role === 'user'
      ? [lastMsg]
      : cleanHistory;
  const resolvedIdempotencyKey =
    (typeof idempotencyKey === 'string' && idempotencyKey.trim()) ||
    (typeof lastMsg?.id === 'string' && lastMsg.id.trim()) ||
    generateId('turn-');

  const qs = new URLSearchParams({ agent_id: agentId });
  if (workflowId) qs.set('application_id', workflowId);

  return {
    invocationUrl: `${API_BASE_URL}/api/projects/${encodeURIComponent(
      projectName
    )}/company/invoke?${qs.toString()}`,
    headers: {
      Accept: 'text/event-stream',
      'Content-Type': 'application/json',
      'x-ag-messages-format': 'vercel',
      'Idempotency-Key': resolvedIdempotencyKey,
    },
    requestBody: {
      session_id: sessionId,
      on_busy: steer ? 'steer' : onBusy,
      references,
      data: {
        inputs: {
          messages: outboundMessages,
        },
        parameters,
      },
    },
  };
}

/**
 * Extracts human-readable text and edit/remove flags from an Agenta `PendingSessionInput` row.
 * Mirrors `@agenta/chat/assets/pendingInputs.ts`.
 */
export function normalizePendingInputItem(raw) {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || !raw.id) return null;
  const state = typeof raw.state === 'string' ? raw.state : 'pending';
  if (state !== 'pending' && state !== 'promoted') return null;

  let text = typeof raw.text === 'string' ? raw.text : '';
  if (!text) {
    const contentRoot = isPlainObject(raw.content) ? raw.content : {};
    const dataObj = isPlainObject(contentRoot.data) ? contentRoot.data : contentRoot;
    const inputsObj = isPlainObject(dataObj.inputs) ? dataObj.inputs : dataObj;
    const msgs = Array.isArray(inputsObj.messages) ? inputsObj.messages : [];
    const userMsg =
      [...msgs].reverse().find((m) => isPlainObject(m) && m.role === 'user') ||
      msgs[msgs.length - 1];
    if (isPlainObject(userMsg)) {
      if (typeof userMsg.content === 'string') {
        text = userMsg.content;
      } else if (Array.isArray(userMsg.content)) {
        text = userMsg.content
          .filter((b) => isPlainObject(b) && b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('\n');
      } else if (Array.isArray(userMsg.parts)) {
        text = userMsg.parts
          .filter((p) => isPlainObject(p) && p.type === 'text' && typeof p.text === 'string')
          .map((p) => p.text)
          .join('\n');
      }
    }
  }

  const isPromoted = state === 'promoted';
  return {
    id: raw.id,
    text: text.trim(),
    state,
    position: typeof raw.position === 'number' ? raw.position : 0,
    policy: raw.policy === 'steer' ? 'steer' : 'queue',
    removable: !isPromoted,
    editable: !isPromoted,
    promotedExecutionId:
      typeof raw.promoted_execution_id === 'string' ? raw.promoted_execution_id : null,
  };
}

export function normalizePendingInputs(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map(normalizePendingInputItem)
    .filter(Boolean)
    .sort((a, b) => a.position - b.position);
}

/**
 * Normalizes a batch JSON response (`WorkflowBatchResponse`) into Vercel v6 UIMessage chunks.
 */
export function batchResponseToChunks(json) {
  const root = isPlainObject(json) ? json : {};
  const data = isPlainObject(root.data) ? root.data : {};
  const outputs = data.outputs ?? root.outputs ?? root;
  const sessionId = root.session_id;
  const traceId = root.trace_id ?? data.trace_id;

  let textContent = '';
  let messageId = `msg-batch-${generateId()}`;

  if (typeof outputs === 'string') {
    textContent = outputs;
  } else if (isPlainObject(outputs) && Array.isArray(outputs.messages)) {
    const chosen =
      [...outputs.messages].reverse().find((m) => m?.role === 'assistant') ||
      outputs.messages[outputs.messages.length - 1];
    if (chosen) {
      if (chosen.id) messageId = chosen.id;
      if (typeof chosen.content === 'string') {
        textContent = chosen.content;
      } else if (Array.isArray(chosen.parts)) {
        textContent = chosen.parts
          .filter((p) => p?.type === 'text' && typeof p.text === 'string')
          .map((p) => p.text)
          .join('\n');
      }
    }
  } else {
    textContent = JSON.stringify(outputs ?? '');
  }

  const chunks = [
    {
      type: 'start',
      messageId,
      ...(sessionId ? { messageMetadata: { sessionId } } : {}),
    },
    { type: 'start-step' },
  ];

  if (textContent) {
    chunks.push({ type: 'text-start', id: 'text-1' });
    chunks.push({ type: 'text-delta', id: 'text-1', delta: textContent });
    chunks.push({ type: 'text-end', id: 'text-1' });
  }

  chunks.push({ type: 'finish-step' });
  chunks.push({
    type: 'finish',
    finishReason: 'stop',
    ...(traceId ? { messageMetadata: { traceId } } : {}),
  });

  return chunks;
}

/**
 * Applies a single Vercel v6 UIMessageChunk onto a draft assistant UIMessage.
 */
export function applyUiMessageChunk(draft, chunk) {
  if (!isPlainObject(chunk)) return draft;
  const next = {
    id: draft?.id || `msg-${generateId()}`,
    role: 'assistant',
    parts: Array.isArray(draft?.parts) ? [...draft.parts] : [],
    metadata: isPlainObject(draft?.metadata) ? { ...draft.metadata } : {},
  };

  const t = chunk.type;

  if (t === 'start') {
    if (typeof chunk.messageId === 'string' && chunk.messageId) {
      next.id = chunk.messageId;
    }
    if (isPlainObject(chunk.messageMetadata)) {
      next.metadata = { ...next.metadata, ...chunk.messageMetadata };
    }
    return next;
  }

  if (t === 'message-metadata') {
    if (isPlainObject(chunk.messageMetadata)) {
      next.metadata = { ...next.metadata, ...chunk.messageMetadata };
    }
    return next;
  }

  if (t === 'text-start') {
    const id = chunk.id || `text-${next.parts.length + 1}`;
    next.parts.push({ type: 'text', id, text: '', state: 'streaming' });
    return next;
  }

  if (t === 'text-delta') {
    const delta = typeof chunk.delta === 'string' ? chunk.delta : '';
    const idx = next.parts.findLastIndex(
      (p) => p.type === 'text' && (!chunk.id || p.id === chunk.id)
    );
    if (idx >= 0) {
      next.parts[idx] = {
        ...next.parts[idx],
        text: (next.parts[idx].text || '') + delta,
        state: 'streaming',
      };
    } else {
      next.parts.push({
        type: 'text',
        id: chunk.id || 'text-1',
        text: delta,
        state: 'streaming',
      });
    }
    return next;
  }

  if (t === 'text-end') {
    const idx = next.parts.findLastIndex(
      (p) => p.type === 'text' && (!chunk.id || p.id === chunk.id)
    );
    if (idx >= 0) {
      next.parts[idx] = { ...next.parts[idx], state: 'done' };
    }
    return next;
  }

  if (t === 'reasoning-start') {
    const id = chunk.id || `reasoning-${next.parts.length + 1}`;
    next.parts.push({ type: 'reasoning', id, text: '', state: 'streaming' });
    return next;
  }

  if (t === 'reasoning-delta') {
    const delta = typeof chunk.delta === 'string' ? chunk.delta : '';
    const idx = next.parts.findLastIndex(
      (p) => p.type === 'reasoning' && (!chunk.id || p.id === chunk.id)
    );
    if (idx >= 0) {
      next.parts[idx] = {
        ...next.parts[idx],
        text: (next.parts[idx].text || '') + delta,
        state: 'streaming',
      };
    } else {
      next.parts.push({
        type: 'reasoning',
        id: chunk.id || 'reasoning-1',
        text: delta,
        state: 'streaming',
      });
    }
    return next;
  }

  if (t === 'reasoning-end') {
    const idx = next.parts.findLastIndex(
      (p) => p.type === 'reasoning' && (!chunk.id || p.id === chunk.id)
    );
    if (idx >= 0) {
      next.parts[idx] = { ...next.parts[idx], state: 'done' };
    }
    return next;
  }

  if (t === 'tool-input-start') {
    const toolCallId = chunk.toolCallId;
    const toolName = chunk.toolName || 'tool';
    if (!toolCallId) return next;
    const existingIdx = next.parts.findIndex((p) => p.toolCallId === toolCallId);
    if (existingIdx < 0) {
      next.parts.push({
        type: `tool-${toolName}`,
        toolCallId,
        toolName,
        state: 'input-streaming',
        input: {},
      });
    }
    return next;
  }

  if (t === 'tool-input-available') {
    const toolCallId = chunk.toolCallId;
    const toolName = chunk.toolName || 'tool';
    if (!toolCallId) return next;
    const existingIdx = next.parts.findIndex((p) => p.toolCallId === toolCallId);
    if (existingIdx >= 0) {
      const prev = next.parts[existingIdx];
      const keepState =
        prev.state === 'approval-requested' ||
        prev.state === 'output-available' ||
        prev.state === 'output-error' ||
        prev.state === 'output-denied'
          ? prev.state
          : 'input-available';
      next.parts[existingIdx] = {
        ...prev,
        type: `tool-${toolName}`,
        toolName,
        input: chunk.input ?? prev.input,
        state: keepState,
      };
    } else {
      next.parts.push({
        type: `tool-${toolName}`,
        toolCallId,
        toolName,
        input: chunk.input ?? {},
        state: 'input-available',
      });
    }
    return next;
  }

  if (t === 'tool-approval-request') {
    const { toolCallId, approvalId } = chunk;
    if (!toolCallId || !approvalId) return next;
    const idx = next.parts.findIndex((p) => p.toolCallId === toolCallId);
    if (idx >= 0) {
      next.parts[idx] = {
        ...next.parts[idx],
        state: 'approval-requested',
        approval: { id: approvalId },
      };
    } else {
      next.parts.push({
        type: 'tool-unknown',
        toolCallId,
        toolName: 'tool',
        state: 'approval-requested',
        input: {},
        approval: { id: approvalId },
      });
    }
    return next;
  }

  if (t === 'tool-output-available') {
    const { toolCallId, output } = chunk;
    if (!toolCallId) return next;
    const idx = next.parts.findIndex((p) => p.toolCallId === toolCallId);
    if (idx >= 0) {
      next.parts[idx] = {
        ...next.parts[idx],
        state: 'output-available',
        output,
      };
    }
    return next;
  }

  if (t === 'tool-output-error') {
    const { toolCallId, errorText } = chunk;
    if (!toolCallId) return next;
    const idx = next.parts.findIndex((p) => p.toolCallId === toolCallId);
    if (idx >= 0) {
      next.parts[idx] = {
        ...next.parts[idx],
        state: 'output-error',
        errorText: errorText || 'Tool execution failed',
      };
    }
    return next;
  }

  if (t === 'tool-output-denied') {
    const { toolCallId } = chunk;
    if (!toolCallId) return next;
    const idx = next.parts.findIndex((p) => p.toolCallId === toolCallId);
    if (idx >= 0) {
      next.parts[idx] = {
        ...next.parts[idx],
        state: 'output-denied',
      };
    }
    return next;
  }

  if (typeof t === 'string' && t.startsWith('data-')) {
    if (!chunk.transient) {
      next.parts.push({
        type: t,
        ...(chunk.id ? { id: chunk.id } : {}),
        data: chunk.data,
      });
    }
    if (t === 'data-agent-error' && isPlainObject(chunk.data)) {
      next.metadata = {
        ...next.metadata,
        runError: {
          code: chunk.data.code || 'runner_error',
          message: chunk.data.errorText || 'Agent run encountered an error.',
          detail: chunk.data.errorDetail || null,
        },
      };
    }
    return next;
  }

  if (t === 'error') {
    const msg = chunk.errorText || 'Agent run encountered an error.';
    if (!next.metadata.runError) {
      next.metadata = {
        ...next.metadata,
        runError: {
          code: 'runner_error',
          message: msg,
        },
      };
    }
    return next;
  }

  if (t === 'finish') {
    if (isPlainObject(chunk.messageMetadata)) {
      next.metadata = { ...next.metadata, ...chunk.messageMetadata };
    }
    if (chunk.finishReason) {
      next.metadata = { ...next.metadata, finishReason: chunk.finishReason };
    }
    next.parts = next.parts.map((p) =>
      p.state === 'streaming' ? { ...p, state: 'done' } : p
    );
    return next;
  }

  return next;
}

function parseInvokeRefusal(status, errBody) {
  const statusEnv = isPlainObject(errBody?.status) ? errBody.status : null;
  const detailEnv = isPlainObject(errBody?.detail) ? errBody.detail : null;
  const errorEnv = isPlainObject(errBody?.error) ? errBody.error : null;

  const code =
    (typeof statusEnv?.failure_code === 'string' && statusEnv.failure_code) ||
    (typeof detailEnv?.code === 'string' && detailEnv.code) ||
    (typeof errorEnv?.code === 'string' && errorEnv.code) ||
    (typeof statusEnv?.code === 'string' && statusEnv.code) ||
    null;

  const message =
    (typeof statusEnv?.message === 'string' && statusEnv.message.trim()) ||
    (typeof detailEnv?.message === 'string' && detailEnv.message.trim()) ||
    (typeof errorEnv?.message === 'string' && errorEnv.message.trim()) ||
    (typeof errBody?.detail === 'string' && errBody.detail.trim()) ||
    (status === 403
      ? 'You can view this chat, but you cannot send to it.'
      : `Agent invocation failed (HTTP ${status})`);

  return { code, message, detail: detailEnv || statusEnv || errBody };
}

/**
 * Executes an Agenta `/invoke` request with stream-to-batch negotiation (`AgentChatTransport` parity).
 */
export async function executeAgentaInvokeStream({
  invocationUrl,
  headers,
  requestBody,
  signal,
  onChunk,
  onDataPart,
}) {
  let response = await fetch(invocationUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(requestBody),
    signal,
  });

  if (response.status === 406) {
    response = await fetch(invocationUrl, {
      method: 'POST',
      headers: {
        ...headers,
        Accept: 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal,
    });
  }

  if (response.status === 202) {
    const queuedData = await response.json().catch(() => ({}));
    return {
      admission: 'queued',
      queuedInput: queuedData.input || null,
      sessionId: queuedData.session_id || requestBody.session_id,
    };
  }

  if (!response.ok) {
    const errBody = await response.json().catch(async () => ({
      detail: await response.text().catch(() => `HTTP ${response.status}`),
    }));
    const parsed = parseInvokeRefusal(response.status, errBody);
    throw new SendRefusedError(parsed.message, {
      status: response.status,
      refusalCode: parsed.code,
      detail: parsed.detail,
    });
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const json = await response.json().catch(() => ({}));
    const chunks = batchResponseToChunks(json);
    for (const chunk of chunks) {
      if (typeof chunk.type === 'string' && chunk.type.startsWith('data-') && onDataPart) {
        onDataPart(chunk);
      }
      onChunk?.(chunk);
    }
    return { admission: 'completed' };
  }

  if (!response.body) {
    return { admission: 'completed' };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const processBlock = (rawBlock) => {
    const lines = rawBlock.split(/\r?\n/);
    const dataLines = [];
    for (const line of lines) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return false;
    const payload = dataLines.join('\n').trim();
    if (!payload || payload === '[DONE]') return payload === '[DONE]';
    try {
      const parsed = JSON.parse(payload);
      if (typeof parsed?.type === 'string' && parsed.type.startsWith('data-') && onDataPart) {
        onDataPart(parsed);
      }
      onChunk?.(parsed);
    } catch {}
    return false;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        if (processBlock(block)) {
          return { admission: 'completed' };
        }
      }
    }
    if (buffer.trim()) {
      processBlock(buffer);
    }
  } finally {
    reader.releaseLock();
  }

  return { admission: 'completed' };
}

/* ==========================================================================
   Agenta Durable Sessions REST & SSE Client
   ========================================================================== */

function sessionsBaseUrl(projectName) {
  return `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/sessions`;
}

export const agentaSessionsApi = {
  /**
   * Mirrors Agenta's `sessionListQueryOptions` (`@agenta/entities/session`):
   * - Scopes strictly by agent workflow UUID via `turn_references: [{ id: workflowId }]`
   *   (matches both `workflow` and `application` reference keys in Postgres GIN index).
   * - Includes ended (parked/completed) sessions (`include_ended: true`) so full history persists.
   * - Excludes automated trigger/cron runs (`exclude: { origins: ['trigger'] }`) by default.
   */
  async querySessions(
    projectName,
    {
      workflowId,
      includeEnded = true,
      includeArchived = false,
      excludeTriggerOrigin = false,
      expandLastMessage = true,
      search = '',
      limit = 60,
    } = {}
  ) {
    const payload = {
      ...(workflowId ? { turn_references: [{ id: workflowId }] } : {}),
      include_ended: includeEnded,
      include_archived: includeArchived,
      ...(excludeTriggerOrigin ? { exclude: { origins: ['trigger'] } } : {}),
      ...(expandLastMessage ? { expand: ['last_message'] } : {}),
      ...(search ? { search } : {}),
      windowing: { limit, order: 'descending' },
    };
    const res = await fetch(`${sessionsBaseUrl(projectName)}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    return Array.isArray(data?.sessions) ? data.sessions : [];
  },
  async fetchSnapshot(projectName, sessionId) {
    const encoded = encodeURIComponent(sessionId);
    // Canonical snapshot endpoint: returns `session`, `execution`, `execution_state`,
    // `pending: { inputs, interactions }`, and `read: { latest_sequence, history_complete }`.
    const res = await fetch(`${sessionsBaseUrl(projectName)}/${encoded}`).catch(() => null);
    if (res?.ok) {
      const data = await res.json().catch(() => null);
      if (
        isPlainObject(data) &&
        (data.session !== undefined ||
          data.stream !== undefined ||
          data.execution_state !== undefined ||
          data.read !== undefined)
      ) {
        return {
          ...data,
          session: data.session || data.stream || null,
        };
      }
    }
    const streamRes = await fetch(
      `${sessionsBaseUrl(projectName)}/streams?session_id=${encoded}`
    ).catch(() => null);
    if (!streamRes?.ok) return null;
    const fallbackData = await streamRes.json().catch(() => null);
    return fallbackData
      ? { ...fallbackData, session: fallbackData.stream || fallbackData.session || null }
      : null;
  },

  async queryRecords(projectName, sessionId, { throughSequence = null } = {}) {
    const body =
      typeof throughSequence === 'number' && throughSequence > 0
        ? {
            session_id: sessionId,
            windowing: { offset: 0, limit: 200, through_sequence: throughSequence },
          }
        : { session_id: sessionId };
    const res = await fetch(`${sessionsBaseUrl(projectName)}/records/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return { records: [], watermark: 0, recordsIncomplete: false };
    const data = await res.json().catch(() => null);
    let allRecords = Array.isArray(data?.records) ? [...data.records] : [];
    let nextWindowing = data?.windowing;
    // Paginate remaining pages if bounded windowing was requested (>200 records)
    while (
      nextWindowing &&
      typeof nextWindowing.offset === 'number' &&
      nextWindowing.offset > 0
    ) {
      const pageRes = await fetch(`${sessionsBaseUrl(projectName)}/records/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId,
          windowing: {
            offset: nextWindowing.offset,
            limit: nextWindowing.limit || 200,
            ...(typeof nextWindowing.through_sequence === 'number'
              ? { through_sequence: nextWindowing.through_sequence }
              : {}),
          },
        }),
      });
      if (!pageRes.ok) break;
      const pageData = await pageRes.json().catch(() => null);
      const more = Array.isArray(pageData?.records) ? pageData.records : [];
      if (more.length === 0) break;
      allRecords = allRecords.concat(more);
      nextWindowing = pageData?.windowing || null;
    }
    let maxSeq = typeof data?.watermark === 'number' ? data.watermark : 0;
    for (const r of allRecords) {
      if (typeof r?.sequence === 'number' && r.sequence > maxSeq) {
        maxSeq = r.sequence;
      }
    }
    return {
      records: allRecords,
      watermark: maxSeq,
      recordsIncomplete: data?.records_incomplete === true,
    };
  },

  async queryTurns(projectName, sessionId) {
    const res = await fetch(`${sessionsBaseUrl(projectName)}/turns/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: { session_id: sessionId } }),
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    return Array.isArray(data?.turns) ? data.turns : [];
  },

  async queryInteractions(projectName, sessionId) {
    const res = await fetch(`${sessionsBaseUrl(projectName)}/interactions/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: { session_id: sessionId } }),
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    return Array.isArray(data?.interactions) ? data.interactions : [];
  },

  async respondInteraction(
    projectName,
    {
      sessionId,
      interactionId,
      toolCallId,
      approved,
      message,
      resolution,
      answers,
      expectedExecutionId,
      idempotencyKey,
    }
  ) {
    const hasBatchAnswers = Array.isArray(answers) && answers.length > 0;
    const answerPayload = hasBatchAnswers
      ? undefined
      : resolution !== undefined
      ? resolution
      : {
          approved: Boolean(approved),
          ...(toolCallId ? { tool_call_id: toolCallId } : {}),
          ...(message ? { message } : {}),
        };
    const computeDeterministicSuffix = (val) => {
      if (!val) return '';
      const str = typeof val === 'string' ? val : JSON.stringify(val);
      let h = 2166136261;
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return `:${(h >>> 0).toString(36)}`;
    };
    const computedIdemKey =
      (typeof idempotencyKey === 'string' && idempotencyKey.trim()) ||
      (hasBatchAnswers
        ? `batch-interactions:${interactionId}${computeDeterministicSuffix(answers)}`
        : resolution !== undefined
        ? `client-tool:${interactionId}${computeDeterministicSuffix(resolution)}`
        : `approval:${interactionId}:${approved ? 'approve' : 'deny'}${computeDeterministicSuffix(
            message
          )}`);

    const res = await fetch(
      `${sessionsBaseUrl(projectName)}/interactions/${encodeURIComponent(interactionId)}/respond`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': computedIdemKey,
        },
        body: JSON.stringify({
          session_id: sessionId,
          ...(hasBatchAnswers
            ? { answers }
            : {
                interaction_id: interactionId,
                answer: answerPayload,
              }),
          ...(expectedExecutionId ? { expected_execution_id: expectedExecutionId } : {}),
        }),
      }
    );
    const data = await res.json().catch(() => ({}));
    const rawCode = String(data?.code || data?.detail?.code || '').trim().toLowerCase();
    const rawMessage = String(
      data?.message ||
        data?.detail?.message ||
        (typeof data?.detail === 'string' ? data.detail : '') ||
        ''
    ).trim();
    const isIdempotentAlreadyResponded =
      res.status === 409 &&
      (rawCode === 'already_responded' ||
        rawCode === 'already_resolved' ||
        rawCode === 'interaction_already_responded' ||
        rawCode === 'interaction_already_resolved' ||
        /already\s+(responded|resolved|answered)/i.test(rawMessage));
    const ok = res.ok || isIdempotentAlreadyResponded;
    return {
      ok,
      status: res.status,
      data,
      alreadyResponded: isIdempotentAlreadyResponded,
      errorCode: !ok ? rawCode || null : null,
      errorMessage: !ok
        ? rawMessage || `Interaction response failed (HTTP ${res.status}).`
        : null,
    };
  },

  async cancelExecution(projectName, sessionId, expectedExecutionId) {
    const res = await fetch(
      `${sessionsBaseUrl(projectName)}/${encodeURIComponent(sessionId)}/cancel`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': generateId('cancel-'),
        },
        body: JSON.stringify({
          ...(expectedExecutionId ? { expected_execution_id: expectedExecutionId } : {}),
        }),
      }
    );
    if (!res.ok) return null;
    return res.json().catch(() => null);
  },

  async setSessionHeader(
    projectName,
    { sessionId, name, description, nameSource = 'manual', visibility }
  ) {
    const qs = new URLSearchParams({
      session_id: sessionId,
      ...(nameSource ? { name_source: nameSource } : {}),
      ...(visibility ? { visibility } : {}),
    });
    const body = {
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined ? { description } : {}),
    };
    const res = await fetch(`${sessionsBaseUrl(projectName)}/streams/header?${qs.toString()}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return data?.stream || null;
  },

  async archiveSession(projectName, sessionId, archived = true) {
    const endpoint = archived ? 'archive' : 'unarchive';
    const qs = new URLSearchParams({ session_id: sessionId });
    const res = await fetch(`${sessionsBaseUrl(projectName)}/${endpoint}?${qs.toString()}`, {
      method: 'POST',
      headers: {
        'Idempotency-Key': `${endpoint}:${sessionId}`,
      },
    });
    return res.ok;
  },
  async deleteSession(projectName, sessionId) {
    const res = await fetch(
      `${sessionsBaseUrl(projectName)}/?session_id=${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' }
    );
    return res.ok;
  },

  async updatePendingInput(projectName, sessionId, inputId, text) {
    const res = await fetch(
      `${sessionsBaseUrl(projectName)}/${encodeURIComponent(sessionId)}/inputs/${encodeURIComponent(
        inputId
      )}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      }
    );
    return res.ok;
  },

  async removePendingInput(projectName, sessionId, inputId) {
    const res = await fetch(
      `${sessionsBaseUrl(projectName)}/${encodeURIComponent(sessionId)}/inputs/${encodeURIComponent(
        inputId
      )}`,
      { method: 'DELETE' }
    );
    return res.ok;
  },

  async sendPendingInputNow(projectName, sessionId, inputId) {
    const res = await fetch(
      `${sessionsBaseUrl(projectName)}/${encodeURIComponent(sessionId)}/inputs/${encodeURIComponent(
        inputId
      )}/send-now`,
      {
        method: 'POST',
        headers: {
          'Idempotency-Key': `send-now:${inputId}`,
        },
      }
    );
    return res.ok;
  },

  async uploadAttachment(projectName, sessionId, file) {
    const form = new FormData();
    form.append('session_id', sessionId);
    form.append('file', file);
    form.append('filename', file.name || 'attachment');
    const res = await fetch(`${sessionsBaseUrl(projectName)}/attachments`, {
      method: 'POST',
      body: form,
    });
    if (!res.ok) {
      throw new Error(`Failed to upload ${file.name}`);
    }
    const data = await res.json();
    const att = data?.attachment || data;
    const attId = att?.attachment_id || att?.attachmentId || att?.id;
    let resolvedUrl = '';
    if (typeof att?.url === 'string' && att.url) {
      resolvedUrl = att.url.startsWith('http')
        ? att.url
        : `${API_BASE_URL}${att.url}`;
    } else if (attId && sessionId) {
      resolvedUrl = `${sessionsBaseUrl(projectName)}/attachments/${encodeURIComponent(
        attId
      )}/content?session_id=${encodeURIComponent(sessionId)}`;
    }
    return {
      attachmentId: attId,
      filename: att?.filename || file.name,
      mediaType: att?.media_type || file.type || 'application/octet-stream',
      size: att?.size ?? file.size,
      url: resolvedUrl,
    };
  },

  connectSessionWatch(projectName, sessionId, handlers = {}) {
    if (typeof fetch === 'undefined' || !projectName || !sessionId) {
      return { close: () => {} };
    }
    const url = `${sessionsBaseUrl(projectName)}/streams/watch?session_id=${encodeURIComponent(
      sessionId
    )}`;
    const safeParse = (raw) => {
      try {
        return JSON.parse(raw);
      } catch {
        return {};
      }
    };
    return openAuthenticatedEventStream(url, (eventType, rawData) => {
      if (eventType === 'ready') {
        handlers.onReady?.();
      } else if (eventType === 'records-changed' || eventType === 'records_changed') {
        handlers.onRecordsChanged?.(safeParse(rawData));
      } else if (eventType === 'interaction' || eventType === 'interaction_changed') {
        handlers.onInteractionChanged?.(safeParse(rawData));
      } else if (eventType === 'lifecycle') {
        const payload = safeParse(rawData);
        const isRunning = payload.state === 'running';
        handlers.onStreamChanged?.({
          ...payload,
          stream: payload.stream || { flags: { is_running: isRunning } },
        });
        if (payload.state === 'ended') {
          handlers.onRecordsChanged?.(payload);
          handlers.onTurnChanged?.(payload);
        }
      } else if (eventType === 'stream_changed') {
        handlers.onStreamChanged?.(safeParse(rawData));
      } else if (eventType === 'turn_changed') {
        handlers.onTurnChanged?.(safeParse(rawData));
      }
    });
  },
  connectSessionLiveEvents(projectName, sessionId, { after = 0, onReady, onFrame, onEvent, onRelayClose } = {}) {
    if (typeof fetch === 'undefined' || !projectName || !sessionId) {
      return { close: () => {} };
    }
    const safeAfter = Number.isFinite(after) && after >= 0 ? Math.floor(after) : 0;
    const url = `${sessionsBaseUrl(projectName)}/${encodeURIComponent(
      sessionId
    )}/events?after=${safeAfter}`;
    const safeParse = (raw) => {
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    };
    return openAuthenticatedEventStream(url, (eventType, rawData) => {
      if (eventType === 'ready') {
        onReady?.(safeParse(rawData) || {});
        return;
      }
      if (eventType === 'relay-close') {
        onRelayClose?.(safeParse(rawData) || {});
        return;
      }
      const parsed = safeParse(rawData);
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.kind === 'frame' && typeof parsed.type === 'string') {
        onFrame?.(parsed);
      } else if (parsed.kind === 'event' && typeof parsed.type === 'string') {
        onEvent?.(parsed);
      }
    });
  },

  connectProjectWatch(projectName, handlers = {}) {
    if (typeof fetch === 'undefined' || !projectName) {
      return { close: () => {} };
    }
    const url = `${sessionsBaseUrl(projectName)}/watch`;
    const watchedEvents = new Set([
      'session-changed',
      'workflow-changed',
      'stream_changed',
      'turn_changed',
      'records_changed',
      'records-changed',
      'lifecycle',
      'interaction',
      'session_deleted',
      'agent_changed',
      'blackboard_event',
    ]);
    return openAuthenticatedEventStream(url, (eventType, rawData) => {
      if (!watchedEvents.has(eventType)) return;
      try {
        handlers.onEvent?.(eventType, JSON.parse(rawData));
      } catch {
        handlers.onEvent?.(eventType, {});
      }
    });
  },
};

/**
 * Opens an SSE stream via `fetch()` so `app-auth.js` attaches `Authorization: Bearer`
 * and session credentials across cross-origin (`localhost:5173` -> `127.0.0.1:8000`)
 * and Electron `file://` contexts where native `EventSource` cannot send auth headers.
 */
function openAuthenticatedEventStream(url, onEvent) {
  let closed = false;
  let controller = null;
  let retryTimer = null;
  let retryDelayMs = 1000;

  const scheduleReconnect = () => {
    if (closed) return;
    const delay = retryDelayMs;
    retryDelayMs = Math.min(10000, retryDelayMs * 2);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, delay);
  };

  const connect = async () => {
    if (closed) return;
    controller = new AbortController();
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
        },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        if (res.status === 401 || res.status === 403) {
          return;
        }
        scheduleReconnect();
        return;
      }
      retryDelayMs = 1000;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = 'message';
      let dataLines = [];

      const dispatchBlock = () => {
        if (dataLines.length === 0) {
          currentEvent = 'message';
          return;
        }
        const payload = dataLines.join('\n');
        const evt = currentEvent || 'message';
        currentEvent = 'message';
        dataLines = [];
        try {
          onEvent(evt, payload);
        } catch {}
      };

      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line === '') {
            dispatchBlock();
          } else if (line.startsWith(':')) {
            continue;
          } else if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim() || 'message';
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      }
      dispatchBlock();
      scheduleReconnect();
    } catch {
      if (!closed) {
        scheduleReconnect();
      }
    }
  };

  void connect();

  return {
    close: () => {
      closed = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      try {
        controller?.abort();
      } catch {}
    },
  };
}
