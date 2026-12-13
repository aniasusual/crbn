// @refresh reset
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  SendRefusedError,
  agentaSessionsApi,
  applyUiMessageChunk,
  buildAgentRequest,
  executeAgentaInvokeStream,
  generateId,
  normalizePendingInputItem,
  normalizePendingInputs,
} from '../lib/agenta-chat-transport';
import {
  buildTurnViewModels,
  getPendingApprovals,
  getPendingClientTools,
  reconcileMessagesWithInteractions,
  transcriptToMessages,
} from '../lib/agenta-transcript';
import { canonicalToolName } from '../lib/agenta-tool-skin';

const freshSessions = new Set();
const inFlightStreams = new Map();

const SIDE_EFFECT_TOOLS = new Set([
  'write',
  'edit',
  'bash',
  'commit_revision',
  'create_skill',
  'update_skill',
  'apply_skill_update',
  'create_schedule',
  'update_schedule',
  'delete_schedule',
  'remove_schedule',
  'delete_subscription',
  'remove_subscription',
  'create_app',
  'call_tool',
  'run_tool',
]);

export function markAgentaSessionFresh(sessionId) {
  if (sessionId) freshSessions.add(sessionId);
}

export function isAgentaSessionFresh(sessionId) {
  return Boolean(sessionId && freshSessions.has(sessionId));
}

function cacheKeyFor(projectName, sessionId) {
  return `80degrees_agenta_conv_v2_${projectName || 'default'}_${sessionId || 'none'}`;
}

function watermarkKeyFor(projectName, sessionId) {
  return `80degrees_agenta_wm_v2_${projectName || 'default'}_${sessionId || 'none'}`;
}

