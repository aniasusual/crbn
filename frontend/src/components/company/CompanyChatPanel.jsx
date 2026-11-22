import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { API_BASE_URL } from '../../config';
import {
  agentaSessionsApi,
  generateId,
} from '../../lib/agenta-chat-transport';
import { parseLeadingDepartmentMention } from '../../lib/company-mention-router';
import {
  isAgentaSessionFresh,
  markAgentaSessionFresh,
  useAgentaConversation,
} from '../../hooks/useAgentaConversation';
import {
  DEPARTMENT_DOCK_ITEMS,
  DepartmentSquircleIcon,
  getDepartmentMeta,
} from './DepartmentDock';
import {
  findModelInCatalog,
} from '../ReasoningEffortSelector';
import ComposerAdvancedMenu from '../ComposerAdvancedMenu';
import ContextGauge from '../ContextGauge';
import McpConnectModal from '../McpConnectModal';
import PluginsModal from '../PluginsModal';
import AgentaTurnRow from './chat/AgentaTurnRow';
import {
  AgentaApprovalDock,
  AgentaConnectionDock,
  AgentaElicitationDock,
  AgentaLocalModelNotice,
  AgentaModelSetupBanner,
  AgentaQueuedMessagesDock,
  AgentaSecretDock,
  AgentaSendRefusalBanner,
} from './chat/AgentaInteractionDocks';
import {
  upsertGatewayConnection,
  DEFAULT_INTEGRATION_PERMISSIONS,
} from './AgentaIntegrationsSection';
import '../AgentaEmbeddedView.css';
import './chat/AgentaChat.css';
import './CompanyChatPanel.css';

function mintFreshSessionId() {
  const id = `sess_${generateId().replace(/-/g, '').slice(0, 20)}`;
  markAgentaSessionFresh(id);
  return id;
}

const MENTION_TARGETS = DEPARTMENT_DOCK_ITEMS.map((item) => ({
  deptId: item.id,
  handle: item.mentionHandle,
  label: item.label,
  leadName: item.leadName,
  leadRole: item.leadRole,
}));


