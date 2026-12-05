import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { API_BASE_URL } from '../../../config';
import {
  describeApproval,
  describeBatchApprovals,
} from '../../../lib/agenta-tool-skin';

/* ==========================================================================
   1. QueuedMessagesDock (`QueuedMessagesDock.tsx` parity)
   ========================================================================== */
export function AgentaQueuedMessagesDock({
  queued = [],
  editingId = null,
  onSendNow,
  onEdit,
  onCancelEdit,
  onRemove,
}) {
  if (!Array.isArray(queued) || queued.length === 0) return null;

  return (
    <div className="ag-dock-card">
      <div className="ag-dock-card__eyebrow">
        <span>Queued messages ({queued.length})</span>
      </div>
      <div className="ag-queue-list">
        {queued.map((item) => {
          const isEditing = editingId === item.id;
          const isPromoted = item.state === 'promoted' || item.removable === false;
          return (
            <div key={item.id} className="ag-queue-row">
              <span className="ag-queue-row__text">
                {item.text || '(Attachment)'}
              </span>
              <div className="ag-dock-card__btn-group">
                {isPromoted ? (
                  <span className="ag-dock-card__eyebrow" style={{ margin: 0 }}>
                    Starting…
                  </span>
                ) : isEditing ? (
                  <button
                    type="button"
                    className="ag-dock-btn"
                    onClick={onCancelEdit}
                  >
                    Cancel edit
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="ag-dock-btn"
                      onClick={() => onSendNow?.(item.id)}
                      title="Interrupt current turn and run this now"
                    >
                      Send now
                    </button>
                    <button
                      type="button"
                      className="ag-dock-btn"
                      onClick={() => onEdit?.(item)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="ag-dock-btn ag-dock-btn--danger"
                      onClick={() => onRemove?.(item.id)}
                    >
                      Remove
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ==========================================================================
   2. ApprovalDock (`ApprovalCard.tsx` parity: Approve, Approve all, Deny,
      Redirect with note, Always Allow checkbox, Alt+G shortcut)
   ========================================================================== */
export function AgentaApprovalDock({
  approvals = [],
  roster = [],
  responding = false,
  errorText = null,
  onRespond,
  onApproveAll,
}) {
  const [showDetails, setShowDetails] = useState(false);
  const [alwaysAllow, setAlwaysAllow] = useState(false);
  const [redirectOpen, setRedirectOpen] = useState(false);
  const [redirectNote, setRedirectNote] = useState('');

  const front = approvals[0];

  useEffect(() => {
    setAlwaysAllow(false);
    setRedirectOpen(false);
    setRedirectNote('');
  }, [front?.approvalId]);

  // Alt+G keyboard shortcut for single-gate Approve (`LiveConversation` parity)
  useEffect(() => {
    if (!front || responding) return;
    const onKeyDown = (e) => {
      if (e.altKey && e.code === 'KeyG') {
        e.preventDefault();
        onRespond?.({
          approvalId: front.approvalId,
          approved: true,
          alwaysAllowToolName: alwaysAllow ? front.toolName : undefined,
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [front, responding, alwaysAllow, onRespond]);

  const preview = useMemo(
    () => (front ? describeApproval(front, roster) : null),
    [front, roster]
  );

  const batchItems = useMemo(
    () => (approvals.length > 1 ? describeBatchApprovals(approvals, roster) : []),
    [approvals, roster]
  );

  if (!front || !preview) return null;

  const isBatch = approvals.length > 1;
  const detailItems = isBatch ? batchItems : preview.items;

  return (
    <div className="ag-dock-card ag-dock-card--warning" role="region" aria-label="Approval required">
      <div className="ag-dock-card__eyebrow">
        <span>
          🛡 {preview.eyebrow}
          {isBatch ? ` · 1 of ${approvals.length}` : ''}
        </span>
        <span style={{ color: '#8e92a2', textTransform: 'none', fontWeight: 400 }}>
          Alt+G to approve
        </span>
      </div>

      <p className="ag-dock-card__sentence">{preview.sentence}</p>

      {detailItems.length > 0 && (
        <>
          <button
            type="button"
            className="ag-dock-card__details-toggle"
            onClick={() => setShowDetails((v) => !v)}
          >
            {showDetails
              ? '▾ Hide details'
              : `▸ Show ${isBatch ? `all ${approvals.length} pending actions` : 'arguments'}`}
          </button>

          {showDetails && (
            <div className="ag-dock-card__kv-list">
              {detailItems.map((row, idx) => (
                <div key={idx} className="ag-dock-card__kv-row">
                  <span className="ag-dock-card__kv-key">{row.label}</span>
                  <span className="ag-dock-card__kv-val">{row.value}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {!isBatch && (
        <label className="ag-dock-card__always-row">
          <input
            type="checkbox"
            checked={alwaysAllow}
            onChange={(e) => setAlwaysAllow(e.target.checked)}
          />
          <span>Always allow `{preview.toolName}` for this agent</span>
        </label>
      )}

      {redirectOpen && (
        <div style={{ display: 'flex', gap: '8px' }}>
          <input
            type="text"
            className="ag-dock-input"
            placeholder="Tell the agent what to do instead…"
            value={redirectNote}
            onChange={(e) => setRedirectNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && redirectNote.trim()) {
                e.preventDefault();
                onRespond?.({
                  approvalId: front.approvalId,
                  approved: false,
                  message: redirectNote.trim(),
                });
              }
            }}
          />
          <button
            type="button"
            className="ag-dock-btn ag-dock-btn--primary"
            disabled={responding || !redirectNote.trim()}
            onClick={() =>
              onRespond?.({
                approvalId: front.approvalId,
                approved: false,
                message: redirectNote.trim(),
              })
            }
          >
            Send redirect
          </button>
        </div>
      )}

      {errorText && (
        <div style={{ fontSize: '11.5px', color: 'var(--status-red-fg)' }}>{errorText}</div>
      )}

      <div className="ag-dock-card__actions">
        <div className="ag-dock-card__btn-group">
          <button
            type="button"
            className="ag-dock-btn ag-dock-btn--danger"
            disabled={responding}
            onClick={() =>
              onRespond?.({
                approvalId: front.approvalId,
                approved: false,
              })
            }
          >
            Deny
          </button>
          <button
            type="button"
            className="ag-dock-btn"
            disabled={responding}
            onClick={() => setRedirectOpen((v) => !v)}
          >
            {redirectOpen ? 'Cancel redirect' : 'Redirect…'}
          </button>
        </div>

        <div className="ag-dock-card__btn-group">
          {isBatch && (
            <button
              type="button"
              className="ag-dock-btn"
              disabled={responding}
              onClick={() =>
                onRespond?.({
                  approvalId: front.approvalId,
                  approved: true,
                })
              }
            >
              Approve this
            </button>
          )}
          <button
            type="button"
            className="ag-dock-btn ag-dock-btn--primary"
            disabled={responding}
            onClick={() => {
              if (isBatch) {
                onApproveAll?.(approvals.map((a) => a.approvalId));
              } else {
                onRespond?.({
                  approvalId: front.approvalId,
                  approved: true,
                  alwaysAllowToolName: alwaysAllow ? front.toolName : undefined,
                });
              }
            }}
          >
            {responding
              ? 'Resuming…'
              : isBatch
              ? `Approve all (${approvals.length})`
              : 'Approve'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================
   3. ElicitationDock (`ElicitationDock.tsx` parity: multi-question stepper,
      single/multi-select options, digit keys 1-9, free-text answer)
   ========================================================================== */
function parseSchemaOptions(prop = {}) {
  if (Array.isArray(prop.oneOf)) {
    return prop.oneOf
      .filter((o) => o && typeof o === 'object' && o.const !== undefined)
      .map((o) => ({
        label: o.title || String(o.const),
        value: String(o.const),
        description: o.description || '',
      }));
  }
  if (Array.isArray(prop.enum)) {
    return prop.enum.map((v) => ({
      label: String(v),
      value: String(v),
      description: '',
    }));
  }
  if (prop.type === 'boolean') {
    return [
      { label: 'Yes', value: 'true', description: '' },
      { label: 'No', value: 'false', description: '' },
    ];
  }
  return [];
}

function normalizeQuestions(input = {}) {
  // 1. Real Agenta MCP Elicitation shape: `{ message, requestedSchema: { type: "object", properties } }`
  if (
    input?.requestedSchema &&
    typeof input.requestedSchema === 'object' &&
    input.requestedSchema.properties &&
    typeof input.requestedSchema.properties === 'object'
  ) {
    const entries = Object.entries(input.requestedSchema.properties);
    if (entries.length > 0) {
      return entries.map(([key, rawProp], idx) => {
        const prop = rawProp && typeof rawProp === 'object' ? rawProp : {};
        const isMulti = prop.type === 'array' && prop.items && typeof prop.items === 'object';
        const options = isMulti ? parseSchemaOptions(prop.items) : parseSchemaOptions(prop);
        const headerPrefix = idx === 0 && input.message ? `${input.message} — ` : '';
        const fieldLabel = prop.title || prop.description || key;
        return {
          id: key,
          fieldType: prop.type || 'string',
          question: `${headerPrefix}${fieldLabel}`,
          multiSelect: Boolean(isMulti),
          placeholder: prop.default !== undefined ? `Default: ${prop.default}` : `Enter ${key}…`,
          defaultValue: prop.default,
          options,
        };
      });
    }
  }

  // 2. Legacy array shape: `{ questions: [...] }`
  if (Array.isArray(input.questions) && input.questions.length > 0) {
    return input.questions.map((q, idx) => ({
      id: q.id || `q_${idx + 1}`,
      question: q.question || input.message || 'Please choose an option:',
      multiSelect: Boolean(q.multiSelect || q.multi),
      placeholder: q.placeholder || 'Type your answer…',
      options: Array.isArray(q.options)
        ? q.options.map((opt) =>
            typeof opt === 'string'
              ? { label: opt, value: opt, description: '' }
              : {
                  label: opt.label || opt.value || 'Option',
                  value: opt.value || opt.label || 'Option',
                  description: opt.description || '',
                }
          )
        : [],
    }));
  }

  return [
    {
      id: 'answer',
      question: input.message || input.question || 'The agent has a question for you:',
      multiSelect: Boolean(input.multiSelect),
      placeholder: 'Type your answer…',
      options: Array.isArray(input.options)
        ? input.options.map((opt) =>
            typeof opt === 'string'
              ? { label: opt, value: opt }
              : { label: opt.label || String(opt), value: opt.value || opt.label || String(opt) }
          )
        : [],
    },
  ];
}

export function AgentaElicitationDock({ elicitations = [], onSettle }) {
  const front = elicitations[0];
  const questions = useMemo(
    () => (front ? normalizeQuestions(front.input) : []),
    [front]
  );

  const [stepIdx, setStepIdx] = useState(0);
  const [answersById, setAnswersById] = useState({});
  const [customById, setCustomById] = useState({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setStepIdx(0);
    setAnswersById({});
    setCustomById({});
    setSubmitting(false);
  }, [front?.toolCallId]);

  if (!front || questions.length === 0) return null;

  const currentQ = questions[Math.min(stepIdx, questions.length - 1)];
  const selectedList = answersById[currentQ.id] || [];
  const customText = customById[currentQ.id] || '';
  const isLastStep = stepIdx >= questions.length - 1;

  const toggleOption = (val) => {
    setAnswersById((prev) => {
      const curr = prev[currentQ.id] || [];
      if (currentQ.multiSelect) {
        return {
          ...prev,
          [currentQ.id]: curr.includes(val)
            ? curr.filter((x) => x !== val)
            : [...curr, val],
        };
      }
      return {
        ...prev,
        [currentQ.id]: [val],
      };
    });
  };

  const handleSubmitAll = async () => {
    setSubmitting(true);
    const compiled = {};
    for (const q of questions) {
      const sel = answersById[q.id] || [];
      const free = (customById[q.id] || '').trim();
      const combined = [...sel, ...(free ? [free] : [])];
      let val = q.multiSelect
        ? combined
        : combined[0] ?? (q.defaultValue !== undefined ? q.defaultValue : '');
      if (q.fieldType === 'boolean' && typeof val === 'string') {
        val = val === 'true';
      } else if ((q.fieldType === 'number' || q.fieldType === 'integer') && val !== '') {
        const n = Number(val);
        if (!Number.isNaN(n)) val = n;
      }
      compiled[q.id] = val;
    }
    await onSettle?.({
      interactionId: front.interactionId,
      toolCallId: front.toolCallId,
      toolName: front.toolName,
      output: {
        action: 'accept',
        content: compiled,
      },
    });
    setSubmitting(false);
  };

  const handleDecline = async () => {
    setSubmitting(true);
    await onSettle?.({
      interactionId: front.interactionId,
      toolCallId: front.toolCallId,
      toolName: front.toolName,
      errorText: 'Skipped by user',
    });
    setSubmitting(false);
  };

  return (
    <div className="ag-dock-card" role="region" aria-label="Agent question">
      <div className="ag-dock-card__eyebrow">
        <span>
          Question from agent
          {questions.length > 1 ? ` · ${stepIdx + 1} of ${questions.length}` : ''}
        </span>
      </div>

      <p className="ag-dock-card__sentence">{currentQ.question}</p>

      {currentQ.options.length > 0 && (
        <div className="ag-elicit-options">
          {currentQ.options.map((opt, idx) => {
            const active = selectedList.includes(opt.value);
            return (
              <button
                key={opt.value}
                type="button"
                className={`ag-elicit-option ${active ? 'is-selected' : ''}`}
                onClick={() => toggleOption(opt.value)}
              >
                <span className="ag-elicit-keycap">{idx + 1}</span>
                <span style={{ flex: 1 }}>
                  <strong>{opt.label}</strong>
                  {opt.description ? ` — ${opt.description}` : ''}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <input
        type="text"
        className="ag-dock-input"
        placeholder={
          currentQ.options.length > 0
            ? 'Or type a custom answer…'
            : currentQ.placeholder
        }
        value={customText}
        onChange={(e) =>
          setCustomById((prev) => ({ ...prev, [currentQ.id]: e.target.value }))
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (isLastStep) handleSubmitAll();
            else setStepIdx((s) => s + 1);
          }
        }}
      />

      <div className="ag-dock-card__actions">
        <div className="ag-dock-card__btn-group">
          <button
            type="button"
            className="ag-dock-btn"
            disabled={submitting}
            onClick={handleDecline}
          >
            Skip
          </button>
          {stepIdx > 0 && (
            <button
              type="button"
              className="ag-dock-btn"
              disabled={submitting}
              onClick={() => setStepIdx((s) => s - 1)}
            >
              Back
            </button>
          )}
        </div>

        <div className="ag-dock-card__btn-group">
          {!isLastStep ? (
            <button
              type="button"
              className="ag-dock-btn ag-dock-btn--primary"
              onClick={() => setStepIdx((s) => s + 1)}
            >
              Next →
            </button>
          ) : (
            <button
              type="button"
              className="ag-dock-btn ag-dock-btn--primary"
              disabled={
                submitting ||
                (selectedList.length === 0 && !customText.trim())
              }
              onClick={handleSubmitAll}
            >
              {submitting ? 'Submitting…' : 'Submit answer'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================
   4. ConnectionDock (`ConnectionDock.tsx` parity: inline integration connect)
   ========================================================================== */
function resolveIntegrationConnectMode(hintedMode, authSchemes) {
  if (!Array.isArray(authSchemes) || authSchemes.length === 0) return hintedMode;
  const lower = authSchemes.map((s) => String(s || '').toLowerCase());
  const supportsOauth = lower.some((s) => s.includes('oauth'));
  const supportsApiKey = lower.some((s) => s.includes('api_key') || s.includes('basic'));
  if (hintedMode === 'oauth' && supportsOauth) return 'oauth';
  if (hintedMode === 'api_key' && supportsApiKey) return 'api_key';
  if (supportsOauth) return 'oauth';
  if (supportsApiKey) return 'api_key';
  return hintedMode;
}
function openExternalBrowser(targetUrl) {
  if (!targetUrl || typeof window === 'undefined') return;
  if (typeof window.crbnDesktop?.openExternal === 'function') {
    window.crbnDesktop.openExternal(targetUrl);
    return;
  }
  if (typeof window.require === 'function') {
    try {
      const { shell } = window.require('electron');
      if (shell?.openExternal) {
        shell.openExternal(targetUrl);
        return;
      }
    } catch {}
  }
  window.open(targetUrl, '_blank', 'noopener,noreferrer');
}

export function AgentaConnectionDock({
  projectName,
  connections = [],
  onSettle,
  onConnectedIntegration,
  onOpenIntegrationsDrawer,
}) {
  const front = connections[0];
  const [phase, setPhase] = useState('idle'); // 'idle' | 'connecting' | 'error'
  const [errorText, setErrorText] = useState(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [catalogMeta, setCatalogMeta] = useState(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const cleanupRef = useRef(null);
  const settledForIdRef = useRef(null);

  const integration = String(front?.input?.integration || '').trim().toLowerCase();
  const requestedSlug = String(front?.input?.slug || '').trim();
  const provider = String(front?.input?.provider || 'composio').trim() || 'composio';
  const hintedMode = front?.input?.mode === 'api_key' ? 'api_key' : 'oauth';
  const teardown = useCallback(() => {
    if (cleanupRef.current) {
      cleanupRef.current();
      cleanupRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => teardown();
  }, [teardown, front?.interactionId]);

  // Fetch integration catalog metadata (`name`, `logo`, `auth_schemes`) like `useConnectFlow.ts`
  useEffect(() => {
    setPhase('idle');
    setErrorText(null);
    setApiKeyInput('');
    setCatalogMeta(null);
    if (!projectName || !integration) return;
    let cancelled = false;
    setCatalogLoading(true);
    fetch(
      `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/tools/catalog/providers/${encodeURIComponent(
        provider
      )}/integrations/${encodeURIComponent(integration)}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.integration) {
          setCatalogMeta(data.integration);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectName, provider, integration]);

  if (!front) return null;

  const displayLabel =
    catalogMeta?.name ||
    (integration ? integration.charAt(0).toUpperCase() + integration.slice(1) : 'Integration');
  const resolvedMode = resolveIntegrationConnectMode(hintedMode, catalogMeta?.auth_schemes);
  const reason =
    front.input?.reason ||
    `Connect to ${displayLabel} to give your agent access to its tools.`;

  const finishSuccess = async (finalSlug) => {
    if (settledForIdRef.current === front.interactionId) return;
    teardown();
    try {
      await onConnectedIntegration?.({
        provider,
        integration,
        slug: finalSlug,
      });
    } catch (attachErr) {
      setPhase('error');
      setErrorText(
        attachErr instanceof Error
          ? attachErr.message
          : 'Connected account, but failed to attach it to the agent configuration.'
      );
      return;
    }
    settledForIdRef.current = front.interactionId;
    setPhase('idle');
    setErrorText(null);
    await onSettle?.({
      interactionId: front.interactionId,
      toolCallId: front.toolCallId,
      toolName: front.toolName,
      output: {
        connected: true,
        status: 'connected',
        provider,
        integration,
        slug: finalSlug,
        connection_slug: finalSlug,
      },
    });
  };

  const handleCancelConnecting = async () => {
    teardown();
    setPhase('idle');
    if (settledForIdRef.current === front.interactionId) return;
    settledForIdRef.current = front.interactionId;
    await onSettle?.({
      interactionId: front.interactionId,
      toolCallId: front.toolCallId,
      toolName: front.toolName,
      output: {
        connected: false,
        integration,
        reason: 'cancelled',
      },
    });
  };

  const handleDecline = async () => {
    teardown();
    if (settledForIdRef.current === front.interactionId) return;
    settledForIdRef.current = front.interactionId;
    await onSettle?.({
      interactionId: front.interactionId,
      toolCallId: front.toolCallId,
      toolName: front.toolName,
      output: {
        connected: false,
        integration,
        reason: 'declined',
      },
    });
  };

  const handleConnectInline = async () => {
    if (phase === 'connecting' || catalogLoading || !integration) return;
    if (resolvedMode === 'api_key' && !apiKeyInput.trim()) {
      setErrorText(`Enter an API key for ${displayLabel} to continue.`);
      return;
    }
    setErrorText(null);
    setPhase('connecting');

    // Never open a blank window.open('') — in Electron that spawns a desktop BrowserWindow instead of the system browser

    try {
      const baseToolsUrl = `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/tools`;

      // 1. Query connections scoped strictly to THIS integration via URL query params
      const queryParams = new URLSearchParams({
        provider_key: provider,
        integration_key: integration,
      });
      const queryRes = await fetch(
        `${baseToolsUrl}/connections/query?${queryParams.toString()}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }
      ).catch(() => null);
      const queryData = queryRes?.ok ? await queryRes.json().catch(() => null) : null;
      const rawList = Array.isArray(queryData?.connections) ? queryData.connections : [];
      // Defense-in-depth: strictly match integration_key === integration so another app's slug is never reused
      const matchingList = rawList.filter(
        (c) => String(c?.integration_key || '').toLowerCase() === integration
      );

      const validExisting =
        (requestedSlug
          ? matchingList.find(
              (c) =>
                c?.slug === requestedSlug &&
                c?.flags?.is_active !== false &&
                c?.flags?.is_valid === true
            )
          : null) ||
        matchingList.find(
          (c) => c?.flags?.is_active !== false && c?.flags?.is_valid === true && c?.slug
        );
      if (validExisting) {
        await finishSuccess(validExisting.slug);
        return;
      }

      // 2. Refresh a pending connection for THIS integration, or create a new one
      const pendingExisting =
        (requestedSlug
          ? matchingList.find((c) => c?.slug === requestedSlug && c?.id)
          : null) || matchingList.find((c) => c?.id && c?.slug);
      let createdConn = null;
      if (pendingExisting?.id && resolvedMode === 'oauth') {
        const refRes = await fetch(
          `${baseToolsUrl}/connections/${encodeURIComponent(pendingExisting.id)}/refresh`,
          { method: 'POST' }
        );
        if (refRes.ok) {
          const refData = await refRes.json().catch(() => null);
          createdConn = refData?.connection || null;
        }
      }

      if (!createdConn) {
        const slug =
          requestedSlug ||
          `${integration.replace(/[^a-z0-9-]+/g, '-')}-${Math.random()
            .toString(36)
            .slice(2, 6)}`;
        const createRes = await fetch(`${baseToolsUrl}/connections/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            connection: {
              slug,
              name: displayLabel,
              provider_key: provider,
              integration_key: integration,
              data: {
                auth_scheme: resolvedMode,
                ...(resolvedMode === 'api_key' && apiKeyInput.trim()
                  ? { api_key: apiKeyInput.trim() }
                  : {}),
              },
            },
          }),
        });
        if (!createRes.ok) {
          const errBody = await createRes.json().catch(() => ({}));
          const detailMsg =
            typeof errBody?.detail === 'string'
              ? errBody.detail
              : errBody?.detail?.message || `Connection failed (HTTP ${createRes.status})`;
          throw new Error(detailMsg);
        }
        const createData = await createRes.json();
        createdConn = createData?.connection;
      }

      const finalSlug = createdConn?.slug || requestedSlug || `${integration}_conn`;
      const connId = createdConn?.id;
      const redirectUrl = createdConn?.data?.redirect_url;

      // For API-key connections (no OAuth redirect_url), finish once valid
      if (typeof redirectUrl !== 'string' || !redirectUrl) {
        await finishSuccess(finalSlug);
        return;
      }

      openExternalBrowser(redirectUrl);
      let succeeded = false;

      const onMessage = (event) => {
        const d = event?.data;
        if (!d || d.type !== 'tools:oauth:complete') return;
        if (typeof d.slug === 'string' && d.slug !== finalSlug) return;
        if (
          typeof d.slug !== 'string' &&
          typeof d.integration === 'string' &&
          d.integration.toLowerCase() !== integration
        ) {
          return;
        }
        succeeded = true;
        void finishSuccess(finalSlug);
      };
      window.addEventListener('message', onMessage);

      const pollTimer = window.setInterval(async () => {
        if (succeeded) return;
        if (connId) {
          try {
            const checkRes = await fetch(
              `${baseToolsUrl}/connections/${encodeURIComponent(connId)}`
            );
            if (checkRes.ok) {
              const checkData = await checkRes.json().catch(() => null);
              const c = checkData?.connection;
              if (
                c?.flags?.is_valid === true &&
                c?.flags?.is_active !== false &&
                String(c?.integration_key || '').toLowerCase() === integration
              ) {
                succeeded = true;
                await finishSuccess(c.slug || finalSlug);
                return;
              }
            }
          } catch {}
        }
      }, 1000);

      const timeoutTimer = window.setTimeout(() => {
        if (!succeeded) {
          void handleCancelConnecting();
        }
      }, 180000);

      cleanupRef.current = () => {
        window.removeEventListener('message', onMessage);
        window.clearInterval(pollTimer);
        window.clearTimeout(timeoutTimer);
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection failed. Please try again.';
      setPhase('error');
      setErrorText(msg);
    }
  };

  return (
    <div className="ag-dock-card">
      <div className="ag-dock-card__eyebrow">
        <span>⇄ Connect {displayLabel}</span>
      </div>

      {phase === 'connecting' ? (
        <p className="ag-dock-card__sentence">
          Connecting {displayLabel}… finish signing in in your browser.
        </p>
      ) : phase === 'error' || errorText ? (
        <p className="ag-dock-card__sentence" style={{ color: 'var(--status-red-fg)' }}>
          {errorText || 'Connection failed.'}
        </p>
      ) : (
        <p className="ag-dock-card__sentence">{reason}</p>
      )}

      {phase !== 'connecting' && resolvedMode === 'api_key' && (
        <input
          type="password"
          className="ag-dock-input"
          placeholder={`Enter ${displayLabel} API key…`}
          value={apiKeyInput}
          onChange={(e) => setApiKeyInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && apiKeyInput.trim()) {
              e.preventDefault();
              handleConnectInline();
            }
          }}
        />
      )}
      <div className="ag-dock-card__actions">
        <div className="ag-dock-card__btn-group">
          {phase === 'connecting' ? (
            <button
              type="button"
              className="ag-dock-btn"
              onClick={handleCancelConnecting}
            >
              Cancel
            </button>
          ) : (
            <>
              <button
                type="button"
                className="ag-dock-btn"
                onClick={handleDecline}
              >
                Not now
              </button>
              {typeof onOpenIntegrationsDrawer === 'function' && (
                <button
                  type="button"
                  className="ag-dock-btn"
                  onClick={onOpenIntegrationsDrawer}
                >
                  Open Integrations
                </button>
              )}
            </>
          )}
        </div>
        {phase !== 'connecting' && (
          <button
            type="button"
            className="ag-dock-btn ag-dock-btn--primary"
            disabled={catalogLoading || (resolvedMode === 'api_key' && !apiKeyInput.trim())}
            onClick={handleConnectInline}
          >
            {catalogLoading
              ? 'Checking…'
              : phase === 'error' || errorText
              ? 'Retry'
              : `Connect ${displayLabel}`}
          </button>
        )}
      </div>
    </div>
  );
}

/* ==========================================================================
   5. SecretDock (`SecretRequestDock.tsx` parity: inline vault secret capture)
   ========================================================================== */
export function AgentaSecretDock({ secrets = [], onSaveSecret, onSettle }) {
  const front = secrets[0];
  const [secretValue, setSecretValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);

  if (!front) return null;
  const secretTitle = String(front.input?.name || front.input?.env_var || 'Secret').trim();
  const envName = String(front.input?.env_var || front.input?.name || 'SECRET_KEY')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, '_');
  const desc =
    front.input?.reason ||
    front.input?.description ||
    `Provide ${secretTitle} (${envName}) to store securely in the vault and continue.`;

  const handleSave = async () => {
    if (!secretValue.trim()) return;
    setSaving(true);
    setSaveError(null);
    try {
      const slug = secretTitle.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
      await onSaveSecret?.({
        envName,
        slug,
        value: secretValue.trim(),
      });
      await onSettle?.({
        interactionId: front.interactionId,
        toolCallId: front.toolCallId,
        toolName: front.toolName,
        output: {
          status: 'saved',
          configured: true,
          name: secretTitle,
          env_var: envName,
          secret_slug: slug,
        },
      });
      setSecretValue('');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save secret to Vault.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ag-dock-card">
      <div className="ag-dock-card__eyebrow">
        <span>🔑 Secret required · {envName}</span>
      </div>
      <p className="ag-dock-card__sentence">{desc}</p>
      {saveError && <p className="ag-dock-card__error">{saveError}</p>}
      <input
        type="password"
        className="ag-dock-input"
        placeholder={`Enter value for ${envName}…`}
        value={secretValue}
        onChange={(e) => setSecretValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && secretValue.trim()) {
            e.preventDefault();
            handleSave();
          }
        }}
      />
      <div className="ag-dock-card__actions">
        <button
          type="button"
          className="ag-dock-btn"
          disabled={saving}
          onClick={() =>
            onSettle?.({
              interactionId: front.interactionId,
              toolCallId: front.toolCallId,
              toolName: front.toolName,
              errorText: 'Secret skipped by user',
            })
          }
        >
          Decline
        </button>
        <button
          type="button"
          className="ag-dock-btn ag-dock-btn--primary"
          disabled={saving || !secretValue.trim()}
          onClick={handleSave}
        >
          {saving ? 'Saving…' : 'Save & Continue'}
        </button>
      </div>
    </div>
  );
}

/* ==========================================================================
   6. ModelSetupBanner & SendRefusalBanner
   ========================================================================== */
const MODEL_SETUP_ERROR_CODES = new Set([
  'model_not_selected',
  'model_key_missing',
  'provider_key_missing',
  'llm_key_missing',
  'no_api_key',
  'missing_api_key',
  'unregistered_target',
]);

export function isModelSetupRefusal(refusalBanner) {
  if (!refusalBanner) return false;
  if (refusalBanner.code && MODEL_SETUP_ERROR_CODES.has(refusalBanner.code)) {
    return true;
  }
  const msg = String(refusalBanner.message || '').toLowerCase();
  return (
    msg.includes('no api key') ||
    msg.includes('provider key') ||
    msg.includes('no usable credential') ||
    msg.includes('no model is configured')
  );
}

export function AgentaModelSetupBanner({
  modelBlocked = false,
  refusalBanner = null,
  modelLabel = '',
  onOpenModelSetup,
  onRetryFailedText,
  onDismissRefusal,
}) {
  const isModelRefusal = isModelSetupRefusal(refusalBanner);
  if (!modelBlocked && !isModelRefusal) return null;

  const message = isModelRefusal && refusalBanner?.message
    ? refusalBanner.message
    : modelLabel
    ? `Model "${modelLabel}" needs an authenticated provider in CRBN before this agent can run.`
    : 'Select a model once in CRBN — all Company agents inherit it automatically.';
  return (
    <div className="ag-dock-card ag-dock-card--warning">
      <div className="ag-dock-card__eyebrow">
        <span>⚡ Model setup required</span>
        {isModelRefusal && typeof onDismissRefusal === 'function' && (
          <button
            type="button"
            className="ag-turn-footer__btn"
            onClick={onDismissRefusal}
          >
            Dismiss
          </button>
        )}
      </div>
      <p className="ag-dock-card__sentence" style={{ fontSize: '12.5px' }}>
        {message}
      </p>
      <div className="ag-dock-card__actions">
        <div className="ag-dock-card__btn-group">
          {isModelRefusal &&
            refusalBanner?.failedText &&
            typeof onRetryFailedText === 'function' && (
              <button
                type="button"
                className="ag-dock-btn"
                onClick={() => onRetryFailedText(refusalBanner.failedText)}
              >
                Restore message
              </button>
            )}
        </div>
        {typeof onOpenModelSetup === 'function' && (
          <button
            type="button"
            className="ag-dock-btn ag-dock-btn--primary"
            onClick={onOpenModelSetup}
          >
            Select model in CRBN
          </button>
        )}
      </div>
    </div>
  );
}

export function AgentaLocalModelNotice({
  isLocalOnly = false,
  modelLabel = '',
  onSwitchModel,
}) {
  const [dismissedForModel, setDismissedForModel] = useState(null);
  if (!isLocalOnly || dismissedForModel === modelLabel) return null;

  return (
    <div className="ag-dock-card" style={{ borderColor: 'rgba(250, 204, 21, 0.25)' }}>
      <div className="ag-dock-card__eyebrow">
        <span>💻 Local laptop model active</span>
        <button
          type="button"
          className="ag-turn-footer__btn"
          onClick={() => setDismissedForModel(modelLabel)}
        >
          Dismiss
        </button>
      </div>
      <p className="ag-dock-card__sentence" style={{ fontSize: '12.5px' }}>
        {modelLabel ? `"${modelLabel}"` : 'This model'} runs on your computer and pauses when your laptop is off. Pick a cloud model for 24/7 scheduled runs.
      </p>
      {typeof onSwitchModel === 'function' && (
        <div className="ag-dock-card__actions">
          <div className="ag-dock-card__btn-group" />
          <button type="button" className="ag-dock-btn" onClick={onSwitchModel}>
            Switch model
          </button>
        </div>
      )}
    </div>
  );
}

export function AgentaSendRefusalBanner({
  refusalBanner = null,
  onRetryFailedText,
  onDismissRefusal,
}) {
  if (!refusalBanner || isModelSetupRefusal(refusalBanner)) return null;

  return (
    <div className="ag-dock-card">
      <div className="ag-dock-card__eyebrow">
        <span style={{ color: 'var(--status-red-fg)' }}>Message not sent</span>
        {typeof onDismissRefusal === 'function' && (
          <button
            type="button"
            className="ag-turn-footer__btn"
            onClick={onDismissRefusal}
          >
            Dismiss
          </button>
        )}
      </div>
      <p className="ag-dock-card__sentence" style={{ fontSize: '12.5px' }}>
        {refusalBanner.message || 'The server did not accept this message. Try sending again.'}
      </p>
      {refusalBanner.failedText && typeof onRetryFailedText === 'function' && (
        <div className="ag-dock-card__actions">
          <button
            type="button"
            className="ag-dock-btn"
            onClick={() => onRetryFailedText(refusalBanner.failedText)}
          >
            Restore message
          </button>
        </div>
      )}
    </div>
  );
}