function readCachedMessages(projectName, sessionId) {
  if (!projectName || !sessionId) return [];
  try {
    const raw = localStorage.getItem(cacheKeyFor(projectName, sessionId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readCachedWatermark(projectName, sessionId) {
  if (!projectName || !sessionId) return 0;
  try {
    const raw = localStorage.getItem(watermarkKeyFor(projectName, sessionId));
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 ? num : 0;
  } catch {
    return 0;
  }
}

function writeCachedMessages(projectName, sessionId, messages, watermark = null) {
  if (!projectName || !sessionId) return;
  try {
    const durableOnly = Array.isArray(messages)
      ? messages.filter((m) => !m?.metadata?.livePreview)
      : [];
    localStorage.setItem(cacheKeyFor(projectName, sessionId), JSON.stringify(durableOnly));
    if (typeof watermark === 'number' && watermark >= 0) {
      localStorage.setItem(watermarkKeyFor(projectName, sessionId), String(watermark));
    }
  } catch {}
}
function scanSideEffects(messagesSlice = []) {
  const seen = new Set();
  for (const m of messagesSlice) {
    if (m?.role !== 'assistant' || !Array.isArray(m.parts)) continue;
    for (const p of m.parts) {
      if (
        typeof p?.type === 'string' &&
        p.type.startsWith('tool-') &&
        p.state === 'output-available'
      ) {
        const canon = canonicalToolName(p.toolName || p.type.slice(5));
        if (
          SIDE_EFFECT_TOOLS.has(canon) ||
          canon.startsWith('tools__') ||
          canon.startsWith('mcp__')
        ) {
          seen.add(canon);
        }
      }
    }
  }
  return Array.from(seen);
}

function indexTurnsByTurnId(turnsList = []) {
  const nextMap = new Map();
  for (const t of turnsList) {
    if (!t || typeof t !== 'object') continue;
    if (t.turn_id) nextMap.set(t.turn_id, t);
    if (t.id) nextMap.set(t.id, t);
    if (typeof t.trace_id === 'string' && t.trace_id) {
      nextMap.set(t.trace_id, t);
      nextMap.set(t.trace_id.replace(/-/g, '').toLowerCase(), t);
    }
  }
  return nextMap;
}

export function useAgentaConversation({
  projectName,
  agent,
  spec,
  sessionId,
  modelContextWindow = 1048576,
  roster = [],
  onCommittedRevision,
  onAgentChanged,
  onSessionListChanged,
  onFilesChanged,
  onAlwaysAllowTool,
  onSessionIdChange,
}) {
  const [messages, setMessages] = useState(() => {
    const activeFlight = sessionId ? inFlightStreams.get(sessionId) : null;
    if (activeFlight?.messages) return activeFlight.messages;
    return readCachedMessages(projectName, sessionId);
  });
  const [status, setStatus] = useState(() =>
    sessionId && inFlightStreams.has(sessionId) ? 'streaming' : 'ready'
  );
  const [isHydrating, setIsHydrating] = useState(
    () =>
      Boolean(sessionId) &&
      !isAgentaSessionFresh(sessionId) &&
      !inFlightStreams.has(sessionId) &&
      readCachedMessages(projectName, sessionId).length === 0
  );
  const [remoteRunning, setRemoteRunning] = useState(false);
  const [activeTurnId, setActiveTurnId] = useState(null);
  const [stopping, setStopping] = useState(false);
  const [turnsUsageMap, setTurnsUsageMap] = useState(() => new Map());
  const [queuedInputs, setQueuedInputs] = useState([]);
  const [editingQueueId, setEditingQueueId] = useState(null);
  const [stashedDraft, setStashedDraft] = useState('');
  const [settledGateIds, setSettledGateIds] = useState(() => new Set());
  const [approvalResponding, setApprovalResponding] = useState(false);
  const [approvalError, setApprovalError] = useState(null);
  const [refusalBanner, setRefusalBanner] = useState(null);
  const [freshTick, setFreshTick] = useState(0);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const specRef = useRef(spec);
  specRef.current = spec;
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const statusRef = useRef(status);
  statusRef.current = status;
  const activeTurnIdRef = useRef(activeTurnId);
  const updateActiveTurnId = useCallback((nextId) => {
    const normalized = typeof nextId === 'string' && nextId.trim() ? nextId.trim() : null;
    activeTurnIdRef.current = normalized;
    setActiveTurnId(normalized);
  }, []);
  const onSessionIdChangeRef = useRef(onSessionIdChange);
  onSessionIdChangeRef.current = onSessionIdChange;
  const watermarkRef = useRef(readCachedWatermark(projectName, sessionId));
  const settleRetryTimerRef = useRef(null);
  const syncFromServer = useCallback(
    async (targetSessionId = sessionIdRef.current, { force = false } = {}) => {
      if (!projectName || !targetSessionId) return;
      if (inFlightStreams.has(targetSessionId)) return;

      try {
        const snapshot = await agentaSessionsApi.fetchSnapshot(projectName, targetSessionId);
        if (sessionIdRef.current !== targetSessionId) return;

        let snapLatestSeq = null;
        let snapHistoryComplete = true;
        let isRunningNow = false;
        if (snapshot) {
          const execState = snapshot.execution_state || snapshot.execution;
          isRunningNow =
            execState?.state === 'running' ||
            execState?.state === 'stopping' ||
            snapshot?.session?.flags?.is_running === true;
          setRemoteRunning(isRunningNow);
          const turnIdCandidate =
            snapshot?.execution_state?.id ||
            snapshot?.execution?.turn_id ||
            snapshot?.execution?.id ||
            snapshot?.session?.turn_id ||
            null;
          if (turnIdCandidate && isRunningNow) {
            updateActiveTurnId(turnIdCandidate);
          } else if (!isRunningNow) {
            updateActiveTurnId(null);
          }
          if (Array.isArray(snapshot?.pending?.inputs)) {
            setQueuedInputs(normalizePendingInputs(snapshot.pending.inputs));
          }
          if (typeof snapshot?.read?.latest_sequence === 'number') {
            snapLatestSeq = snapshot.read.latest_sequence;
          }
          if (snapshot?.read?.history_complete === false) {
            snapHistoryComplete = false;
          }
        }

        const [recData, interactions, turnsList] = await Promise.all([
          agentaSessionsApi.queryRecords(projectName, targetSessionId, {
            throughSequence: snapLatestSeq,
          }),
          agentaSessionsApi.queryInteractions(projectName, targetSessionId),
          agentaSessionsApi.queryTurns(projectName, targetSessionId),
        ]);

        if (sessionIdRef.current !== targetSessionId) return;

        setTurnsUsageMap(indexTurnsByTurnId(turnsList));

        const effectiveWatermark = Math.max(
          recData.watermark || 0,
          typeof snapLatestSeq === 'number' ? snapLatestSeq : 0
        );

        if (recData.records.length > 0) {
          if (freshSessions.delete(targetSessionId)) {
            setFreshTick((n) => n + 1);
          }
          const rebuilt = transcriptToMessages(recData.records, interactions, {
            projectName,
          });
          const localDurableCount = messagesRef.current.filter(
            (m) => !m?.metadata?.livePreview
          ).length;
          // Watermark-guarded transcript adoption (`shouldAdoptServerTranscript` parity):
          // Never clobber a newer streamed local reply with a lagging server record flush.
          const shouldAdopt =
            force ||
            localDurableCount === 0 ||
            effectiveWatermark > watermarkRef.current ||
            (effectiveWatermark >= watermarkRef.current && rebuilt.length >= localDurableCount);

          if (!inFlightStreams.has(targetSessionId) && shouldAdopt) {
            watermarkRef.current = effectiveWatermark;
            // Preserve any active live-preview tail while server execution is still running
            const existingLiveTail = isRunningNow
              ? messagesRef.current.find(
                  (m) =>
                    m?.metadata?.livePreview &&
                    !rebuilt.some((rm) => rm?.metadata?.turnId && rm.metadata.turnId === m.metadata.turnId)
                )
              : null;
            const nextMessages = existingLiveTail ? [...rebuilt, existingLiveTail] : rebuilt;
            setMessages(nextMessages);
            writeCachedMessages(projectName, targetSessionId, rebuilt, effectiveWatermark);
          }
        } else if (interactions.length > 0 && !inFlightStreams.has(targetSessionId)) {
          setMessages((prev) => reconcileMessagesWithInteractions(prev, interactions));
        }

        if (!snapHistoryComplete && !isRunningNow && !inFlightStreams.has(targetSessionId)) {
          clearTimeout(settleRetryTimerRef.current);
          settleRetryTimerRef.current = setTimeout(() => {
            settleRetryTimerRef.current = null;
            if (sessionIdRef.current === targetSessionId) {
              void syncFromServer(targetSessionId);
            }
          }, 900);
        }
      } finally {
        if (sessionIdRef.current === targetSessionId) {
          setIsHydrating(false);
        }
      }
    },
    [projectName]
  );

  // Reset & hydrate when switching sessionId
  useEffect(() => {
    setApprovalError(null);
    setRefusalBanner(null);
    setStopping(false);
    updateActiveTurnId(null);
    setSettledGateIds(new Set());
    setEditingQueueId(null);
    if (settleRetryTimerRef.current) {
      clearTimeout(settleRetryTimerRef.current);
      settleRetryTimerRef.current = null;
    }

    if (!projectName || !sessionId) {
      watermarkRef.current = 0;
      setTurnsUsageMap(new Map());
      setMessages([]);
      setStatus('ready');
      setIsHydrating(false);
      setRemoteRunning(false);
      setQueuedInputs([]);
      return;
    }

    watermarkRef.current = readCachedWatermark(projectName, sessionId);

    const activeFlight = inFlightStreams.get(sessionId);
    if (activeFlight) {
      setMessages(activeFlight.messages || []);
      setStatus('streaming');
      setIsHydrating(false);
      activeFlight.listener = (nextMsgs, nextStatus) => {
        if (sessionIdRef.current === sessionId) {
          setMessages(nextMsgs);
          if (nextStatus) setStatus(nextStatus);
        }
      };
      return () => {
        if (activeFlight.listener) activeFlight.listener = null;
      };
    }

    const cached = readCachedMessages(projectName, sessionId);
    setMessages(cached);
    setStatus('ready');

    if (isAgentaSessionFresh(sessionId)) {
      setIsHydrating(false);
      setQueuedInputs([]);
      setRemoteRunning(false);
      setTurnsUsageMap(new Map());
      return;
    }

    setIsHydrating(cached.length === 0);
    syncFromServer(sessionId, { force: cached.length === 0 });
  }, [projectName, sessionId, syncFromServer]);
  // Live SSE Watch subscription for real-time updates, approvals, and background continuations
  const onSessionListChangedRef = useRef(onSessionListChanged);
  onSessionListChangedRef.current = onSessionListChanged;

  const watchSessionKey =
    sessionId && !isAgentaSessionFresh(sessionId) ? sessionId : null;
  void freshTick;
  useEffect(() => {
    if (!projectName || !watchSessionKey) return;
    const activeWatchId = watchSessionKey;
    const conn = agentaSessionsApi.connectSessionWatch(projectName, activeWatchId, {
      onRecordsChanged: () => {
        if (!inFlightStreams.has(activeWatchId)) {
          syncFromServer(activeWatchId);
        }
      },
      onInteractionChanged: async () => {
        const interactions = await agentaSessionsApi.queryInteractions(
          projectName,
          activeWatchId
        );
        if (sessionIdRef.current === activeWatchId) {
          setMessages((prev) => reconcileMessagesWithInteractions(prev, interactions));
        }
      },
      onStreamChanged: async (payload) => {
        const runningNow = Boolean(payload?.stream?.flags?.is_running);
        if (payload?.stream) {
          setRemoteRunning(runningNow);
          onSessionListChangedRef.current?.();
        }
        if (!runningNow && !inFlightStreams.has(activeWatchId)) {
          await syncFromServer(activeWatchId);
          return;
        }
        const snap = await agentaSessionsApi.fetchSnapshot(projectName, activeWatchId);
        if (sessionIdRef.current === activeWatchId && Array.isArray(snap?.pending?.inputs)) {
          setQueuedInputs(normalizePendingInputs(snap.pending.inputs));
        }
      },
      onTurnChanged: async () => {
        const turnsList = await agentaSessionsApi.queryTurns(projectName, activeWatchId);
        if (sessionIdRef.current === activeWatchId) {
          setTurnsUsageMap(indexTurnsByTurnId(turnsList));
        }
        onSessionListChangedRef.current?.();
      },
    });

    return () => conn.close();
  }, [projectName, watchSessionKey, syncFromServer]);
  // Shared Live Events SSE (`GET /sessions/{id}/events?after={watermark}`) for server-owned turns:
  // Streams live token/thought/tool deltas during HITL approval continuations, promoted queue inputs,
  // background turns, and mid-turn page reloads!
  const shouldStreamLiveEvents = Boolean(
    projectName &&
      watchSessionKey &&
      (remoteRunning || queuedInputs.length > 0) &&
      !inFlightStreams.has(watchSessionKey)
  );
  useEffect(() => {
    if (!projectName || !watchSessionKey || !shouldStreamLiveEvents) return;
    const activeId = watchSessionKey;
    const conn = agentaSessionsApi.connectSessionLiveEvents(projectName, activeId, {
      after: watermarkRef.current || 0,
      onReady: (payload) => {
        if (typeof payload?.watermark === 'number' && payload.watermark > watermarkRef.current) {
          watermarkRef.current = payload.watermark;
        }
      },
      onFrame: (frame) => {
        if (sessionIdRef.current !== activeId || inFlightStreams.has(activeId)) return;
        const chunk = {
          type: frame.type,
          ...(frame.payload && typeof frame.payload === 'object' ? frame.payload : {}),
        };
        const execId = frame.execution_id || 'remote';
        const previewId = `msg-live-${execId}`;
        setRemoteRunning(true);
        setMessages((prev) => {
          const existingIdx = prev.findIndex(
            (m) => m?.id === previewId || (m?.metadata?.livePreview && m?.metadata?.turnId === execId)
          );
          const baseDraft =
            existingIdx >= 0
              ? prev[existingIdx]
              : {
                  id: previewId,
                  role: 'assistant',
                  parts: [],
                  metadata: {
                    turnId: execId,
                    livePreview: true,
                    createdAt: frame.created_at || new Date().toISOString(),
                  },
                };
          const updatedDraft = applyUiMessageChunk(baseDraft, chunk);
          if (existingIdx >= 0) {
            const copy = [...prev];
            copy[existingIdx] = updatedDraft;
            return copy;
          }
          return [...prev, updatedDraft];
        });
      },
      onEvent: (evt) => {
        if (sessionIdRef.current !== activeId || inFlightStreams.has(activeId)) return;
        if (typeof evt?.watermark === 'number' && evt.watermark > watermarkRef.current) {
          watermarkRef.current = evt.watermark;
        }
        if (evt.type === 'execution.started') {
          setRemoteRunning(true);
          if (evt.execution_id) setActiveTurnId(evt.execution_id);
          return;
        }
        if (
          evt.type === 'execution.stopped' ||
          evt.type === 'execution.failed' ||
          evt.type === 'execution.lost'
        ) {
          setRemoteRunning(false);
          void syncFromServer(activeId, { force: true });
          onSessionListChangedRef.current?.();
          return;
        }
        if (
          evt.type === 'message.completed' ||
          evt.type === 'tool.completed' ||
          evt.type === 'interaction.requested' ||
          evt.type === 'interaction.responded'
        ) {
          void syncFromServer(activeId);
        }
      },
    });
    return () => conn.close();
  }, [projectName, watchSessionKey, shouldStreamLiveEvents, syncFromServer]);

  // Fallback snapshot + turn poll every 3s while a server-owned continuation or queued input is active
  const needsServerPoll = Boolean(
    watchSessionKey && (remoteRunning || queuedInputs.length > 0)
  );
  useEffect(() => {
    if (!projectName || !watchSessionKey || !needsServerPoll) return;
    const activeId = watchSessionKey;
    const timer = setInterval(() => {
      if (!inFlightStreams.has(activeId) && sessionIdRef.current === activeId) {
        syncFromServer(activeId);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [projectName, watchSessionKey, needsServerPoll, syncFromServer]);
  const executeSend = useCallback(
    async ({ text = '', files = [], prebuiltParts = [], steer = false, sessionIdOverride = null } = {}) => {
      if (sessionIdOverride) sessionIdRef.current = sessionIdOverride;
      const targetSessionId = sessionIdOverride || sessionIdRef.current;
      if (!projectName || !targetSessionId) return;

      const trimmedText = String(text || '').trim();
      if (!trimmedText && files.length === 0 && prebuiltParts.length === 0) return;

      setRefusalBanner(null);
      setApprovalError(null);
      setStopping(false);

      const uploadedParts = [...prebuiltParts];
      for (const fileObj of files) {
        const uploaded = await agentaSessionsApi.uploadAttachment(
          projectName,
          targetSessionId,
          fileObj
        );
        uploadedParts.push({
          type: 'file',
          url: uploaded.url,
          filename: uploaded.filename,
          mediaType: uploaded.mediaType,
        });
      }

      const userParts = [
        ...uploadedParts,
        ...(trimmedText ? [{ type: 'text', text: trimmedText }] : []),
      ];

      const userMessage = {
        id: `msg-u-${generateId()}`,
        role: 'user',
        parts: userParts,
        metadata: {
          createdAt: new Date().toISOString(),
        },
      };

      if (inFlightStreams.has(targetSessionId)) {
        const req = buildAgentRequest({
          projectName,
          agent: agentRef.current,
          spec: specRef.current,
          sessionId: targetSessionId,
          messages: [...messagesRef.current, userMessage],
          onBusy: 'queue',
          steer,
          idempotencyKey: userMessage.id,
        });
        const res = await executeAgentaInvokeStream({
          invocationUrl: req.invocationUrl,
          headers: req.headers,
          requestBody: req.requestBody,
        });
        if (res.admission === 'queued' && res.queuedInput) {
          const normalized = normalizePendingInputItem(res.queuedInput) || {
            id: res.queuedInput.id || generateId('q-'),
            text: trimmedText,
            state: 'pending',
            position: Date.now(),
            policy: steer ? 'steer' : 'queue',
            removable: true,
            editable: true,
          };
          setQueuedInputs((prev) =>
            steer
              ? [normalized, ...prev.filter((i) => i.id !== normalized.id)]
              : [...prev.filter((i) => i.id !== normalized.id), normalized]
          );
        }
        return;
      }

      const targetIsFreshSession = freshSessions.delete(targetSessionId);
      if (targetIsFreshSession) {
        setFreshTick((n) => n + 1);
      }
      const cleanPrev = messagesRef.current.filter((m) => !m?.metadata?.livePreview);
      const baseHistory = [...cleanPrev, userMessage];
      let assistantDraft = {
        id: `msg-a-${generateId()}`,
        role: 'assistant',
        parts: [],
        metadata: {
          createdAt: new Date().toISOString(),
        },
      };

      const abortController = new AbortController();
      const flightRecord = {
        abortController,
        messages: [...baseHistory, assistantDraft],
        listener: null,
      };
      inFlightStreams.set(targetSessionId, flightRecord);

      if (sessionIdRef.current === targetSessionId) {
        updateActiveTurnId(null);
        setMessages(flightRecord.messages);
        setStatus('submitted');
      }

      const req = buildAgentRequest({
        projectName,
        agent: agentRef.current,
        spec: specRef.current,
        sessionId: targetSessionId,
        messages: baseHistory,
        onBusy: 'queue',
        steer,
        idempotencyKey: userMessage.id,
        isFreshSession: targetIsFreshSession,
      });

      let sawFileWrite = false;

      try {
        const outcome = await executeAgentaInvokeStream({
          invocationUrl: req.invocationUrl,
          headers: req.headers,
          requestBody: req.requestBody,
          signal: abortController.signal,
          onDataPart: (dataChunk) => {
            if (dataChunk.type === 'data-committed-revision' && dataChunk.data) {
              onCommittedRevision?.(dataChunk.data);
            }
          },
          onChunk: (chunk) => {
            if (chunk?.messageMetadata?.turnId) {
              updateActiveTurnId(chunk.messageMetadata.turnId);
            }
            if (
              chunk?.type === 'tool-input-available' &&
              (chunk.toolName === 'write' ||
                chunk.toolName === 'edit' ||
                chunk.toolName === 'bash' ||
                chunk.toolName === 'rename_agent' ||
                chunk.toolName === 'rename_session')
            ) {
              sawFileWrite = true;
            }
            assistantDraft = applyUiMessageChunk(assistantDraft, chunk);
            const updatedList = [...baseHistory, assistantDraft];
            flightRecord.messages = updatedList;

            if (sessionIdRef.current === targetSessionId) {
              setStatus('streaming');
              setMessages(updatedList);
            }
            flightRecord.listener?.(updatedList, 'streaming');
          },
        });

        if (outcome.admission === 'queued' && outcome.queuedInput) {
          inFlightStreams.delete(targetSessionId);
          setMessages(
            messagesRef.current.filter(
              (m) => m.id !== userMessage.id && m.id !== assistantDraft.id
            )
          );
          const normalized = normalizePendingInputItem(outcome.queuedInput) || {
            id: outcome.queuedInput.id || generateId('q-'),
            text: trimmedText,
            state: 'pending',
            position: Date.now(),
            policy: steer ? 'steer' : 'queue',
            removable: true,
            editable: true,
          };
          setQueuedInputs((prev) => [
            ...prev.filter((i) => i.id !== normalized.id),
            normalized,
          ]);
          setStatus('ready');
          syncFromServer(targetSessionId);
          return;
        }

        writeCachedMessages(projectName, targetSessionId, flightRecord.messages);
      } catch (err) {
        if (err?.name === 'AbortError') {
          assistantDraft = {
            ...assistantDraft,
            metadata: { ...assistantDraft.metadata, stopped: true },
          };
          const stoppedList = [...baseHistory, assistantDraft];
          writeCachedMessages(projectName, targetSessionId, stoppedList);
          if (sessionIdRef.current === targetSessionId) {
            setMessages(stoppedList);
          }
        } else if (err instanceof SendRefusedError) {
          const reverted = messagesRef.current.filter(
            (m) => m.id !== userMessage.id && m.id !== assistantDraft.id
          );
          if (sessionIdRef.current === targetSessionId) {
            setMessages(reverted);
            setRefusalBanner({
              code: err.refusalCode,
              status: err.status,
              message: err.message,
              failedText: trimmedText,
            });
          }
          throw err;
        } else {
          const errText = err instanceof Error ? err.message : String(err);
          assistantDraft = {
            ...assistantDraft,
            metadata: {
              ...assistantDraft.metadata,
              runError: { code: 'transport_error', message: errText },
            },
          };
          const errList = [...baseHistory, assistantDraft];
          if (sessionIdRef.current === targetSessionId) {
            setMessages(errList);
          }
        }
      } finally {
        inFlightStreams.delete(targetSessionId);
        if (sessionIdRef.current === targetSessionId) {
          updateActiveTurnId(null);
          setStatus('ready');
          setStopping(false);
        }
        onSessionListChanged?.();
        if (sawFileWrite) {
          onFilesChanged?.();
          onAgentChanged?.();
        }
        setTimeout(() => {
          syncFromServer(targetSessionId);
        }, 350);
      }
    },
    [
      projectName,
      onCommittedRevision,
      onAgentChanged,
      onSessionListChanged,
      onFilesChanged,
      syncFromServer,
    ]
  );

  const stop = useCallback(async () => {
    const targetSessionId = sessionIdRef.current;
    if (!projectName || !targetSessionId) return;
    setStopping(true);
    const expectedTurnId = activeTurnIdRef.current || undefined;
    updateActiveTurnId(null);

    const activeFlight = inFlightStreams.get(targetSessionId);
    if (activeFlight?.abortController) {
      activeFlight.abortController.abort();
    }
    await agentaSessionsApi
      .cancelExecution(projectName, targetSessionId, expectedTurnId)
      .catch(() => {});
    setStopping(false);
    setRemoteRunning(false);
  }, [projectName, updateActiveTurnId]);

  const rawApprovals = useMemo(
    () => getPendingApprovals(messages, { stopped: stopping }),
    [messages, stopping]
  );

  const pendingApprovals = useMemo(
    () => rawApprovals.filter((a) => !settledGateIds.has(a.approvalId)),
    [rawApprovals, settledGateIds]
  );

  const rawClientTools = useMemo(
    () => getPendingClientTools(messages, { stopped: stopping }),
    [messages, stopping]
  );

  const pendingClientTools = useMemo(
    () =>
      rawClientTools.filter(
        (ct) => !settledGateIds.has(ct.interactionId) && !settledGateIds.has(ct.toolCallId)
      ),
    [rawClientTools, settledGateIds]
  );

  const pendingElicitations = useMemo(
    () => pendingClientTools.filter((ct) => ct.renderKind === 'elicitation'),
    [pendingClientTools]
  );
  const pendingConnections = useMemo(
    () =>
      pendingClientTools.filter(
        (ct) => ct.renderKind === 'connection' || ct.renderKind === 'connect'
      ),
    [pendingClientTools]
  );
  const pendingSecrets = useMemo(
    () => pendingClientTools.filter((ct) => ct.renderKind === 'secret'),
    [pendingClientTools]
  );

  const respondApproval = useCallback(
    async ({ approvalId, approved, message, alwaysAllowToolName }) => {
      const targetSessionId = sessionIdRef.current;
      if (!projectName || !targetSessionId || !approvalId) return false;
      setApprovalResponding(true);
      setApprovalError(null);

      if (approved && alwaysAllowToolName && typeof onAlwaysAllowTool === 'function') {
        onAlwaysAllowTool(alwaysAllowToolName);
      }

      let resolvedId = approvalId;
      const rows = await agentaSessionsApi.queryInteractions(projectName, targetSessionId);
      const matchedRow = rows.find(
        (r) =>
          r?.id === approvalId ||
          r?.token === approvalId ||
          r?.data?.request?.tool_call_id === approvalId ||
          r?.tool_call_id === approvalId
      );
      if (matchedRow?.id) resolvedId = matchedRow.id;

      const res = await agentaSessionsApi.respondInteraction(projectName, {
        sessionId: targetSessionId,
        interactionId: resolvedId,
        toolCallId: matchedRow?.data?.request?.tool_call_id || approvalId,
        approved: Boolean(approved),
        message: message || undefined,
        expectedExecutionId: matchedRow?.turn_id || undefined,
      });
      setApprovalResponding(false);
      if (!res.ok) {
        setApprovalError(
          res.errorMessage ||
            res.data?.message ||
            res.data?.detail?.message ||
            (typeof res.data?.detail === 'string' ? res.data.detail : null) ||
            'Could not submit approval response.'
        );
        return false;
      }
      setRemoteRunning(true);
      if (res.data?.execution?.id) {
        updateActiveTurnId(res.data.execution.id);
      }
      setSettledGateIds((prev) => new Set([...prev, approvalId, resolvedId]));
      setMessages((prev) =>
        prev.map((m) => {
          if (m?.role !== 'assistant' || !Array.isArray(m.parts)) return m;
          return {
            ...m,
            parts: m.parts.map((p) =>
              p?.approval?.id === approvalId || p?.approval?.id === resolvedId
                ? { ...p, state: approved ? 'approval-responded' : 'output-denied' }
                : p
            ),
          };
        })
      );
      setTimeout(() => syncFromServer(targetSessionId), 400);
      return true;
    },
    [projectName, onAlwaysAllowTool, syncFromServer]
  );

  const approveAll = useCallback(
    async (approvalIds = []) => {
      for (const id of approvalIds) {
        await respondApproval({ approvalId: id, approved: true });
      }
    },
    [respondApproval]
  );

  const respondClientTool = useCallback(
    async ({ interactionId, toolCallId, toolName, output, errorText }) => {
      const targetSessionId = sessionIdRef.current;
      if (!projectName || !targetSessionId) return false;
      const targetKey = interactionId || toolCallId;
      if (!targetKey) return false;

      const resolution = {
        tool_call_id: toolCallId,
        tool_name: toolName,
        ...(errorText !== undefined
          ? { outcome: 'error', error: errorText }
          : { outcome: 'completed', output: output ?? {} }),
      };

      let resolvedId = targetKey;
      const rows = await agentaSessionsApi.queryInteractions(projectName, targetSessionId);
      const matchedRow = rows.find(
        (r) =>
          (toolCallId && r?.data?.request?.tool_call_id === toolCallId) ||
          (toolCallId && r?.tool_call_id === toolCallId) ||
          r?.id === targetKey ||
          r?.token === targetKey
      );
      if (matchedRow?.id) resolvedId = matchedRow.id;

      const res = await agentaSessionsApi.respondInteraction(projectName, {
        sessionId: targetSessionId,
        interactionId: resolvedId,
        toolCallId,
        resolution,
        expectedExecutionId: matchedRow?.turn_id || undefined,
      });
      if (!res.ok) return false;
      setRemoteRunning(true);

      setSettledGateIds(
        (prev) => new Set([...prev, targetKey, resolvedId, toolCallId].filter(Boolean))
      );
      setMessages((prev) =>
        prev.map((m) => {
          if (m?.role !== 'assistant' || !Array.isArray(m.parts)) return m;
          return {
            ...m,
            parts: m.parts.map((p) =>
              p?.toolCallId === toolCallId
                ? {
                    ...p,
                    state: errorText !== undefined ? 'output-error' : 'output-available',
                    ...(errorText !== undefined ? { errorText } : { output: output ?? {} }),
                  }
                : p
            ),
          };
        })
      );
      setTimeout(() => syncFromServer(targetSessionId), 500);
      return true;
    },
    [projectName, syncFromServer]
  );

  const sendOrSteer = useCallback(
    async ({ text, files = [], steer = false, sessionIdOverride = null }) => {
      if (pendingApprovals.length > 0) {
        await Promise.all(
          pendingApprovals.map((a) =>
            respondApproval({
              approvalId: a.approvalId,
              approved: false,
              message: text,
            })
          )
        );
        return;
      }
      if (pendingClientTools.length > 0) {
        await Promise.all(
          pendingClientTools.map((ct) =>
            respondClientTool({
              interactionId: ct.interactionId,
              toolCallId: ct.toolCallId,
              toolName: ct.toolName,
              errorText: 'User sent a message in chat instead.',
            })
          )
        );
        setRemoteRunning(true);
        await executeSend({ text, files, steer: true, sessionIdOverride });
        return;
      }
      await executeSend({ text, files, steer, sessionIdOverride });
    },
    [pendingApprovals, pendingClientTools, respondApproval, respondClientTool, executeSend]
  );

  const beginQueueEdit = useCallback((queuedItem, currentComposerDraft = '') => {
    setStashedDraft(currentComposerDraft);
    setEditingQueueId(queuedItem.id);
    return queuedItem.text || '';
  }, []);

  const cancelQueueEdit = useCallback(() => {
    setEditingQueueId(null);
    const restored = stashedDraft;
    setStashedDraft('');
    return restored;
  }, [stashedDraft]);

  const commitQueueEdit = useCallback(
    async (newText) => {
      const targetId = editingQueueId;
      const targetSessionId = sessionIdRef.current;
      if (!projectName || !targetSessionId || !targetId) return stashedDraft;
      await agentaSessionsApi.updatePendingInput(
        projectName,
        targetSessionId,
        targetId,
        newText
      );
      setQueuedInputs((prev) =>
        prev.map((item) => (item.id === targetId ? { ...item, text: newText } : item))
      );
      setEditingQueueId(null);
      const restored = stashedDraft;
      setStashedDraft('');
      return restored;
    },
    [projectName, editingQueueId, stashedDraft]
  );

  const removeQueuedInput = useCallback(
    async (inputId) => {
      const targetSessionId = sessionIdRef.current;
      if (!projectName || !targetSessionId || !inputId) return;
      await agentaSessionsApi.removePendingInput(projectName, targetSessionId, inputId);
      setQueuedInputs((prev) => prev.filter((i) => i.id !== inputId));
    },
    [projectName]
  );

  const sendQueuedNow = useCallback(
    async (inputId) => {
      const targetSessionId = sessionIdRef.current;
      if (!projectName || !targetSessionId || !inputId) return;
      const ok = await agentaSessionsApi.sendPendingInputNow(projectName, targetSessionId, inputId);
      if (ok) {
        setRemoteRunning(true);
      }
      setQueuedInputs((prev) => prev.filter((i) => i.id !== inputId));
      syncFromServer(targetSessionId);
    },
    [projectName, syncFromServer]
  );

  const rewind = useCallback(
    (turn) => {
      if (statusRef.current === 'streaming' || statusRef.current === 'submitted') return null;
      const current = messagesRef.current;
      const idx = current.findIndex((m) => m.id === turn?.message?.id);
      if (idx < 0) return null;

      const isUser = turn.isUser;
      const sideEffects = scanSideEffects(current.slice(idx));
      const restoreText = isUser ? turn.text : undefined;

      const confirm = () => {
        const liveList = messagesRef.current;
        const liveIdx = liveList.findIndex((m) => m.id === turn.message.id);
        if (liveIdx < 0) return null;

        // Fork onto a clean server session ID seeded with strictly the kept history so
        // deleted server turns never remain in Agenta's transcript and syncFromServer
        // never resurrects rewound messages.
        const forkedSessionId = generateId('sess_');
        markAgentaSessionFresh(forkedSessionId);
        sessionIdRef.current = forkedSessionId;
        watermarkRef.current = 0;
        updateActiveTurnId(null);
        setSettledGateIds(new Set());
        setQueuedInputs([]);
        setTurnsUsageMap(new Map());
        setFreshTick((n) => n + 1);

        if (isUser) {
          const truncated = liveList.slice(0, liveIdx);
          messagesRef.current = truncated;
          writeCachedMessages(projectName, forkedSessionId, truncated, 0);
          setMessages(truncated);
          onSessionIdChangeRef.current?.(forkedSessionId);
          return forkedSessionId;
        }

        const priorUserIdx = liveList
          .slice(0, liveIdx)
          .findLastIndex((m) => m.role === 'user');
        if (priorUserIdx >= 0) {
          const userMsg = liveList[priorUserIdx];
          const priorText = (userMsg.parts || [])
            .filter((p) => p?.type === 'text')
            .map((p) => p.text)
            .join('\n');
          const priorFiles = (userMsg.parts || []).filter((p) => p?.type === 'file');
          const truncated = liveList.slice(0, priorUserIdx);
          messagesRef.current = truncated;
          writeCachedMessages(projectName, forkedSessionId, truncated, 0);
          setMessages(truncated);
          onSessionIdChangeRef.current?.(forkedSessionId);
          void executeSend({
            text: priorText,
            prebuiltParts: priorFiles,
            sessionIdOverride: forkedSessionId,
          });
        } else {
          onSessionIdChangeRef.current?.(forkedSessionId);
        }
        return forkedSessionId;
      };

      return { sideEffects, restoreText, confirm };
    },
    [projectName, executeSend, updateActiveTurnId]
  );

  const busy = status === 'submitted' || status === 'streaming' || remoteRunning;
  const hitlPending =
    pendingApprovals.length > 0 ||
    pendingElicitations.length > 0 ||
    pendingConnections.length > 0 ||
    pendingSecrets.length > 0;

  const turns = useMemo(
    () =>
      buildTurnViewModels(messages, {
        busy,
        turnsById: turnsUsageMap,
        roster,
      }),
    [messages, busy, turnsUsageMap, roster]
  );
  const sessionTelemetry = useMemo(() => {
    const cap =
      typeof modelContextWindow === 'number' && modelContextWindow > 0
        ? modelContextWindow
        : 1048576;
    let latestTurnWithUsage = null;
    let cumulativeTokens = 0;
    let cumulativeCost = 0;
    let assistantTurnCount = 0;
    let sawCompaction = false;

    for (const t of turns) {
      if (t.isUser || t.hidden) continue;
      assistantTurnCount += 1;
      if (
        typeof t.copyText === 'string' &&
        t.copyText.includes('Automatic compaction finished; context was summarized')
      ) {
        sawCompaction = true;
      }
      if (t.usage) {
        latestTurnWithUsage = t;
        cumulativeTokens += Number(t.usage.total || 0);
        cumulativeCost += Number(t.usage.cost || 0);
      }
    }

    if (!latestTurnWithUsage?.usage) {
      return {
        context_window: cap,
        total_tokens: 0,
        usage_pct: 0,
        status: 'normal',
        session_cumulative_tokens: 0,
        session_cost_usd: 0,
        turn_count: assistantTurnCount,
        compacted: sawCompaction,
      };
    }

    const u = latestTurnWithUsage.usage;
    const steps = Array.isArray(latestTurnWithUsage.steps) ? latestTurnWithUsage.steps : [];
    const toolSteps = steps.filter((s) => s.kind === 'tool' || s.kind === 'client').length;
    const thoughtSteps = steps.filter((s) => s.kind === 'thought').length;
    const hasAnswerText =
      Array.isArray(latestTurnWithUsage.answerTexts) &&
      latestTurnWithUsage.answerTexts.length > 0;

    // Agenta's Pi extension sums token usage across all LLM calls in a multi-tool turn.
    // On a 1-call turn (`toolSteps === 0`), `u.total` is the exact context window occupancy.
    // On a multi-tool turn, divide by estimated LLM round-trips (bounded by uncached `input + output`
    // when prefix caching is active) so a 15-tool turn never reports 15x the real window size.
    let activeContextTokens = 0;
    if (toolSteps === 0) {
      activeContextTokens = Number(u.total || u.input + u.output || 0);
    } else {
      const estLlmCalls =
        thoughtSteps > 0
          ? Math.max(2, thoughtSteps + (hasAnswerText ? 1 : 0))
          : Math.max(2, Math.min(toolSteps + 1, Math.ceil(toolSteps / 2) + 1));
      const perCallAvg = Math.round(Number(u.total || 0) / estLlmCalls);
      const uncachedTurnSpan = Number(u.input || 0) + Number(u.output || 0);
      const prefixCacheActive = Number(u.total || 0) > uncachedTurnSpan * 1.25;
      activeContextTokens = prefixCacheActive
        ? Math.max(uncachedTurnSpan, perCallAvg)
        : perCallAvg;
    }
    activeContextTokens = Math.max(0, Math.min(cap, activeContextTokens));
    const rawPct = cap > 0 ? (activeContextTokens / cap) * 100 : 0;
    const usagePct = Math.round(rawPct * 10) / 10;

    return {
      context_window: cap,
      total_tokens: activeContextTokens,
      usage_pct: usagePct,
      status: usagePct >= 85 ? 'critical' : usagePct >= 70 ? 'warning' : 'normal',
      session_cumulative_tokens: cumulativeTokens,
      session_cost_usd: cumulativeCost,
      turn_count: assistantTurnCount,
      compacted: sawCompaction,
    };
  }, [turns, modelContextWindow]);

  return {
    messages,
    turns,
    sessionTelemetry,
    status,
    busy,
    remoteRunning,
    stopping,
    isHydrating,
    isEmpty: turns.filter((t) => !t.hidden).length === 0,
    hitlPending,
    pendingApprovals,
    approvalResponding,
    approvalError,
    pendingElicitations,
    pendingConnections,
    pendingSecrets,
    queuedInputs,
    editingQueueId,
    refusalBanner,
    clearRefusalBanner: () => setRefusalBanner(null),
    send: sendOrSteer,
    stop,
    rewind,
    respondApproval,
    approveAll,
    respondClientTool,
    beginQueueEdit,
    cancelQueueEdit,
    commitQueueEdit,
    removeQueuedInput,
    sendQueuedNow,
    revalidate: () => syncFromServer(sessionId, { force: true }),
  };
}
