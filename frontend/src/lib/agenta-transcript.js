/**
 * Agenta Durable Transcript Replay, Turn View-Model & Activity Splitter.
 * Handles Agenta's canonical SessionRecord (`record_source`, `record_type`, `attributes`, `record_id`),
 * SessionInteraction (`id`, `token`, `data.request`, `data.resolution`), and SessionTurn (`turn_id`, `usage`).
 */

import { API_BASE_URL } from '../config';
import { answerLinkedPaths, normalizeChatFilePath } from './agenta-chat-links';
import {
  CLIENT_TOOL_NAMES,
  HOUSEKEEPING_TOOLS,
  canonicalToolName,
  resolveToolDisplay,
} from './agenta-tool-skin';
function isObj(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function unwrapMcpEnvelope(input) {
  if (!isObj(input) || !isObj(input.arguments)) return input;
  const envelopeKeys = new Set([
    'tool',
    'server',
    'name',
    'toolName',
    'serverName',
    'tool_name',
    'server_name',
  ]);
  const siblings = Object.keys(input).filter((k) => k !== 'arguments');
  if (
    siblings.length > 0 &&
    siblings.every((k) => envelopeKeys.has(k) && typeof input[k] === 'string')
  ) {
    return input.arguments;
  }
  return input;
}

function normalizeUsageObject(raw) {
  if (!isObj(raw)) return null;
  const input = Number(raw.input ?? raw.input_tokens ?? raw.inputTokens ?? 0) || 0;
  const output = Number(raw.output ?? raw.output_tokens ?? raw.outputTokens ?? 0) || 0;
  const total = Number(raw.total ?? raw.total_tokens ?? raw.totalTokens ?? input + output) || 0;
  const cost = Number(isObj(raw.cost) ? raw.cost.total : raw.cost ?? 0) || 0;
  if (input === 0 && output === 0 && total === 0 && cost === 0) return null;
  return { input, output, total, cost };
}

function buildAttachmentUrl(att, sessionId, projectName) {
  if (typeof att.url === 'string' && att.url) {
    return att.url.startsWith('/') ? `${API_BASE_URL}${att.url}` : att.url;
  }
  const attId = att.attachmentId || att.attachment_id;
  if (!attId || !sessionId) return '';
  if (projectName) {
    return `${API_BASE_URL}/api/projects/${encodeURIComponent(
      projectName
    )}/company/sessions/attachments/${encodeURIComponent(
      attId
    )}/content?session_id=${encodeURIComponent(sessionId)}`;
  }
  return `/api/sessions/attachments/${encodeURIComponent(
    attId
  )}/content?session_id=${encodeURIComponent(sessionId)}`;
}

/**
 * Reconstructs `UIMessage[]` from durable `SessionRecord[]` and `SessionInteraction[]`.
 */
export function transcriptToMessages(records = [], interactions = [], options = {}) {
  if (!Array.isArray(records) || records.length === 0) return [];
  const projectName = options?.projectName || '';

  const interactionById = new Map();
  const interactionByToolCallId = new Map();
  if (Array.isArray(interactions)) {
    for (const row of interactions) {
      if (!isObj(row)) continue;
      if (row.id) interactionById.set(row.id, row);
      if (row.token) interactionById.set(row.token, row);
      const reqToolCallId = row.data?.request?.tool_call_id || row.tool_call_id;
      if (reqToolCallId) interactionByToolCallId.set(reqToolCallId, row);
    }
  }

  const isSettledStatus = (status) =>
    status === 'responded' || status === 'resolved' || status === 'completed';
  const getRowResolution = (row) =>
    (isObj(row?.data?.resolution) ? row.data.resolution : null) ||
    (isObj(row?.resolution) ? row.resolution : null);

  const messages = [];
  let currentAssistant = null;
  let toolIndex = new Map();
  const pendingResults = new Map();
  const interactiveCalls = new Set();
  const textParts = new Map();
  const reasoningParts = new Map();

  const flushAssistant = () => {
    if (!currentAssistant) return;
    messages.push(currentAssistant);
    currentAssistant = null;
    toolIndex = new Map();
    pendingResults.clear();
    interactiveCalls.clear();
    textParts.clear();
    reasoningParts.clear();
  };

  const ensureAssistant = (row, rowId, rowTime, traceId) => {
    if (!currentAssistant) {
      currentAssistant = {
        id: `msg-rec-${row.turn_id || rowId}`,
        role: 'assistant',
        parts: [],
        metadata: {
          ...(row.turn_id ? { turnId: row.turn_id } : {}),
          ...(traceId ? { traceId } : {}),
          ...(rowTime ? { createdAt: rowTime } : {}),
        },
      };
      toolIndex = new Map();
    } else {
      if (row.turn_id) currentAssistant.metadata.turnId = row.turn_id;
      if (traceId) currentAssistant.metadata.traceId = traceId;
      if (rowTime && !currentAssistant.metadata.createdAt) {
        currentAssistant.metadata.createdAt = rowTime;
      }
    }
    return currentAssistant;
  };

  const applyResultPayload = (part, data) => {
    if (data.denied) {
      part.state = 'output-denied';
    } else if (data.isError) {
      part.state = 'output-error';
      part.errorText =
        typeof data.output === 'string'
          ? data.output
          : JSON.stringify(data.output ?? 'Tool error');
    } else {
      part.state = 'output-available';
      part.output = data.data !== undefined ? data.data : data.output;
    }
  };

  for (const row of records) {
    if (!isObj(row)) continue;
    const rowId = row.record_id || row.id || `seq-${row.sequence ?? messages.length}`;
    const data = isObj(row.attributes)
      ? row.attributes
      : isObj(row.payload)
      ? row.payload
      : isObj(row.data)
      ? row.data
      : {};
    const eventType = row.record_type || row.session_update || data.type || row.type;
    const isUserRow = row.record_source === 'user' || row.sender === 'user';
    const rowTime =
      row.timestamp || row.created_at || data.timestamp || data.created_at || null;
    const traceId = row.trace_id || data.traceId || data.trace_id || null;
    if (isUserRow && eventType === 'message') {
      flushAssistant();
      const parts = [];
      if (Array.isArray(data.attachments)) {
        for (const att of data.attachments) {
          if (!isObj(att)) continue;
          const attUrl = buildAttachmentUrl(att, row.session_id, projectName);
          if (attUrl) {
            parts.push({
              type: 'file',
              url: attUrl,
              filename: att.filename || 'attachment',
              mediaType: att.mediaType || att.media_type || 'application/octet-stream',
            });
          }
        }
      }
      if (typeof data.text === 'string' && data.text) {
        parts.push({ type: 'text', text: data.text });
      }
      messages.push({
        id: `msg-user-${rowId}`,
        role: 'user',
        parts,
        metadata: {
          ...(row.turn_id ? { turnId: row.turn_id } : {}),
          ...(rowTime ? { createdAt: rowTime } : {}),
        },
      });
      continue;
    }

    const draft = ensureAssistant(row, rowId, rowTime, traceId);

    if (eventType === 'thought_start') {
      const p = { type: 'reasoning', text: '', state: 'done' };
      draft.parts.push(p);
      if (data.id) reasoningParts.set(String(data.id), p);
      continue;
    }
    if (eventType === 'thought_delta') {
      const p = data.id ? reasoningParts.get(String(data.id)) : null;
      if (p && typeof data.delta === 'string') p.text += data.delta;
      continue;
    }
    if (eventType === 'thought') {
      if (typeof data.text === 'string' && data.text.trim()) {
        draft.parts.push({
          type: 'reasoning',
          text: data.text,
          state: 'done',
        });
      }
      continue;
    }

    if (eventType === 'message_start') {
      const p = { type: 'text', text: '', state: 'done' };
      draft.parts.push(p);
      if (data.id) textParts.set(String(data.id), p);
      continue;
    }
    if (eventType === 'message_delta') {
      const p = data.id ? textParts.get(String(data.id)) : null;
      if (p && typeof data.delta === 'string') p.text += data.delta;
      continue;
    }
    if (eventType === 'message') {
      if (typeof data.text === 'string' && data.text.trim()) {
        draft.parts.push({
          type: 'text',
          text: data.text,
          state: 'done',
        });
      }
      continue;
    }

    if (eventType === 'tool_call') {
      const toolCallId = data.id || data.toolCallId || `tc-${rowId}`;
      const toolName = data.name || data.toolName || 'tool';
      const cleanInput = unwrapMcpEnvelope(data.rawInput ?? data.input ?? {});

      const existing = toolIndex.get(toolCallId);
      if (existing) {
        existing.toolName = toolName;
        existing.type = `tool-${toolName}`;
        existing.input = cleanInput;
      } else {
        const part = {
          type: `tool-${toolName}`,
          toolCallId,
          toolName,
          input: cleanInput,
          state: 'input-available',
        };
        draft.parts.push(part);
        toolIndex.set(toolCallId, part);
        const earlyResult = pendingResults.get(toolCallId);
        if (earlyResult) {
          pendingResults.delete(toolCallId);
          applyResultPayload(part, earlyResult);
        }
      }
      continue;
    }

    if (eventType === 'interaction_request') {
      const kind = data.kind;
      const payload = isObj(data.payload) ? data.payload : {};
      const interactionToken = data.id;
      const tc = isObj(payload.toolCall) ? payload.toolCall : {};
      const resolvedTcId = payload.toolCallId || tc.id || tc.toolCallId || interactionToken;
      const savedInteraction =
        (interactionToken && interactionById.get(interactionToken)) ||
        (resolvedTcId && interactionByToolCallId.get(resolvedTcId));
      const savedRes = getRowResolution(savedInteraction);
      const effectiveInteractionId = savedInteraction?.id || interactionToken;

      if (kind === 'user_approval') {
        const toolCallId = resolvedTcId;
        const toolName = tc.resolvedName || tc.name || tc.title || 'tool';
        if (toolCallId) {
          interactiveCalls.add(toolCallId);
          let part = toolIndex.get(toolCallId);
          if (!part) {
            part = {
              type: `tool-${toolName}`,
              toolCallId,
              toolName,
              input: unwrapMcpEnvelope(tc.rawInput ?? tc.input ?? {}),
              state: 'approval-requested',
            };
            draft.parts.push(part);
            toolIndex.set(toolCallId, part);
          } else {
            part.toolName = toolName;
            part.type = `tool-${toolName}`;
          }
          part.approval = { id: effectiveInteractionId || `appr-${toolCallId}` };
          if (payload.manifest !== undefined) {
            draft.parts.push({
              type: 'data-approval-manifest',
              id: toolCallId,
              data: {
                toolCallId,
                approvalId: effectiveInteractionId || `appr-${toolCallId}`,
                manifest: payload.manifest,
              },
            });
          }
          if (isSettledStatus(savedInteraction?.status)) {
            part.state =
              savedRes?.approved === false || savedRes?.verdict === 'denied'
                ? 'output-denied'
                : 'approval-responded';
          } else if (savedInteraction?.status === 'cancelled') {
            part.state = 'output-denied';
          } else {
            part.state = 'approval-requested';
          }
        }
      } else if (kind === 'client_tool') {
        const toolCallId = resolvedTcId;
        const toolName = payload.toolName || tc.name || tc.title || 'request_input';
        if (toolCallId) {
          interactiveCalls.add(toolCallId);
          let part = toolIndex.get(toolCallId);
          if (!part) {
            part = {
              type: `tool-${toolName}`,
              toolCallId,
              toolName,
              input: unwrapMcpEnvelope(payload.input ?? tc.rawInput ?? tc.input ?? {}),
              state: 'input-available',
            };
            draft.parts.push(part);
            toolIndex.set(toolCallId, part);
          } else if (payload.input !== undefined) {
            part.input = unwrapMcpEnvelope(payload.input);
          }
          part.interactionId = effectiveInteractionId;
          if (isObj(payload.render)) {
            draft.parts.push({
              type: 'data-render',
              data: { toolCallId, render: payload.render },
            });
          }
          if (isSettledStatus(savedInteraction?.status)) {
            if (savedRes?.outcome === 'error') {
              part.state = 'output-error';
              part.errorText = savedRes.error || 'Declined';
            } else {
              part.state = 'output-available';
              part.output = savedRes?.output ?? savedRes ?? { approved: true };
            }
          } else if (savedInteraction?.status === 'cancelled') {
            part.state = 'output-denied';
          }
        }
      }
      continue;
    }

    if (eventType === 'interaction_response') {
      const respPayload = isObj(data.payload) ? data.payload : {};
      const tcId = respPayload.toolCallId;
      const part = tcId ? toolIndex.get(tcId) : null;
      if (part && part.state === 'approval-requested' && typeof respPayload.approved === 'boolean') {
        part.state = respPayload.approved ? 'approval-responded' : 'output-denied';
      }
      continue;
    }

    if (eventType === 'tool_result') {
      const toolCallId = data.id || data.toolCallId;
      const part = toolCallId ? toolIndex.get(toolCallId) : null;
      if (part) {
        applyResultPayload(part, data);
      } else if (toolCallId) {
        pendingResults.set(toolCallId, data);
      }
      continue;
    }

    if (eventType === 'mcp_server_failed') {
      draft.parts.push({
        type: 'data-mcp-server-failed',
        data,
      });
      continue;
    }

    if (eventType === 'usage') {
      const normalized = normalizeUsageObject(data);
      if (normalized) {
        draft.metadata.usage = normalized;
      }
      continue;
    }

    if (eventType === 'error') {
      if (!draft.metadata.runError) {
        draft.metadata.runError = {
          code: data.code || 'runner_error',
          message: data.message || 'Agent run failed.',
        };
      }
      continue;
    }

    if (eventType === 'done') {
      const stopReason = data.stopReason;
      if (stopReason === 'paused') {
        draft.metadata.paused = true;
        continue;
      }
      draft.metadata.paused = false;
      if (stopReason === 'cancelled') {
        draft.metadata.stopped = true;
      }
      draft.metadata.recordTerminal = true;
      for (const p of draft.parts) {
        if (
          typeof p.type === 'string' &&
          p.type.startsWith('tool-') &&
          (p.state === 'input-available' || p.state === 'input-streaming') &&
          !interactiveCalls.has(p.toolCallId) &&
          !CLIENT_TOOL_NAMES.has(canonicalToolName(p.toolName || p.type))
        ) {
          p.state = 'output-available';
        }
      }
      flushAssistant();
    }
  }

  flushAssistant();
  return messages;
}

/**
 * Reconciles live in-memory `UIMessage[]` against updated `SessionInteraction[]`.
 */
export function reconcileMessagesWithInteractions(messages = [], interactions = []) {
  if (!Array.isArray(interactions) || interactions.length === 0) return messages;
  const byToolCallId = new Map();
  const byId = new Map();
  for (const row of interactions) {
    if (!isObj(row)) continue;
    if (row.id) byId.set(row.id, row);
    if (row.token) byId.set(row.token, row);
    const reqTcId = row.data?.request?.tool_call_id || row.tool_call_id;
    if (reqTcId) byToolCallId.set(reqTcId, row);
  }

  const isSettled = (status) =>
    status === 'responded' || status === 'resolved' || status === 'completed';

  let changed = false;
  const next = messages.map((msg) => {
    if (msg?.role !== 'assistant' || !Array.isArray(msg.parts)) return msg;
    let partsChanged = false;
    const nextParts = msg.parts.map((part) => {
      if (!isObj(part) || typeof part.type !== 'string' || !part.type.startsWith('tool-')) {
        return part;
      }
      const match =
        (part.approval?.id && byId.get(part.approval.id)) ||
        (part.interactionId && byId.get(part.interactionId)) ||
        (part.toolCallId && byToolCallId.get(part.toolCallId));
      if (!match || match.status === 'pending') return part;

      const resObj =
        (isObj(match.data?.resolution) ? match.data.resolution : null) ||
        (isObj(match.resolution) ? match.resolution : null);

      if (part.state === 'approval-requested' && isSettled(match.status)) {
        partsChanged = true;
        return {
          ...part,
          state:
            resObj?.approved === false || resObj?.verdict === 'denied'
              ? 'output-denied'
              : 'approval-responded',
        };
      }
      if (
        (part.state === 'input-available' || part.state === 'input-streaming') &&
        CLIENT_TOOL_NAMES.has(canonicalToolName(part.toolName || part.type)) &&
        isSettled(match.status)
      ) {
        partsChanged = true;
        return {
          ...part,
          state: resObj?.outcome === 'error' ? 'output-error' : 'output-available',
          output: resObj?.output ?? resObj ?? { approved: true },
        };
      }
      return part;
    });
    if (!partsChanged) return msg;
    changed = true;
    return { ...msg, parts: nextParts };
  });

  return changed ? next : messages;
}

/**
 * Extracts all pending tool approval gates across assistant messages.
 */
export function getPendingApprovals(messages = [], { stopped = false } = {}) {
  if (stopped) return [];
  const approvals = [];
  for (const msg of messages) {
    if (msg?.role !== 'assistant' || !Array.isArray(msg.parts)) continue;
    for (const part of msg.parts) {
      if (
        isObj(part) &&
        typeof part.type === 'string' &&
        part.type.startsWith('tool-') &&
        part.state === 'approval-requested' &&
        part.approval?.id
      ) {
        approvals.push({
          approvalId: part.approval.id,
          turnId: msg.metadata?.turnId || null,
          toolCallId: part.toolCallId,
          toolName: part.toolName || part.type.slice(5),
          input: part.input ?? {},
        });
      }
    }
  }
  return approvals;
}

/**
 * Extracts all pending browser-fulfilled client tools (`elicitation`, `connection`, `secret`).
 */
export function getPendingClientTools(messages = [], { stopped = false } = {}) {
  if (stopped) return [];
  const parked = [];

  for (const msg of messages) {
    if (msg?.role !== 'assistant' || !Array.isArray(msg.parts)) continue;
    const renderByCallId = new Map();
    for (const part of msg.parts) {
      if (part?.type === 'data-render' && isObj(part.data) && part.data.toolCallId) {
        renderByCallId.set(part.data.toolCallId, part.data.render);
      }
    }

    for (const part of msg.parts) {
      if (!isObj(part) || typeof part.type !== 'string' || !part.type.startsWith('tool-')) {
        continue;
      }
      if (part.state !== 'input-available' && part.state !== 'input-streaming') {
        continue;
      }
      const rawName = part.toolName || part.type.slice(5);
      const canonical = canonicalToolName(rawName);
      const renderHint = renderByCallId.get(part.toolCallId);
      const rawRenderKind =
        renderHint?.kind ||
        (canonical === 'request_input' || canonical === 'ask_user' || canonical === 'ask'
          ? 'elicitation'
          : canonical === 'request_connection'
          ? 'connection'
          : canonical === 'request_secret'
          ? 'secret'
          : null);
      const renderKind = rawRenderKind === 'connect' ? 'connection' : rawRenderKind;
      if (!renderKind) continue;
      parked.push({
        interactionId: part.interactionId || part.toolCallId,
        turnId: msg.metadata?.turnId || null,
        toolCallId: part.toolCallId,
        toolName: canonical,
        renderKind,
        input: isObj(part.input) ? part.input : {},
      });
    }
  }
  return parked;
}

function computeTurnDurationMs(turnRow) {
  if (!isObj(turnRow)) return null;
  if (typeof turnRow.duration_ms === 'number' && turnRow.duration_ms > 0) {
    return turnRow.duration_ms;
  }
  const startStr = turnRow.start_time || turnRow.started_at;
  const endStr = turnRow.end_time || turnRow.ended_at;
  if (typeof startStr === 'string' && typeof endStr === 'string') {
    const delta = Date.parse(endStr) - Date.parse(startStr);
    if (Number.isFinite(delta) && delta > 0) return delta;
  }
  return null;
}

/**
 * Builds rich per-turn view models (`buildTurnViewModels` + `splitTurnActivity` parity).
 */
export function buildTurnViewModels(
  messages = [],
  { busy = false, turnsById = new Map(), roster = [] } = {}
) {
  const result = [];

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!isObj(msg)) continue;
    const isLast = i === messages.length - 1;
    const isUser = msg.role === 'user';
    const isStreamingTurn = !isUser && isLast && busy;
    const parts = Array.isArray(msg.parts) ? msg.parts : [];
    const meta = isObj(msg.metadata) ? msg.metadata : {};

    if (isUser) {
      const files = [];
      const textBlocks = [];
      for (const p of parts) {
        if (p?.type === 'file') {
          files.push({
            name: p.filename || p.mediaType || 'attachment',
            mediaType: p.mediaType || '',
            url: p.url || '',
          });
        } else if (p?.type === 'text' && typeof p.text === 'string' && p.text.trim()) {
          textBlocks.push(p.text);
        }
      }
      if (textBlocks.length === 0 && typeof msg.content === 'string' && msg.content.trim()) {
        textBlocks.push(msg.content);
      }

      const userTurnRow = meta.turnId ? turnsById.get(meta.turnId) : null;
      const nextMsg =
        i + 1 < messages.length && messages[i + 1]?.role === 'assistant'
          ? messages[i + 1]
          : null;
      const nextMeta = isObj(nextMsg?.metadata) ? nextMsg.metadata : {};
      const nextTurnRow =
        !userTurnRow && nextMeta.turnId ? turnsById.get(nextMeta.turnId) : null;
      const userCreatedAt =
        meta.createdAt ||
        userTurnRow?.start_time ||
        userTurnRow?.started_at ||
        userTurnRow?.created_at ||
        nextTurnRow?.start_time ||
        nextTurnRow?.started_at ||
        nextTurnRow?.created_at ||
        nextMeta.createdAt ||
        null;
      const joinedUserText = textBlocks.join('\n\n');

      result.push({
        id: msg.id || `turn-u-${i}`,
        message: msg,
        isUser: true,
        isLast,
        isStreamingTurn: false,
        files,
        text: joinedUserText,
        copyText:
          joinedUserText.trim() ||
          (files.length > 0 ? files.map((f) => f.name).filter(Boolean).join(', ') : ''),
        createdAt: userCreatedAt,
        hidden: files.length === 0 && textBlocks.length === 0,
      });
      continue;
    }

    const renderMap = new Map();
    const mcpNotices = [];
    for (const p of parts) {
      if (p?.type === 'data-render' && isObj(p.data) && p.data.toolCallId) {
        renderMap.set(p.data.toolCallId, p.data.render);
      } else if (p?.type === 'data-mcp-server-failed' && isObj(p.data)) {
        mcpNotices.push(p.data);
      }
    }

    const steps = [];
    const answerTexts = [];
    const writtenFilesMap = new Map();
    let hadGate = false;

    parts.forEach((part, partIdx) => {
      if (!isObj(part)) return;

      if (part.type === 'reasoning' && typeof part.text === 'string' && part.text.trim()) {
        steps.push({
          kind: 'thought',
          key: `thought-${partIdx}`,
          text: part.text,
          streaming: part.state === 'streaming',
        });
        return;
      }

      if (typeof part.type === 'string' && part.type.startsWith('tool-')) {
        const rawToolName = part.toolName || part.type.slice(5);
        const canonical = canonicalToolName(rawToolName);

        if (HOUSEKEEPING_TOOLS.has(canonical.toLowerCase())) {
          return;
        }

        const display = resolveToolDisplay(rawToolName, part.input, roster);
        const renderHint = renderMap.get(part.toolCallId);
        const isClient =
          Boolean(renderHint?.kind) || CLIENT_TOOL_NAMES.has(canonical);

        if (
          part.state === 'approval-requested' ||
          part.state === 'approval-responded' ||
          part.state === 'output-denied' ||
          part.approval
        ) {
          hadGate = true;
        }

        if (display.writesFile && display.filePath && part.state === 'output-available') {
          const normPath = normalizeChatFilePath(display.filePath) || display.filePath;
          const isCreate =
            canonical === 'write' ||
            canonical === 'write_file' ||
            canonical === 'create_file' ||
            canonical === 'save_file' ||
            canonical === 'put_file';
          writtenFilesMap.set(normPath, {
            path: normPath,
            name: display.objectText || normPath.split('/').pop() || normPath,
            operation: isCreate ? 'created' : 'edited',
          });
        }

        if (isClient) {
          hadGate = true;
          const rawKind =
            renderHint?.kind ||
            (canonical === 'request_connection'
              ? 'connection'
              : canonical === 'request_secret'
              ? 'secret'
              : 'elicitation');
          steps.push({
            kind: 'client',
            key: part.toolCallId || `client-${partIdx}`,
            part,
            display,
            renderKind: rawKind === 'connect' ? 'connection' : rawKind,
          });
        } else {
          steps.push({
            kind: 'tool',
            key: part.toolCallId || `tool-${partIdx}`,
            part,
            display,
          });
        }
        return;
      }

      if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
        answerTexts.push({
          key: `ans-${partIdx}`,
          text: part.text,
          streaming: part.state === 'streaming',
        });
      }
    });

    if (answerTexts.length === 0 && typeof msg.content === 'string' && msg.content.trim()) {
      answerTexts.push({
        key: 'ans-fallback',
        text: msg.content,
        streaming: false,
      });
    }

    if (!isStreamingTurn && answerTexts.length > 0) {
      for (const linkedPath of answerLinkedPaths(answerTexts)) {
        const normLinked = normalizeChatFilePath(linkedPath) || linkedPath;
        if (normLinked && !writtenFilesMap.has(normLinked)) {
          writtenFilesMap.set(normLinked, {
            path: normLinked,
            name: normLinked.split('/').pop() || normLinked,
            operation: 'linked',
          });
        }
      }
    }

    const normTraceKey =
      typeof meta.traceId === 'string' && meta.traceId
        ? meta.traceId.replace(/-/g, '').toLowerCase()
        : '';
    const turnRow =
      (meta.turnId && turnsById.get(meta.turnId)) ||
      (meta.traceId && turnsById.get(meta.traceId)) ||
      (normTraceKey && turnsById.get(normTraceKey)) ||
      null;
    const prevUserMsg =
      i > 0 && messages[i - 1]?.role === 'user' ? messages[i - 1] : null;
    const prevUserMeta = isObj(prevUserMsg?.metadata) ? prevUserMsg.metadata : {};
    const usage = normalizeUsageObject(turnRow?.usage) || normalizeUsageObject(meta.usage);
    const durationMs = computeTurnDurationMs(turnRow);
    const runError = meta.runError || null;
    const stopped = Boolean(meta.stopped);
    const hasContent =
      steps.length > 0 ||
      answerTexts.length > 0 ||
      mcpNotices.length > 0 ||
      Boolean(runError) ||
      stopped;

    const answerCopy = answerTexts.map((a) => a.text).join('\n\n').trim();
    const errorCopy = runError?.message ? String(runError.message).trim() : '';
    const stepsCopy =
      !answerCopy && !errorCopy && steps.length > 0
        ? steps
            .map((s) =>
              s.kind === 'thought'
                ? s.text
                : s.display?.doneSentence || s.display?.activeSentence || ''
            )
            .filter(Boolean)
            .join('\n')
            .trim()
        : '';
    const assistantCopyText =
      [answerCopy, errorCopy].filter(Boolean).join('\n\n') || stepsCopy;

    const assistantCreatedAt =
      meta.createdAt ||
      turnRow?.start_time ||
      turnRow?.started_at ||
      turnRow?.created_at ||
      turnRow?.end_time ||
      prevUserMeta.createdAt ||
      null;

    result.push({
      id: msg.id || `turn-a-${i}`,
      message: msg,
      isUser: false,
      isLast,
      isStreamingTurn,
      steps,
      answerTexts,
      copyText: assistantCopyText,
      mcpNotices,
      writtenFiles: Array.from(writtenFilesMap.values()),
      hadGate,
      traceId: meta.traceId || turnRow?.trace_id || null,
      turnId: meta.turnId || turnRow?.turn_id || turnRow?.id || null,
      usage,
      durationMs,
      createdAt: assistantCreatedAt,
      runError,
      stopped,
      noResponse:
        !isStreamingTurn &&
        !runError &&
        !stopped &&
        answerTexts.length === 0 &&
        steps.length === 0,
      hidden: !hasContent && !isStreamingTurn,
    });
  }

  return result;
}