export default function CompanyChatPanel({
  projectName,
  activeDepartment = 'hq',
  onSelectDepartment,
  selectedModel,
  models = [],
  reasoningEffort = null,
  onSelectReasoningEffort = null,
  onOpenModelSelector = null,
  isEngineeringRunning = false,
  runningDepartments = {},
  cosNotificationSignal = null,
  onStatusChange = null,
  mcpState = null,
  onReloadMcp = null,
  pluginsState = null,
  onReloadPlugins = null,
  contextTelemetry = null,
}) {
  // Active company chat channel: defaults to 'hq' (Chief of Staff) throughout,
  // unless user explicitly selects a department channel pill or sends an @Department prompt.
  const [chatChannelDept, setChatChannelDept] = useState('hq');
  const [companyData, setCompanyData] = useState(null);
  const [liveSpec, setLiveSpec] = useState(null);
  const [specRefreshToken, setSpecRefreshToken] = useState(0);
  const [sessionIdByAgent, setSessionIdByAgent] = useState({});
  const [composerText, setComposerText] = useState('');
  const [stagedFiles, setStagedFiles] = useState([]);
  const [mentionQuery, setMentionQuery] = useState(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [bridgeNotices, setBridgeNotices] = useState([]);
  const [isMcpModalOpen, setIsMcpModalOpen] = useState(false);
  const [isPluginsModalOpen, setIsPluginsModalOpen] = useState(false);

  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);
  const messagesEndRef = useRef(null);

  // Hydrate saved session map per project
  useEffect(() => {
    if (!projectName) return;
    try {
      const raw = localStorage.getItem(`80degrees_agenta_active_sessions_${projectName}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          setSessionIdByAgent(parsed);
          return;
        }
      }
    } catch {}
    setSessionIdByAgent({});
  }, [projectName]);

  const refreshCompanyMetadata = useCallback(async () => {
    if (!projectName) return;
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company`
      );
      if (res.ok) {
        const data = await res.json();
        if (data?.company) {
          setCompanyData(data.company);
        }
      }
    } catch {}
  }, [projectName]);

  useEffect(() => {
    refreshCompanyMetadata();
  }, [refreshCompanyMetadata]);

  const roster = useMemo(() => {
    const live = Array.isArray(companyData?.agents) ? companyData.agents : [];
    const byId = new Map();
    for (const item of DEPARTMENT_DOCK_ITEMS) {
      if (!item.isEngineering) {
        byId.set(item.defaultAgent.id, { ...item.defaultAgent });
      }
    }
    for (const ag of live) {
      if (ag?.id) {
        byId.set(ag.id, { ...(byId.get(ag.id) || {}), ...ag });
      }
    }
    return Array.from(byId.values());
  }, [companyData?.agents]);

  const channelMeta = useMemo(
    () => getDepartmentMeta(chatChannelDept === 'engineering' ? 'hq' : chatChannelDept),
    [chatChannelDept]
  );

  // Resolve the concrete Agenta workflow agent for the active Company chat channel
  const activeAgent = useMemo(() => {
    for (const cand of channelMeta.candidateAgentIds || []) {
      const withWorkflow = roster.find(
        (a) => a.id?.toLowerCase() === cand.toLowerCase() && a.workflowId
      );
      if (withWorkflow) return withWorkflow;
    }
    for (const cand of channelMeta.candidateAgentIds || []) {
      const match = roster.find((a) => a.id?.toLowerCase() === cand.toLowerCase());
      if (match) return match;
    }
    return roster.find((a) => a.id === 'ops') || channelMeta.defaultAgent;
  }, [roster, channelMeta]);

  const activeAgentId = activeAgent?.id || 'ops';
  const activeWorkflowId = activeAgent?.workflowId || null;
  const effectiveSessionId = sessionIdByAgent[activeAgentId] || null;

  const refreshSessionsList = useCallback(async () => {
    if (!projectName || !activeAgentId) return;
    const allList = await agentaSessionsApi
      .querySessions(projectName, {})
      .catch(() => []);
    const scoped = allList.filter(
      (s) =>
        s.agent_id === activeAgentId ||
        (activeWorkflowId && s.workflow_id === activeWorkflowId) ||
        (Array.isArray(s.references) &&
          s.references.some(
            (r) => r.id === activeAgentId || (activeWorkflowId && r.id === activeWorkflowId)
          ))
    );

    setSessionIdByAgent((prev) => {
      const existing = prev[activeAgentId];
      if (existing && isAgentaSessionFresh(existing)) return prev;
      if (existing && scoped.some((s) => s.session_id === existing)) return prev;
      if (scoped.length > 0 && scoped[0]?.session_id) {
        const next = { ...prev, [activeAgentId]: scoped[0].session_id };
        try {
          localStorage.setItem(
            `80degrees_agenta_active_sessions_${projectName}`,
            JSON.stringify(next)
          );
        } catch {}
        return next;
      }
      if (existing) return prev;
      return { ...prev, [activeAgentId]: mintFreshSessionId() };
    });
  }, [projectName, activeAgentId, activeWorkflowId]);

  useEffect(() => {
    refreshSessionsList();
  }, [refreshSessionsList]);

  // Fetch active agent spec for Agenta invoke payload & HITL docks
  useEffect(() => {
    if (!projectName || !activeAgentId) return;
    let cancelled = false;
    fetch(
      `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/agents/${encodeURIComponent(activeAgentId)}/spec`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.spec) {
          setLiveSpec(data.spec);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectName, activeAgentId, specRefreshToken]);

  const handleAlwaysAllowTool = useCallback(
    async (toolName) => {
      if (!projectName || !activeAgentId || !toolName) return;
      const prevRunner =
        liveSpec?.runner && typeof liveSpec.runner === 'object' ? liveSpec.runner : {};
      const prevPerms =
        prevRunner.permissions && typeof prevRunner.permissions === 'object'
          ? prevRunner.permissions
          : {};
      const prevRules =
        prevPerms.rules && typeof prevPerms.rules === 'object' && !Array.isArray(prevPerms.rules)
          ? prevPerms.rules
          : {};
      const nextRunner = {
        ...prevRunner,
        permissions: {
          ...prevPerms,
          default: liveSpec?.permissionPolicy || prevPerms.default || 'allow_reads',
          rules: {
            ...prevRules,
            [toolName.toLowerCase()]: 'allow',
          },
        },
      };
      await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          projectName
        )}/company/agents/${encodeURIComponent(activeAgentId)}/spec`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...liveSpec, runner: nextRunner }),
        }
      ).catch(() => {});
      setSpecRefreshToken((n) => n + 1);
    },
    [projectName, activeAgentId, liveSpec]
  );

  const conversation = useAgentaConversation({
    projectName,
    agent: activeAgent,
    spec: liveSpec,
    sessionId: effectiveSessionId,
    roster,
    onCommittedRevision: () => setSpecRefreshToken((n) => n + 1),
    onAgentChanged: () => {
      refreshCompanyMetadata();
      setSpecRefreshToken((n) => n + 1);
    },
    onSessionListChanged: refreshSessionsList,
    onFilesChanged: () => setSpecRefreshToken((n) => n + 1),
    onAlwaysAllowTool: handleAlwaysAllowTool,
  });

  // Report live busy / HITL state up so the Apple OS Dock reflects active runs & pending approvals
  useEffect(() => {
    onStatusChange?.({
      department: chatChannelDept,
      busy: Boolean(conversation.busy),
      hitlCount: Number(conversation.pendingApprovals?.length || 0),
    });
  }, [
    chatChannelDept,
    conversation.busy,
    conversation.pendingApprovals?.length,
    onStatusChange,
  ]);

  // When Engineering Agent notifies Chief of Staff via `notify_chief_of_staff` tool, surface card & sync HQ session
  useEffect(() => {
    if (!cosNotificationSignal?.timestamp) return;
    setBridgeNotices((prev) => [
      ...prev.slice(-4),
      {
        id: `cos_wake_${cosNotificationSignal.timestamp}`,
        kind: 'from_engineering',
        title: 'Engineering notified Chief of Staff',
        subtitle: cosNotificationSignal.summary || 'Syncing department updates…',
        sessionId: cosNotificationSignal.sessionId,
      },
    ]);
    if (cosNotificationSignal.sessionId) {
      setSessionIdByAgent((prev) => ({
        ...prev,
        ops: cosNotificationSignal.sessionId,
      }));
    }
    refreshSessionsList();
  }, [cosNotificationSignal, refreshSessionsList]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [conversation.turns.length, conversation.busy, bridgeNotices.length]);

  const effectiveModelId = useMemo(
    () => String(selectedModel || liveSpec?.modelId || '').trim(),
    [selectedModel, liveSpec?.modelId]
  );

  const currentModelObj = useMemo(
    () => findModelInCatalog(models, effectiveModelId),
    [models, effectiveModelId]
  );

  const modelBlocked = useMemo(() => {
    if (!liveSpec && !selectedModel) return false;
    return !effectiveModelId;
  }, [liveSpec, selectedModel, effectiveModelId]);

  const isLocalOnlyModel = useMemo(() => {
    if (liveSpec?.isLocalOnlyModel) return true;
    if (!effectiveModelId) return false;
    const prov = effectiveModelId.split('/')[0]?.toLowerCase();
    return ['ollama', 'llama.cpp', 'lm-studio', 'apple'].includes(prov);
  }, [liveSpec?.isLocalOnlyModel, effectiveModelId]);

  // Filtered @mention autocomplete options
  const filteredMentions = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return MENTION_TARGETS.filter(
      (m) =>
        m.handle.toLowerCase().includes(q) ||
        m.label.toLowerCase().includes(q) ||
        m.leadName.toLowerCase().includes(q)
    );
  }, [mentionQuery]);

  const handleComposerChange = (e) => {
    const val = e.target.value;
    setComposerText(val);

    // Detect active `@query` token before cursor
    const cursor = e.target.selectionStart ?? val.length;
    const beforeCursor = val.slice(0, cursor);
    const atMatch = beforeCursor.match(/(?:^|\s)@([a-zA-Z0-9_-]*)$/);
    if (atMatch) {
      setMentionQuery(atMatch[1] || '');
      setMentionIdx(0);
    } else {
      setMentionQuery(null);
    }
  };

  const applyMentionSelection = (target) => {
    setMentionQuery(null);
    const cleaned = composerText.replace(/(?:^|\s)@[a-zA-Z0-9_-]*$/, ' ').trimStart();
    if (target.deptId === 'engineering') {
      setComposerText(`@Engineering ${cleaned}`);
    } else {
      setChatChannelDept(target.deptId);
      if (target.deptId !== activeDepartment) {
        onSelectDepartment?.(target.deptId);
      }
      setComposerText(cleaned);
    }
    setTimeout(() => textareaRef.current?.focus(), 20);
  };

  const handleStartNewThread = useCallback(() => {
    const fresh = mintFreshSessionId();
    setSessionIdByAgent((prev) => ({ ...prev, [activeAgentId]: fresh }));
    setTimeout(() => textareaRef.current?.focus(), 20);
  }, [activeAgentId]);

  const handleSaveVaultSecretFromDock = useCallback(
    async ({ envName, slug, value }) => {
      if (!projectName || !activeAgentId) return;
      const existingCustom = Array.isArray(liveSpec?.customSecrets)
        ? liveSpec.customSecrets
        : [];
      const nextCustom = [
        ...existingCustom.filter((c) => c?.env_name !== envName),
        { env_name: envName, secret_slug: slug },
      ];
      await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          projectName
        )}/company/agents/${encodeURIComponent(activeAgentId)}/spec`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...liveSpec,
            customSecrets: nextCustom,
            newVaultSecret: { name: envName, slug, value },
          }),
        }
      ).catch(() => {});
      setSpecRefreshToken((n) => n + 1);
    },
    [projectName, activeAgentId, liveSpec]
  );

  const handleConnectedIntegrationFromDock = useCallback(
    async ({ providerKey, integrationKey, connectionSlug }) => {
      if (!projectName || !activeAgentId || !connectionSlug) return;
      const existingTools = Array.isArray(liveSpec?.tools) ? liveSpec.tools : [];
      const nextTools = upsertGatewayConnection(existingTools, {
        provider: providerKey || 'composio',
        integration: integrationKey,
        connection: connectionSlug,
        permissions: { ...DEFAULT_INTEGRATION_PERMISSIONS },
      });
      await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          projectName
        )}/company/agents/${encodeURIComponent(activeAgentId)}/spec`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...liveSpec, tools: nextTools }),
        }
      ).catch(() => {});
      setSpecRefreshToken((n) => n + 1);
    },
    [projectName, activeAgentId, liveSpec]
  );

  const handleSend = useCallback(
    async (overridePrompt) => {
      const rawInput = (
        typeof overridePrompt === 'string' ? overridePrompt : composerText
      ).trim();
      const filesToSend = typeof overridePrompt === 'string' ? [] : stagedFiles;
      if (!rawInput && filesToSend.length === 0) return;

      setMentionQuery(null);

      if (conversation.editingQueueId) {
        const restored = await conversation.commitQueueEdit(rawInput);
        setComposerText(restored || '');
        return;
      }

      const { targetDept, cleanText } = parseLeadingDepartmentMention(rawInput);

      // 1. `@Engineering <task>` -> Dispatches to local pi-harness in parallel!
      if (targetDept === 'engineering') {
        if (typeof overridePrompt !== 'string') {
          setComposerText('');
          setStagedFiles([]);
        }
        try {
          const res = await fetch(
            `${API_BASE_URL}/api/projects/${encodeURIComponent(
              projectName
            )}/company/dispatch-engineering`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ prompt: cleanText }),
            }
          );
          const data = await res.json().catch(() => ({}));
          setBridgeNotices((prev) => [
            ...prev.slice(-4),
            {
              id: `eng_dispatch_${Date.now()}`,
              kind: 'to_engineering',
              title: data.dispatched
                ? 'Dispatched to Engineering Agent in parallel'
                : 'Could not dispatch to Engineering Agent',
              subtitle: data.dispatched ? cleanText : data.reason || 'Check connection',
            },
          ]);
        } catch {}
        return;
      }

      // 2. `@Product | @Growth | @Sales | @Support | @Finance | @HQ` -> Switch channel if needed
      if (targetDept && targetDept !== chatChannelDept) {
        setChatChannelDept(targetDept);
        onSelectDepartment?.(targetDept);
        // If switching channel mid-send, dispatch via backend API for immediate parallel execution
        const targetMeta = getDepartmentMeta(targetDept);
        const targetAgent =
          roster.find((a) =>
            targetMeta.candidateAgentIds?.includes(a.id)
          ) || targetMeta.defaultAgent;
        if (typeof overridePrompt !== 'string') {
          setComposerText('');
          setStagedFiles([]);
        }
        let sid = sessionIdByAgent[targetAgent.id];
        if (!sid) {
          sid = mintFreshSessionId();
          setSessionIdByAgent((prev) => ({ ...prev, [targetAgent.id]: sid }));
        }
        // Defer one microtask so `useAgentaConversation` binds the newly selected agent
        setTimeout(() => {
          conversation
            .send({
              text: cleanText,
              files: filesToSend,
              sessionIdOverride: sid,
            })
            .catch(() => {});
        }, 30);
        return;
      }

      if (typeof overridePrompt !== 'string') {
        setComposerText('');
        setStagedFiles([]);
      }

      let sidOverride = null;
      if (!effectiveSessionId && activeAgentId) {
        sidOverride = mintFreshSessionId();
        setSessionIdByAgent((prev) => ({ ...prev, [activeAgentId]: sidOverride }));
      }

      try {
        await conversation.send({
          text: cleanText,
          files: filesToSend,
          ...(sidOverride ? { sessionIdOverride: sidOverride } : {}),
        });
      } catch {}
    },
    [
      composerText,
      stagedFiles,
      conversation,
      projectName,
      chatChannelDept,
      onSelectDepartment,
      roster,
      sessionIdByAgent,
      effectiveSessionId,
      activeAgentId,
    ]
  );

  const starterPrompts = useMemo(() => {
    if (chatChannelDept === 'hq') {
      return [
        'Summarize company status and coordinate next milestones across teams',
        'Plan a feature launch across @Product, @Engineering, and @Growth',
        'Review open tasks and priorities on our Executive HQ dashboard',
      ];
    }
    return [
      `Update our ${channelMeta.shortLabel} dashboard with concrete next deliverables`,
      `Draft our primary ${channelMeta.shortLabel.toLowerCase()} strategy based on the current codebase`,
    ];
  }, [chatChannelDept, channelMeta.shortLabel]);

  const connectedMcpCount = Array.isArray(mcpState?.servers)
    ? mcpState.servers.filter((s) => !s.disabled).length
    : 0;
  const activePluginsCount = Array.isArray(pluginsState?.plugins)
    ? pluginsState.plugins.filter((p) => p.enabled && !p.shadowed).length
    : 0;

  const statusVariant = modelBlocked
    ? 'awaiting_human'
    : conversation.hitlPending
    ? 'awaiting_human'
    : conversation.busy
    ? 'generating'
    : 'online';

  const statusText = modelBlocked
    ? 'No model selected · Choose a model to run this agent'
    : conversation.hitlPending
    ? `${channelMeta.leadName} is awaiting human response`
    : conversation.busy
    ? `${channelMeta.leadName} is generating...`
    : `${channelMeta.leadName} is online`;

  return (
    <div className="co-chat ag-bb-theme-dark">
      {/* Top Chip Bar in the outer gap above the curved chat window */}
      <div className="co-chat__top-bar">
        <div className="co-chat__channels" role="tablist" aria-label="Company channels">
          {DEPARTMENT_DOCK_ITEMS.filter((i) => !i.isEngineering).map((item) => {
            const isRunning = Boolean(runningDepartments[item.id]);
            const isActive = chatChannelDept === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`co-chat__channel-pill ${
                  isActive ? 'co-chat__channel-pill--active' : ''
                }`}
                onClick={() => {
                  setChatChannelDept(item.id);
                  onSelectDepartment?.(item.id);
                }}
              >
                <span
                  className={`co-chat__channel-dot ${
                    isRunning || (conversation.busy && isActive)
                      ? 'co-chat__channel-dot--busy'
                      : isActive
                      ? 'co-chat__channel-dot--online'
                      : ''
                  }`}
                />
                <span>{item.id === 'hq' ? 'HQ' : item.shortLabel}</span>
              </button>
            );
          })}
        </div>

        <div className="co-chat__header-right">
          <button
            type="button"
            className="co-chat__action-btn"
            onClick={handleStartNewThread}
            title="Start a fresh conversation thread"
          >
            <span>+ New</span>
          </button>
        </div>
      </div>

      {/* Curved Window Container (Matches ChatPanel.jsx) */}
      <div className="co-chat__window">
        {/* Conversation Stream */}
        <div className="co-chat__stream">
          {conversation.turns.length === 0 && !conversation.busy && bridgeNotices.length === 0 && (
            <div className="chat-panel__empty-state">
              <div className="chat-panel__empty-sparkle">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
                </svg>
              </div>
              <div className="chat-panel__empty-title">
                Talk to {channelMeta.leadName}
              </div>
              <div className="chat-panel__empty-desc">
                {chatChannelDept === 'hq'
                  ? 'Coordinate strategy, update department dashboards, or type @Growth, @Product, @Sales, or @Engineering to run tasks in parallel.'
                  : `Direct ${channelMeta.leadName} to produce deliverables and update agent-files/dashboards/${channelMeta.id}.json.`}
              </div>
              <div className="chat-panel__empty-suggestions">
                {starterPrompts.map((prompt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className="chat-panel__empty-suggestion-pill"
                    onClick={() => handleSend(prompt)}
                  >
                    <span className="chat-panel__empty-suggestion-arrow">↳</span>
                    <span>{prompt}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {conversation.turns.map((turn) => (
            <AgentaTurnRow
              key={turn.id}
              turn={turn}
              agent={activeAgent}
              waitingOnUser={conversation.hitlPending}
              onRewind={null}
              onOpenFile={() => onSelectDepartment?.(channelMeta.id)}
              onOpenMcpSetup={() => onSelectDepartment?.(channelMeta.id)}
              onOpenModelSetup={() => onOpenModelSelector?.()}
            />
          ))}

          {/* Inline Parallel Bridge Notices (@Engineering or Engineering -> COS wakeups) */}
          {bridgeNotices.map((notice) => (
            <div key={notice.id} className="co-chat__bridge-card">
              <div className="co-chat__bridge-card-left">
                <DepartmentSquircleIcon id="engineering" size={24} />
                <div className="co-chat__bridge-card-text">
                  <span className="co-chat__bridge-card-title">{notice.title}</span>
                  <span className="co-chat__bridge-card-sub">{notice.subtitle}</span>
                </div>
              </div>
              <button
                type="button"
                className="co-chat__bridge-jump"
                onClick={() => onSelectDepartment?.('engineering')}
              >
                {isEngineeringRunning ? 'View live code' : 'Open Engineering'}
              </button>
            </div>
          ))}

          <div ref={messagesEndRef} />
        </div>

        {/* Agenta HITL Approval / Secret / OAuth / Queue Docks */}
        <div className="co-chat__docks">
          <AgentaQueuedMessagesDock
            queued={conversation.queuedInputs}
            editingId={conversation.editingQueueId}
            onSendNow={conversation.sendQueuedNow}
            onEdit={(item) => {
              const text = conversation.beginQueueEdit(item, composerText);
              setComposerText(text);
              setTimeout(() => textareaRef.current?.focus(), 20);
            }}
            onCancelEdit={() => {
              const restored = conversation.cancelQueueEdit();
              setComposerText(restored || '');
            }}
            onRemove={conversation.removeQueuedInput}
          />

          <AgentaApprovalDock
            approvals={conversation.pendingApprovals}
            roster={roster}
            responding={conversation.approvalResponding}
            errorText={conversation.approvalError}
            onRespond={conversation.respondApproval}
            onApproveAll={conversation.approveAll}
          />

          <AgentaSecretDock
            secrets={conversation.pendingSecrets}
            onSaveSecret={handleSaveVaultSecretFromDock}
            onSettle={conversation.respondClientTool}
          />

          <AgentaElicitationDock
            elicitations={conversation.pendingElicitations}
            onSettle={conversation.respondClientTool}
          />

          <AgentaConnectionDock
            projectName={projectName}
            connections={conversation.pendingConnections}
            onSettle={conversation.respondClientTool}
            onConnectedIntegration={handleConnectedIntegrationFromDock}
            onOpenIntegrationsDrawer={() => onSelectDepartment?.(channelMeta.id)}
          />

          <AgentaLocalModelNotice
            isLocalOnly={isLocalOnlyModel}
            modelLabel={effectiveModelId}
            onSwitchModel={onOpenModelSelector}
          />

          <AgentaModelSetupBanner
            modelBlocked={modelBlocked}
            refusalBanner={conversation.refusalBanner}
            modelLabel={effectiveModelId}
            onOpenModelSetup={onOpenModelSelector}
            onRetryFailedText={(failedText) => {
              conversation.clearRefusalBanner();
              setComposerText(failedText);
              setTimeout(() => textareaRef.current?.focus(), 20);
            }}
            onDismissRefusal={conversation.clearRefusalBanner}
          />

          <AgentaSendRefusalBanner
            refusalBanner={conversation.refusalBanner}
            onRetryFailedText={(failedText) => {
              conversation.clearRefusalBanner();
              setComposerText(failedText);
              setTimeout(() => textareaRef.current?.focus(), 20);
            }}
            onDismissRefusal={conversation.clearRefusalBanner}
          />
        </div>

        {/* Unified Composer Input Area (Identical to ChatPanel.jsx) */}
        <div className="chat-panel__input-area co-chat__composer-wrap">
          {filteredMentions.length > 0 && (
            <div className="co-mention-menu" role="listbox" aria-label="Mention department lead">
              {filteredMentions.map((item, idx) => (
                <button
                  key={item.deptId}
                  type="button"
                  role="option"
                  aria-selected={idx === mentionIdx}
                  className={`co-mention-menu__item ${
                    idx === mentionIdx ? 'co-mention-menu__item--active' : ''
                  }`}
                  onClick={() => applyMentionSelection(item)}
                >
                  <div className="co-mention-menu__left">
                    <DepartmentSquircleIcon id={item.deptId} size={22} />
                    <span className="co-mention-menu__handle">{item.handle}</span>
                  </div>
                  <span className="co-mention-menu__role">{item.leadName}</span>
                </button>
              ))}
            </div>
          )}

          {/* Status Strip above input box (Matches ChatPanel.jsx) */}
          <div className={`chat-panel__status-strip chat-panel__status-strip--${statusVariant}`}>
            <span className="chat-panel__status-strip-text">{statusText}</span>
            {modelBlocked && (
              <button
                type="button"
                className="chat-panel__reconnect-btn"
                onClick={() => onOpenModelSelector?.()}
                title="Choose or connect a model"
              >
                <span>✦ Select model</span>
              </button>
            )}
          </div>

          {stagedFiles.length > 0 && (
            <div className="co-composer__staged">
              {stagedFiles.map((f, idx) => (
                <span key={`${f.name}-${idx}`} className="co-composer__file-chip">
                  <span>{f.name}</span>
                  <button
                    type="button"
                    className="co-composer__file-remove"
                    onClick={() =>
                      setStagedFiles((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    ✕
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="chat-panel__input-wrapper">
            <textarea
              ref={textareaRef}
              className="chat-panel__input"
              rows={2}
              value={composerText}
              onChange={handleComposerChange}
              onKeyDown={(e) => {
                if (filteredMentions.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setMentionIdx((i) => (i + 1) % filteredMentions.length);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setMentionIdx(
                      (i) => (i - 1 + filteredMentions.length) % filteredMentions.length
                    );
                    return;
                  }
                  if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault();
                    applyMentionSelection(filteredMentions[mentionIdx]);
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setMentionQuery(null);
                    return;
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={
                conversation.busy
                  ? `Queue follow-up for ${channelMeta.leadName}…`
                  : chatChannelDept === 'hq'
                  ? 'Ask Chief of Staff, or type @ to message a Department Lead…'
                  : `Message ${channelMeta.leadName} (or type @HQ for Chief of Staff)…`
              }
            />

            <div className="chat-panel__input-footer">
              <div className="chat-panel__input-footer-left">
                <button
                  type="button"
                  className="chat-panel__attach-btn"
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach media or files"
                  aria-label="Attach files"
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                  </svg>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const picked = Array.from(e.target.files || []);
                    if (picked.length > 0) {
                      setStagedFiles((prev) => [...prev, ...picked]);
                    }
                    e.target.value = '';
                  }}
                />

                <button
                  type="button"
                  className="chat-panel__attach-btn"
                  onClick={() => {
                    setComposerText((prev) =>
                      prev.endsWith(' ') || !prev ? `${prev}@` : `${prev} @`
                    );
                    setMentionQuery('');
                    setMentionIdx(0);
                    setTimeout(() => textareaRef.current?.focus(), 20);
                  }}
                  title="Mention a Department Lead (@)"
                  aria-label="Mention a Department Lead"
                >
                  @
                </button>

                <button
                  type="button"
                  className="chat-panel__model-pill"
                  onClick={() => onOpenModelSelector?.()}
                  title="Change active model"
                >
                  <span className="chat-panel__model-pill-icon">✦</span>
                  <span className="chat-panel__model-name">
                    {currentModelObj?.name || effectiveModelId || 'Select a model...'}
                  </span>
                  <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polyline points="6 9 12 15 18 9"></polyline>
                  </svg>
                </button>

                <ComposerAdvancedMenu
                  variant="chat"
                  modelObj={currentModelObj}
                  models={models}
                  selectedModel={effectiveModelId}
                  selectedEffort={reasoningEffort || liveSpec?.reasoningEffort}
                  onSelectEffort={onSelectReasoningEffort}
                  mcpCount={connectedMcpCount}
                  onOpenMcp={() => setIsMcpModalOpen(true)}
                  pluginsCount={activePluginsCount}
                  onOpenPlugins={() => setIsPluginsModalOpen(true)}
                />

                {chatChannelDept !== 'hq' && (
                  <span className="co-composer__target-pill">
                    <span>@{channelMeta.shortLabel}</span>
                    <button
                      type="button"
                      className="co-composer__target-reset"
                      onClick={() => setChatChannelDept('hq')}
                      title="Switch back to Chief of Staff"
                    >
                      ✕
                    </button>
                  </span>
                )}
              </div>

              <div className="chat-panel__input-footer-right">
                <span className="chat-panel__hint">
                  <kbd className="degrees-keycap">
                    {conversation.busy && !composerText.trim() && stagedFiles.length === 0 ? 'Esc' : '↵'}
                  </kbd>
                </span>
                {conversation.busy && !conversation.hitlPending ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {(composerText.trim() || stagedFiles.length > 0) && (
                      <button
                        type="button"
                        className="chat-panel__send chat-panel__send--queue"
                        onClick={() => handleSend()}
                        title="Queue message for next turn (↵)"
                        aria-label="Queue message"
                      >
                        <span>Queue</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="chat-panel__send chat-panel__send--stop"
                      onClick={conversation.stop}
                      disabled={conversation.stopping}
                      title="Stop agent (Esc)"
                      aria-label="Stop agent"
                    >
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
                        <rect x="5" y="5" width="14" height="14" rx="2" ry="2"></rect>
                      </svg>
                      <span>{conversation.stopping ? 'Stopping…' : 'Stop'}</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="chat-panel__send"
                    disabled={!composerText.trim() && stagedFiles.length === 0}
                    onClick={() => handleSend()}
                    title="Send message"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="12" y1="19" x2="12" y2="5"></line>
                      <polyline points="5 12 12 5 19 12"></polyline>
                    </svg>
                  </button>
                )}
              </div>
            </div>
          </div>

          <ContextGauge telemetry={contextTelemetry} />
        </div>
      </div>

      <McpConnectModal
        isOpen={isMcpModalOpen}
        onClose={() => setIsMcpModalOpen(false)}
        projectName={projectName}
        onReloadMcp={onReloadMcp}
      />

      <PluginsModal
        isOpen={isPluginsModalOpen}
        onClose={() => setIsPluginsModalOpen(false)}
        projectName={projectName}
        onReloadPlugins={onReloadPlugins}
      />
    </div>
  );
}
