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
import AgentHierarchyDropdown from './AgentHierarchyDropdown';
import {
  findModelInCatalog,
} from '../ReasoningEffortSelector';
import ComposerAdvancedMenu from '../ComposerAdvancedMenu';
import ComposerStatusHeader from '../ComposerStatusHeader';
import ContextGauge from '../ContextGauge';
import McpConnectModal from '../McpConnectModal';
import ModelSelector from '../ModelSelector';
import PluginsModal from '../PluginsModal';
import SessionsDrawer from '../SessionsDrawer';
import AgentaTurnRow from './chat/AgentaTurnRow';
import {
  AgentaApprovalDock,
  AgentaConnectionDock,
  AgentaElicitationDock,
  AgentaLocalModelNotice,
  AgentaModelSetupBanner,
  AgentaSecretDock,
  AgentaSendRefusalBanner,
} from './chat/AgentaInteractionDocks';
import {
  bindIntegrationAcrossCompanyTeam,
  upsertGatewayConnection,
  DEFAULT_INTEGRATION_PERMISSIONS,
} from './AgentaIntegrationsSection';
import '../BlackboardPanel.css';
import './chat/AgentaChat.css';
import './CompanyChatPanel.css';

function mintFreshSessionId() {
  const id = `sess_${generateId().replace(/-/g, '').slice(0, 20)}`;
  markAgentaSessionFresh(id);
  return id;
}

function isAutomatedCompanySession(sessionRow) {
  const sid = String(sessionRow?.session_id || sessionRow?.id || '').trim();
  if (!sid) return false;
  if (sid.startsWith('auto_') || sid.startsWith('sub_') || sid.startsWith('sess_bench_')) return true;
  if (sessionRow?.origin === 'trigger') return true;
  // 32-char hyphenless hex IDs are minted by Agenta's NormalizerMiddleware for child subagent tool calls (`session_id: null`)
  if (/^[0-9a-f]{32}$/i.test(sid)) return true;
  const previewText = String(
    sessionRow?.last_message?.text || sessionRow?.name || sessionRow?.title || ''
  ).trim();
  if (
    /^\[(Company Event:|Engineering Agent Milestone|Blackboard Task Execution|Automated Release)/i.test(
      previewText
    )
  ) {
    return true;
  }
  return false;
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
  onSelectDepartment,
  selectedAgentId = null,
  onSelectAgentId = null,
  onNavigateToAgent = null,
  onCompanyAgentsLoaded = null,
  selectedModel,
  models = [],
  providers = [],
  onRefreshModels = null,
  reasoningEffort = null,
  onSelectReasoningEffort: _onSelectReasoningEffort = null,
  onOpenModelSelector: _onOpenModelSelector = null,
  isEngineeringRunning = false,
  runningDepartments: _runningDepartments = {},
  cosNotificationSignal = null,
  onStatusChange = null,
  mcpState = null,
  onReloadMcp = null,
  pluginsState = null,
  onReloadPlugins = null,
  isSessionsDrawerOpen = true,
  onToggleSessionsDrawer = null,
  onOpenFile = null,
  agentSpecSyncEvent = null,
  onAgentSpecSynced = null,
  initialCompanyData = null,
  initialKickoff = null,
  onKickoffConsumed = null,
}) {
  const [companyData, setCompanyData] = useState(initialCompanyData);
  const [specsByAgent, setSpecsByAgent] = useState({});
  const [isAgentModelSelectorOpen, setIsAgentModelSelectorOpen] = useState(false);
  const [specRefreshToken, setSpecRefreshToken] = useState(0);
  const [sessionIdByAgent, setSessionIdByAgent] = useState({});
  const [sessionsByScope, setSessionsByScope] = useState({});
  const [showAutomatedSessions, setShowAutomatedSessions] = useState(false);
  const [internalAgentId, setInternalAgentId] = useState('ops');
  const [composerText, setComposerText] = useState('');
  const [stagedFiles, setStagedFiles] = useState([]);
  const [mentionQuery, setMentionQuery] = useState(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [bridgeNotices, setBridgeNotices] = useState([]);
  const [isMcpModalOpen, setIsMcpModalOpen] = useState(false);
  const [isPluginsModalOpen, setIsPluginsModalOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);
  const messagesEndRef = useRef(null);
  const scrollContainerRef = useRef(null);
  const isUserScrolledRef = useRef(false);
  const searchInputRef = useRef(null);
  const sessionsFetchSeqRef = useRef(0);
  const manualBlankSessionByAgentRef = useRef({});

  // Clear cached per-agent session lists when switching projects
  useEffect(() => {
    setSpecsByAgent({});
    setSessionsByScope({});
    setShowAutomatedSessions(false);
    setInternalAgentId('ops');
    manualBlankSessionByAgentRef.current = {};
  }, [projectName]);
  // Hydrate saved session map per project (ignoring stale unused `sess_...` placeholders)
  useEffect(() => {
    if (!projectName) return;
    try {
      const raw = localStorage.getItem(`80degrees_agenta_active_sessions_${projectName}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const cleaned = {};
          for (const [k, v] of Object.entries(parsed)) {
            const trimmed = typeof v === 'string' ? v.trim() : '';
            if (
              trimmed &&
              !trimmed.startsWith('auto_') &&
              !trimmed.startsWith('sub_') &&
              !trimmed.startsWith('sess_bench_') &&
              !/^[0-9a-f]{32}$/i.test(trimmed)
            ) {
              cleaned[k] = trimmed;
            }
          }
          setSessionIdByAgent(cleaned);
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
          return;
        }
        if (data?.exists === false) {
          setCompanyData(null);
        }
      }
    } catch {}
  }, [projectName]);

  useEffect(() => {
    refreshCompanyMetadata();
  }, [refreshCompanyMetadata]);

  useEffect(() => {
    if (initialCompanyData) {
      setCompanyData(initialCompanyData);
    }
  }, [initialCompanyData]);

  const roster = useMemo(() => {
    const live = Array.isArray(companyData?.agents) ? companyData.agents : [];
    const byId = new Map();
    for (const item of DEPARTMENT_DOCK_ITEMS) {
      if (!item.isEngineering) {
        byId.set(item.defaultAgent.id, {
          ...item.defaultAgent,
          department: item.id,
        });
      }
      for (const spec of item.specialists || []) {
        if (spec?.id && !spec.isEngineering && !byId.has(spec.id)) {
          byId.set(spec.id, {
            ...spec,
            department: item.id === 'hq' ? spec.id : item.id,
          });
        }
      }
    }
    for (const ag of live) {
      if (ag?.id) {
        byId.set(ag.id, { ...(byId.get(ag.id) || {}), ...ag });
      }
    }
    return Array.from(byId.values());
  }, [companyData?.agents]);

  const requestedAgentId = String(selectedAgentId || internalAgentId || 'ops')
    .trim()
    .toLowerCase();

  // Resolve Chief of Staff (`ops`) as default fallback
  const cosAgent = useMemo(() => {
    const hqMeta = getDepartmentMeta('hq');
    for (const cand of hqMeta.candidateAgentIds || ['ops', 'cos']) {
      const lower = cand.toLowerCase();
      const withWf = roster.find(
        (a) => String(a.id || '').toLowerCase() === lower && Boolean(a.workflowId)
      );
      if (withWf) return withWf;
    }
    for (const cand of hqMeta.candidateAgentIds || ['ops', 'cos']) {
      const lower = cand.toLowerCase();
      const match = roster.find((a) => String(a.id || '').toLowerCase() === lower);
      if (match) return match;
    }
    return hqMeta.defaultAgent;
  }, [roster]);

  // Resolve active chat agent strictly from top-left switcher selection (defaulting to Chief of Staff)
  const activeAgent = useMemo(() => {
    if (!requestedAgentId || requestedAgentId === 'ops' || requestedAgentId === 'cos' || requestedAgentId === 'hq') {
      return cosAgent;
    }
    const exactWithWf = roster.find(
      (a) =>
        String(a.id || '').toLowerCase() === requestedAgentId &&
        !a.isEngineering &&
        a.id !== 'engineering' &&
        Boolean(a.workflowId)
    );
    if (exactWithWf) return exactWithWf;

    const exactMatch = roster.find(
      (a) =>
        String(a.id || '').toLowerCase() === requestedAgentId &&
        !a.isEngineering &&
        a.id !== 'engineering'
    );
    if (exactMatch) return exactMatch;

    const deptDockItem = DEPARTMENT_DOCK_ITEMS.find(
      (d) => !d.isEngineering && d.defaultAgent?.id?.toLowerCase() === requestedAgentId
    );
    if (deptDockItem) {
      for (const cand of deptDockItem.candidateAgentIds || []) {
        const lower = cand.toLowerCase();
        if (lower === 'ops' || lower === 'cos') continue;
        const found = roster.find((a) => String(a.id || '').toLowerCase() === lower);
        if (found) return found;
      }
      return deptDockItem.defaultAgent;
    }
    return cosAgent;
  }, [requestedAgentId, roster, cosAgent]);

  const activeAgentId = activeAgent?.id || 'ops';
  const activeWorkflowId = activeAgent?.workflowId || null;
  const liveSpec = specsByAgent[activeAgentId] || null;

  const agentDeptId = useMemo(() => {
    const lower = String(activeAgentId || 'ops').toLowerCase();
    if (lower === 'ops' || lower === 'cos') return 'hq';
    if (lower === 'product' || lower === 'lead-product') return 'product';
    if (
      lower === 'growth' ||
      lower === 'lead-growth' ||
      lower === 'creative' ||
      lower === 'copywriter' ||
      lower === 'changelog'
    ) {
      return 'growth';
    }
    if (lower === 'sales' || lower === 'lead-sales') return 'sales';
    if (lower === 'support' || lower === 'lead-customer') return 'support';
    if (lower === 'finance' || lower === 'lead-finance-ops') return 'finance';
    if (lower === 'qa') return 'engineering';
    return String(activeAgent?.department || 'hq').toLowerCase();
  }, [activeAgentId, activeAgent?.department]);

  const channelMeta = useMemo(
    () => getDepartmentMeta(agentDeptId === 'engineering' ? 'hq' : agentDeptId),
    [agentDeptId]
  );

  useEffect(() => {
    if (Array.isArray(companyData?.agents)) {
      onCompanyAgentsLoaded?.(companyData.agents);
    }
  }, [companyData?.agents, onCompanyAgentsLoaded]);

  const handleHierarchyNavigate = useCallback(
    (targetDept, targetAgentId, row) => {
      if (typeof onNavigateToAgent === 'function') {
        onNavigateToAgent(targetDept, targetAgentId, row);
        return;
      }
      const resolvedId = row?.id || targetAgentId || 'ops';
      if (typeof onSelectAgentId === 'function') {
        onSelectAgentId(resolvedId);
      } else {
        setInternalAgentId(resolvedId);
      }
    },
    [onNavigateToAgent, onSelectAgentId]
  );
  const sessionScopeKey = activeWorkflowId || activeAgentId;
  const effectiveSessionId = sessionIdByAgent[activeAgentId] || null;
  const scopedBucket = sessionsByScope[sessionScopeKey] || null;
  const activeAgentSessions = useMemo(() => {
    if (!scopedBucket) return [];
    if (Array.isArray(scopedBucket)) return scopedBucket;
    return showAutomatedSessions ? scopedBucket.all : scopedBucket.human;
  }, [scopedBucket, showAutomatedSessions]);
  const activeAutomatedCount =
    scopedBucket && !Array.isArray(scopedBucket) ? scopedBucket.automatedCount || 0 : 0;
  const persistActiveSessionsMap = useCallback(
    (nextMap) => {
      if (!projectName) return;
      try {
        localStorage.setItem(
          `80degrees_agenta_active_sessions_${projectName}`,
          JSON.stringify(nextMap)
        );
      } catch {}
    },
    [projectName]
  );

  const refreshSessionsList = useCallback(async () => {
    // Mirror Agenta's SessionsPane: hold back querying until the agent's workflowId UUID lands,
    // so we NEVER issue an unscoped project-wide session query that leaks other agents' sessions.
    if (!projectName || !activeAgentId || !activeWorkflowId) return;
    const mySeq = ++sessionsFetchSeqRef.current;
    const targetWorkflowId = activeWorkflowId;
    const targetAgentId = activeAgentId;
    const targetScopeKey = targetWorkflowId;

    const serverRows = await agentaSessionsApi
      .querySessions(projectName, {
        workflowId: targetWorkflowId,
        includeEnded: true,
        includeArchived: false,
        excludeTriggerOrigin: false,
        expandLastMessage: true,
      })
      .catch(() => null);

    if (mySeq !== sessionsFetchSeqRef.current || !Array.isArray(serverRows)) return;

    // Retain strictly sessions bound to this agent's workflowId
    const scoped = serverRows.filter((s) => {
      if (!s?.session_id) return false;
      if (s.workflow_id && s.workflow_id === targetWorkflowId) return true;
      if (
        Array.isArray(s.references) &&
        s.references.some((r) => r && typeof r === 'object' && r.id === targetWorkflowId)
      ) {
        return true;
      }
      return !s.workflow_id && s.agent_id === targetAgentId;
    });

    const nowIso = new Date().toISOString();
    const toDrawerItem = (s, automated) => {
      const modIso = s.updated_at || s.created_at || nowIso;
      const previewSub =
        typeof s.description === 'string' && s.description.trim()
          ? s.description.trim()
          : automated
          ? 'Automated run'
          : '';
      return {
        id: s.session_id,
        title: s.name || s.title || (automated ? 'Automated Run' : 'Agent Conversation'),
        modified: modIso,
        updatedAt: modIso,
        createdAt: s.created_at || modIso,
        isAutomated: automated,
        messageCount:
          typeof s.record_count === 'number' && s.record_count > 0 ? s.record_count : null,
        subtitle: previewSub,
      };
    };

    const humanRows = [];
    const allRows = [];
    let automatedCount = 0;
    for (const s of scoped) {
      const automated = isAutomatedCompanySession(s);
      const item = toDrawerItem(s, automated);
      allRows.push(item);
      if (automated) {
        automatedCount += 1;
      } else {
        humanRows.push(item);
      }
    }

    setSessionsByScope((prev) => ({
      ...prev,
      [targetScopeKey]: {
        human: humanRows,
        all: allRows,
        automatedCount,
      },
    }));

    setSessionIdByAgent((prev) => {
      const existing = prev[targetAgentId];
      if (existing && allRows.some((s) => s.id === existing)) {
        delete manualBlankSessionByAgentRef.current[targetAgentId];
        return prev;
      }
      if (existing && manualBlankSessionByAgentRef.current[targetAgentId] === existing) {
        return prev;
      }
      // Auto-select ONLY human conversations by default — never dump the user into a background child/event session!
      if (humanRows.length > 0 && humanRows[0]?.id) {
        const next = { ...prev, [targetAgentId]: humanRows[0].id };
        persistActiveSessionsMap(next);
        return next;
      }
      if (existing && isAgentaSessionFresh(existing)) return prev;
      const fresh = mintFreshSessionId();
      return { ...prev, [targetAgentId]: fresh };
    });
  }, [projectName, activeAgentId, activeWorkflowId, persistActiveSessionsMap]);

  // Auto-poll company metadata briefly if workflows are still provisioning (`activeWorkflowId === null`)
  useEffect(() => {
    if (!projectName || activeWorkflowId) return;
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      void refreshCompanyMetadata();
      if (attempts >= 8) {
        clearInterval(timer);
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [projectName, activeWorkflowId, refreshCompanyMetadata]);

  useEffect(() => {
    refreshSessionsList();
  }, [refreshSessionsList]);

  // Live project-watch subscription (mirrors Agenta's session list live invalidation)
  useEffect(() => {
    if (!projectName || !activeWorkflowId) return;
    let timer = null;
    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void refreshSessionsList();
      }, 450);
    };
    const conn = agentaSessionsApi.connectProjectWatch(projectName, {
      onEvent: (eventType) => {
        if (
          eventType === 'session-changed' ||
          eventType === 'workflow-changed' ||
          eventType === 'stream_changed' ||
          eventType === 'turn_changed' ||
          eventType === 'session_deleted' ||
          eventType === 'lifecycle'
        ) {
          scheduleRefresh();
        }
        if (eventType === 'workflow-changed' || eventType === 'agent_changed') {
          setSpecRefreshToken((n) => n + 1);
        }
      },
    });
    return () => {
      clearTimeout(timer);
      conn.close();
    };
  }, [projectName, activeWorkflowId, refreshSessionsList]);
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
          setSpecsByAgent((prev) => ({
            ...prev,
            [activeAgentId]: data.spec,
          }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectName, activeAgentId, specRefreshToken]);

  // Live 0ms sync when Model Settings (`AgentSpecPanel`) or WebSocket updates an agent's spec
  useEffect(() => {
    if (
      !agentSpecSyncEvent ||
      agentSpecSyncEvent.source === 'chat' ||
      !agentSpecSyncEvent.agentId ||
      !agentSpecSyncEvent.spec
    ) {
      return;
    }
    const targetId = String(agentSpecSyncEvent.agentId);
    const incoming = agentSpecSyncEvent.spec;
    setSpecsByAgent((prev) => ({
      ...prev,
      [targetId]: {
        ...(prev[targetId] || {}),
        ...incoming,
        agentId: targetId,
      },
    }));
    // If user reset `modelId: ''` to default or seeded first defaultModel, refresh authoritative `/spec`
    if (incoming.modelId === '') {
      setSpecRefreshToken((n) => n + 1);
    }
  }, [agentSpecSyncEvent]);

  const handleSelectAgentModel = useCallback(
    async (nextModelId) => {
      if (!projectName || !activeAgentId || !nextModelId) return;
      const hadDefaultBefore = Boolean(liveSpec?.defaultModelId);
      const optimisticSpec = {
        ...(liveSpec || {}),
        agentId: activeAgentId,
        modelId: nextModelId,
        provider: 'openai',
        namespace: 'custom',
        llm: null,
        hasCustomModel: true,
        defaultModelId: liveSpec?.defaultModelId || nextModelId,
      };
      setSpecsByAgent((prev) => ({
        ...prev,
        [activeAgentId]: optimisticSpec,
      }));
      onAgentSpecSynced?.(activeAgentId, optimisticSpec);
      try {
        const res = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(
            projectName
          )}/company/agents/${encodeURIComponent(activeAgentId)}/spec`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ modelId: nextModelId }),
          }
        );
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.spec) {
            setSpecsByAgent((prev) => ({
              ...prev,
              [activeAgentId]: data.spec,
            }));
            onAgentSpecSynced?.(activeAgentId, data.spec);
          }
          if (!hadDefaultBefore) {
            setSpecRefreshToken((n) => n + 1);
          }
        }
      } catch {}
    },
    [projectName, activeAgentId, liveSpec, onAgentSpecSynced]
  );

  const handleSelectAgentEffort = useCallback(
    async (nextEffort) => {
      if (!projectName || !activeAgentId) return;
      const optimisticEffortSpec = {
        ...(liveSpec || {}),
        agentId: activeAgentId,
        reasoningEffort: nextEffort || null,
      };
      setSpecsByAgent((prev) => ({
        ...prev,
        [activeAgentId]: optimisticEffortSpec,
      }));
      onAgentSpecSynced?.(activeAgentId, optimisticEffortSpec);
      try {
        const res = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(
            projectName
          )}/company/agents/${encodeURIComponent(activeAgentId)}/spec`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reasoningEffort: nextEffort || '' }),
          }
        );
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.spec) {
            setSpecsByAgent((prev) => ({
              ...prev,
              [activeAgentId]: data.spec,
            }));
            onAgentSpecSynced?.(activeAgentId, data.spec);
          }
        }
      } catch {}
    },
    [projectName, activeAgentId, liveSpec, onAgentSpecSynced]
  );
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
          body: JSON.stringify({ runner: nextRunner }),
        }
      ).catch(() => {});
      setSpecRefreshToken((n) => n + 1);
    },
    [projectName, activeAgentId, liveSpec]
  );

  const effectiveSpec = useMemo(() => {
    if (!liveSpec && !selectedModel) return null;
    const base = liveSpec && typeof liveSpec === 'object' ? liveSpec : {};
    if (selectedModel && !base.modelId) {
      return {
        ...base,
        modelId: selectedModel,
        namespace: base.namespace || 'custom',
        provider: base.provider || 'openai',
      };
    }
    return base;
  }, [liveSpec, selectedModel]);
  const effectiveModelId = useMemo(
    () => String(liveSpec?.modelId || liveSpec?.defaultModelId || selectedModel || '').trim(),
    [liveSpec?.modelId, liveSpec?.defaultModelId, selectedModel]
  );

  const currentModelObj = useMemo(
    () => findModelInCatalog(models, effectiveModelId),
    [models, effectiveModelId]
  );

  const handleStartNewThread = useCallback(() => {
    const fresh = mintFreshSessionId();
    if (activeAgentId) {
      manualBlankSessionByAgentRef.current[activeAgentId] = fresh;
    }
    setSessionIdByAgent((prev) => ({ ...prev, [activeAgentId]: fresh }));
    setTimeout(() => textareaRef.current?.focus(), 20);
  }, [activeAgentId]);

  const handleSwitchSession = useCallback(
    (targetSessionId) => {
      if (!targetSessionId || !activeAgentId) return;
      if (manualBlankSessionByAgentRef.current[activeAgentId] !== targetSessionId) {
        delete manualBlankSessionByAgentRef.current[activeAgentId];
      }
      setSessionIdByAgent((prev) => {
        const next = { ...prev, [activeAgentId]: targetSessionId };
        if (!isAgentaSessionFresh(targetSessionId)) {
          persistActiveSessionsMap(next);
        }
        return next;
      });
    },
    [activeAgentId, persistActiveSessionsMap]
  );

  const conversation = useAgentaConversation({
    projectName,
    agent: activeAgent,
    spec: effectiveSpec,
    sessionId: effectiveSessionId,
    modelContextWindow: currentModelObj?.context_tokens || 1048576,
    roster,
    onCommittedRevision: () => setSpecRefreshToken((n) => n + 1),
    onAgentChanged: () => {
      refreshCompanyMetadata();
      setSpecRefreshToken((n) => n + 1);
    },
    onSessionListChanged: refreshSessionsList,
    onFilesChanged: () => setSpecRefreshToken((n) => n + 1),
    onAlwaysAllowTool: handleAlwaysAllowTool,
    onSessionIdChange: handleSwitchSession,
  });
  // Report live busy / HITL state up so the Apple OS Dock reflects active runs & pending approvals
  useEffect(() => {
    onStatusChange?.({
      department: agentDeptId,
      busy: Boolean(conversation.busy),
      hitlCount: Number(conversation.pendingApprovals?.length || 0),
    });
  }, [
    agentDeptId,
    conversation.busy,
    conversation.pendingApprovals?.length,
    onStatusChange,
  ]);

  // When Engineering Agent notifies Chief of Staff via `notify_chief_of_staff` tool, surface card without hijacking human chat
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
    refreshSessionsList();
  }, [cosNotificationSignal, refreshSessionsList]);
  useEffect(() => {
    isUserScrolledRef.current = false;
    setShowScrollToBottom(false);
  }, [activeAgentId, effectiveSessionId]);
  useEffect(() => {
    if (!isUserScrolledRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [conversation.turns.length, conversation.busy, bridgeNotices.length]);

  const modelBlocked = useMemo(() => {
    if (!liveSpec && !selectedModel) return false;
    return !effectiveModelId;
  }, [liveSpec, selectedModel, effectiveModelId]);

  const isLocalOnlyModel = useMemo(() => {
    if (!effectiveModelId) return false;
    if (
      liveSpec?.modelId === effectiveModelId &&
      typeof liveSpec?.isLocalOnlyModel === 'boolean'
    ) {
      return liveSpec.isLocalOnlyModel;
    }
    const prov = effectiveModelId.split('/')[0]?.toLowerCase();
    return ['ollama', 'llama.cpp', 'lm-studio', 'apple'].includes(prov);
  }, [liveSpec?.modelId, liveSpec?.isLocalOnlyModel, effectiveModelId]);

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
    setComposerText(`${target.handle} ${cleaned}`);
    setTimeout(() => textareaRef.current?.focus(), 20);
  };

  const handleRenameSession = useCallback(
    async (targetSessionId, newTitle) => {
      if (!projectName || !targetSessionId || !newTitle?.trim()) return;
      const trimmed = newTitle.trim();
      setSessionsByScope((prev) => {
        const cur = prev[sessionScopeKey];
        if (!cur) return prev;
        const patchList = (arr = []) =>
          arr.map((s) => (s.id === targetSessionId ? { ...s, title: trimmed } : s));
        if (Array.isArray(cur)) {
          return { ...prev, [sessionScopeKey]: patchList(cur) };
        }
        return {
          ...prev,
          [sessionScopeKey]: {
            ...cur,
            human: patchList(cur.human),
            all: patchList(cur.all),
          },
        };
      });
      await agentaSessionsApi
        .setSessionHeader(projectName, {
          sessionId: targetSessionId,
          name: trimmed,
          agentId: activeAgentId,
          workflowId: activeWorkflowId,
        })
        .catch(() => {});
      await refreshSessionsList();
    },
    [projectName, sessionScopeKey, activeAgentId, activeWorkflowId, refreshSessionsList]
  );

  const handleDeleteSession = useCallback(
    async (targetSessionId) => {
      if (!projectName || !targetSessionId) return;
      setSessionsByScope((prev) => {
        const cur = prev[sessionScopeKey];
        if (!cur) return prev;
        const dropFrom = (arr = []) => arr.filter((s) => s.id !== targetSessionId);
        if (Array.isArray(cur)) {
          return { ...prev, [sessionScopeKey]: dropFrom(cur) };
        }
        const nextAll = dropFrom(cur.all);
        const nextHuman = dropFrom(cur.human);
        return {
          ...prev,
          [sessionScopeKey]: {
            human: nextHuman,
            all: nextAll,
            automatedCount: Math.max(0, nextAll.length - nextHuman.length),
          },
        };
      });
      await agentaSessionsApi.deleteSession(projectName, targetSessionId).catch(() => {});
      if (effectiveSessionId === targetSessionId) {
        handleStartNewThread();
      }
      await refreshSessionsList();
    },
    [projectName, sessionScopeKey, effectiveSessionId, handleStartNewThread, refreshSessionsList]
  );

  const handleStreamScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isAtBottom = distFromBottom < 60;
    isUserScrolledRef.current = !isAtBottom;
    setShowScrollToBottom(distFromBottom > 120);
  }, []);

  const handleScrollToBottomClick = useCallback(() => {
    isUserScrolledRef.current = false;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    setShowScrollToBottom(false);
  }, []);

  const drawerSessionsList = useMemo(() => {
    if (!effectiveSessionId) return activeAgentSessions;
    if (activeAgentSessions.some((s) => s.id === effectiveSessionId)) return activeAgentSessions;
    if (
      scopedBucket &&
      !Array.isArray(scopedBucket) &&
      Array.isArray(scopedBucket.all)
    ) {
      const selectedHiddenAuto = scopedBucket.all.find((s) => s.id === effectiveSessionId);
      if (selectedHiddenAuto) {
        return [selectedHiddenAuto, ...activeAgentSessions];
      }
    }
    if (!isAgentaSessionFresh(effectiveSessionId)) return activeAgentSessions;
    const nowIso = new Date().toISOString();
    return [
      {
        id: effectiveSessionId,
        title: 'New Conversation',
        modified: nowIso,
        updatedAt: nowIso,
        createdAt: nowIso,
        subtitle: 'Draft thread',
      },
      ...activeAgentSessions,
    ];
  }, [activeAgentSessions, effectiveSessionId, scopedBucket]);
  const visibleTurns = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversation.turns;
    return conversation.turns.filter((t) => {
      const hay = [
        t.text || '',
        t.copyText || '',
        ...(Array.isArray(t.answerTexts) ? t.answerTexts.map((a) => a.text || '') : []),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [conversation.turns, searchQuery]);
  const handleSaveVaultSecretFromDock = useCallback(
    async ({ envName, slug, value }) => {
      if (!projectName || !activeAgentId || !envName || !slug) return;
      const existingCustom = Array.isArray(liveSpec?.customSecrets)
        ? liveSpec.customSecrets
        : [];
      const nextCustom = [
        ...existingCustom.filter(
          (c) => c?.binding?.name !== envName && c?.env_name !== envName
        ),
        {
          secret: { slug },
          binding: { type: 'env', name: envName },
        },
      ];
      const res = await fetch(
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
      );
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.detail || `Failed to save Vault secret (HTTP ${res.status}).`);
      }
      setSpecRefreshToken((n) => n + 1);
    },
    [projectName, activeAgentId, liveSpec]
  );

  const handleConnectedIntegrationFromDock = useCallback(
    async (payload = {}) => {
      const resolvedSlug = payload.slug || payload.connectionSlug;
      const resolvedProvider = payload.provider || payload.providerKey || 'composio';
      const resolvedIntegration = payload.integration || payload.integrationKey;
      if (!projectName || !resolvedIntegration || !resolvedSlug) return;
      const bindResult = await bindIntegrationAcrossCompanyTeam(projectName, {
        provider: resolvedProvider,
        integration: resolvedIntegration,
        connectionSlug: resolvedSlug,
      });
      if (bindResult?.specsByAgentId && typeof bindResult.specsByAgentId === 'object') {
        setSpecsByAgent((prev) => ({
          ...prev,
          ...bindResult.specsByAgentId,
        }));
      } else if (activeAgentId) {
        const existingTools = Array.isArray(liveSpec?.tools) ? liveSpec.tools : [];
        const nextTools = upsertGatewayConnection(existingTools, {
          provider: resolvedProvider,
          integration: resolvedIntegration,
          connection: resolvedSlug,
          permissions: { ...DEFAULT_INTEGRATION_PERMISSIONS },
        });
        setSpecsByAgent((prev) => ({
          ...prev,
          [activeAgentId]: {
            ...(prev[activeAgentId] || liveSpec || {}),
            tools: nextTools,
            integrations: nextTools,
          },
        }));
      }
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
        } catch (err) {
          if (typeof overridePrompt !== 'string') {
            setComposerText(rawInput);
            setStagedFiles(filesToSend);
          }
          setBridgeNotices((prev) => [
            ...prev.slice(-4),
            {
              id: `eng_dispatch_err_${Date.now()}`,
              kind: 'to_engineering',
              title: 'Failed to reach Engineering Agent',
              subtitle: err instanceof Error ? err.message : 'Backend connection error',
            },
          ]);
        }
        return;
      }

      const outboundText = targetDept === 'engineering' ? cleanText : rawInput;
      if (typeof overridePrompt !== 'string') {
        setComposerText('');
        setStagedFiles([]);
      }

      let sidOverride = null;
      if (!effectiveSessionId && activeAgentId) {
        sidOverride = mintFreshSessionId();
        setSessionIdByAgent((prev) => ({ ...prev, [activeAgentId]: sidOverride }));
      }

      isUserScrolledRef.current = false;
      setShowScrollToBottom(false);
      try {
        await conversation.send({
          text: outboundText,
          files: filesToSend,
          ...(sidOverride ? { sessionIdOverride: sidOverride } : {}),
        });
      } catch (sendErr) {
        if (typeof overridePrompt !== 'string') {
          setComposerText(rawInput);
        }
        setBridgeNotices((prev) => [
          ...prev.slice(-4),
          {
            id: `send_err_${Date.now()}`,
            kind: 'error',
            title: 'Could not send message',
            subtitle: sendErr instanceof Error ? sendErr.message : 'Request failed',
          },
        ]);
      }
    },
    [
      composerText,
      stagedFiles,
      conversation,
      projectName,
      effectiveSessionId,
      activeAgentId,
    ]
  );

  const consumedKickoffIdRef = useRef(null);
  useEffect(() => {
    if (!initialKickoff?.id || !initialKickoff?.prompt) return;
    if (consumedKickoffIdRef.current === initialKickoff.id) return;
    if (modelBlocked) {
      consumedKickoffIdRef.current = initialKickoff.id;
      setComposerText(initialKickoff.prompt);
      onKickoffConsumed?.();
      return;
    }
    if (!activeWorkflowId || !effectiveSessionId || !effectiveSpec) return;
    consumedKickoffIdRef.current = initialKickoff.id;
    onKickoffConsumed?.();
    void handleSend(initialKickoff.prompt);
  }, [
    initialKickoff,
    modelBlocked,
    activeWorkflowId,
    effectiveSessionId,
    effectiveSpec,
    handleSend,
    onKickoffConsumed,
  ]);

  const starterPrompts = useMemo(() => {
    if (Array.isArray(activeAgent?.starterPrompts) && activeAgent.starterPrompts.length > 0) {
      return activeAgent.starterPrompts;
    }
    if (activeAgentId === 'ops') {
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
  }, [activeAgent?.starterPrompts, activeAgentId, channelMeta.shortLabel]);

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

  const activeDisplayName = activeAgent?.name || channelMeta.leadName;
  const statusText = modelBlocked
    ? 'No model selected · Choose a model to run this agent'
    : conversation.hitlPending
    ? `${activeDisplayName} is awaiting human response`
    : conversation.busy
    ? `${activeDisplayName} is generating...`
    : `${activeDisplayName} is online`;
  const isChannelOnline = !modelBlocked;

  return (
    <div
      className={`chat-panel chat-panel--build-mode co-chat ${
        isSessionsDrawerOpen ? 'chat-panel--drawer-open' : 'chat-panel--drawer-collapsed'
      }`}
    >
      <div className="chat-panel__mode-backdrop" aria-hidden="true" />
      <div className="chat-panel__content-area">
        <div className="chat-panel__header">
          <div className="chat-panel__header-left">
            <button
              type="button"
              className={`chat-panel__search-toggle-btn ${
                isSessionsDrawerOpen ? 'chat-panel__search-toggle-btn--active' : ''
              }`}
              onClick={onToggleSessionsDrawer}
              title={isSessionsDrawerOpen ? 'Hide sessions' : 'Show sessions'}
              aria-label={isSessionsDrawerOpen ? 'Hide sessions' : 'Show sessions'}
              aria-expanded={Boolean(isSessionsDrawerOpen)}
            >
              <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="3.5" />
                <line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            </button>
            <AgentHierarchyDropdown
              activeAgentId={activeAgentId}
              companyAgents={companyData?.agents || []}
              busy={Boolean(conversation.busy)}
              online={isChannelOnline}
              onNavigate={handleHierarchyNavigate}
            />
          </div>
          <div className="chat-panel__header-right">
            <button
              type="button"
              className={`chat-panel__search-toggle-btn ${
                isSearchOpen ? 'chat-panel__search-toggle-btn--active' : ''
              }`}
              onClick={() => {
                setIsSearchOpen((prev) => {
                  const next = !prev;
                  if (next) {
                    setTimeout(() => {
                      searchInputRef.current?.focus();
                      searchInputRef.current?.select();
                    }, 50);
                  } else {
                    setSearchQuery('');
                  }
                  return next;
                });
              }}
              title="Find in chat"
              aria-label="Find in chat"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="8"></circle>
                <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
              </svg>
            </button>
          </div>
        </div>

        {/* Chat Body Row: Sessions Drawer (exact chat-area height) + Curved Chat Window */}
        <div className="chat-panel__body-row">
          <SessionsDrawer
            sessions={drawerSessionsList}
            activeSessionId={effectiveSessionId}
            isOpen={isSessionsDrawerOpen}
            onToggle={onToggleSessionsDrawer}
            onCreateSession={handleStartNewThread}
            onSwitchSession={handleSwitchSession}
            onDeleteSession={handleDeleteSession}
            onRenameSession={handleRenameSession}
            disabled={Boolean(conversation.busy)}
            automatedCount={activeAutomatedCount}
            showAutomated={showAutomatedSessions}
            onToggleAutomated={() => setShowAutomatedSessions((v) => !v)}
          />
          <div className="chat-panel__window">
          {isSearchOpen && (
            <div className="chat-panel__search-bar">
              <div className="chat-panel__search-input-wrap">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="chat-panel__search-icon">
                  <circle cx="11" cy="11" r="8"></circle>
                  <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
                </svg>
                <input
                  ref={searchInputRef}
                  type="text"
                  className="chat-panel__search-input"
                  placeholder="Find in chat..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setIsSearchOpen(false);
                      setSearchQuery('');
                    }
                  }}
                  autoFocus
                  spellCheck="false"
                />
              </div>
              <div className="chat-panel__search-controls">
                {searchQuery.trim() && (
                  <span className="chat-panel__search-counter">
                    {visibleTurns.length > 0 ? `${visibleTurns.length} found` : 'No matches'}
                  </span>
                )}
                <button
                  type="button"
                  className="chat-panel__search-close-btn"
                  onClick={() => {
                    setIsSearchOpen(false);
                    setSearchQuery('');
                  }}
                  title="Close search (Esc)"
                  aria-label="Close search"
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18"></line>
                    <line x1="6" y1="6" x2="18" y2="18"></line>
                  </svg>
                </button>
              </div>
            </div>
          )}

          {/* Conversation Stream (Exact match with .chat-panel__messages) */}
          <div
            className="chat-panel__messages co-chat__stream"
            ref={scrollContainerRef}
            onScroll={handleStreamScroll}
          >
            {visibleTurns.length === 0 && !conversation.busy && bridgeNotices.length === 0 && (
              <div className="chat-panel__empty-state">
                <div className="chat-panel__empty-ambient-glow" aria-hidden="true" />
                <div className="chat-panel__empty-sparkle">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
                  </svg>
                </div>
                <div className="chat-panel__empty-title">
                  Talk to {activeDisplayName}
                </div>
                <div className="chat-panel__empty-desc">
                  {activeAgentId === 'ops'
                    ? 'Coordinate strategy, update department dashboards, or type @Growth, @Product, @Sales, or @Engineering to run tasks in parallel.'
                    : activeAgent?.role ||
                      `Direct ${activeDisplayName} to produce deliverables for ${channelMeta.shortLabel}.`}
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

            {visibleTurns.map((turn) => (
              <AgentaTurnRow
                key={turn.id}
                turn={turn}
                agent={activeAgent}
                waitingOnUser={conversation.hitlPending}
                onRewind={conversation.rewind}
                onOpenFile={(filePath) => {
                  if (!filePath) return;
                  if (typeof onOpenFile === 'function') {
                    onOpenFile(filePath, activeAgentId, channelMeta.id);
                  } else if (typeof window !== 'undefined') {
                    window.dispatchEvent(
                      new CustomEvent('crbn:open-chat-file', {
                        detail: {
                          path: filePath,
                          agentId: activeAgentId,
                          department: channelMeta.id,
                        },
                      })
                    );
                  }
                }}
                onOpenMcpSetup={() => setIsMcpModalOpen(true)}
                onOpenModelSetup={() => setIsAgentModelSelectorOpen(true)}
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
                {notice.kind === 'from_engineering' && notice.sessionId ? (
                  <button
                    type="button"
                    className="co-chat__bridge-jump"
                    onClick={() => {
                      setShowAutomatedSessions(true);
                      handleSwitchSession(notice.sessionId);
                    }}
                  >
                    View run
                  </button>
                ) : (
                  <button
                    type="button"
                    className="co-chat__bridge-jump"
                    onClick={() => onSelectDepartment?.('engineering')}
                  >
                    {isEngineeringRunning ? 'View live code' : 'Open Engineering'}
                  </button>
                )}
              </div>
            ))}

            <div ref={messagesEndRef} />
          </div>

          {showScrollToBottom && (
            <div className="chat-panel__scroll-bottom-anchor">
              <button
                type="button"
                className="chat-panel__scroll-bottom-btn"
                onClick={handleScrollToBottomClick}
                title="Scroll to bottom"
                aria-label="Scroll to bottom"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="4" x2="12" y2="20" />
                  <polyline points="19 13 12 20 5 13" />
                </svg>
              </button>
            </div>
          )}
        {/* Agenta HITL Approval / Secret / OAuth / Queue Docks */}
        <div className="co-chat__docks">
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
            onSwitchModel={() => setIsAgentModelSelectorOpen(true)}
          />

          <AgentaModelSetupBanner
            modelBlocked={modelBlocked}
            refusalBanner={conversation.refusalBanner}
            modelLabel={effectiveModelId}
            onOpenModelSetup={() => setIsAgentModelSelectorOpen(true)}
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
        {conversation.sessionTelemetry && conversation.sessionTelemetry.usage_pct >= 70 && (
          <div
            className={`chat-panel__context-alert chat-panel__context-alert--${
              conversation.sessionTelemetry.usage_pct >= 85 ? 'critical' : 'warning'
            }`}
          >
            <div className="chat-panel__context-alert-content">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              <span>
                Context window is <strong>{Math.round(conversation.sessionTelemetry.usage_pct)}% full</strong>. Start a new session soon to keep responses fast.
              </span>
            </div>
            <button
              type="button"
              className="chat-panel__context-alert-btn"
              onClick={handleStartNewThread}
              disabled={Boolean(conversation.busy)}
            >
              New Session
            </button>
          </div>
        )}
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

          <div className="chat-panel__input-wrapper">
            <ComposerStatusHeader
              key={`${activeAgentId}-${sessionIdByAgent[activeAgentId] || 'default'}`}
              statusVariant={statusVariant}
              statusText={statusText}
              action={
                modelBlocked
                  ? {
                      label: '✦ Select model',
                      title: `Choose a model for ${activeAgent?.name || 'this agent'}`,
                      onClick: () => setIsAgentModelSelectorOpen(true),
                    }
                  : null
              }
              queuedItems={(conversation.queuedInputs || []).map((item) => {
                const isEditing = conversation.editingQueueId === item.id;
                const isPromoted =
                  item.state === 'promoted' || item.removable === false;
                return {
                  id: item.id,
                  text: item.text || '(Attachment)',
                  badge: isPromoted ? 'Starting…' : null,
                  onSendNow:
                    !isPromoted && !isEditing
                      ? () => conversation.sendQueuedNow?.(item.id)
                      : null,
                  onEdit:
                    !isPromoted && !isEditing
                      ? () => {
                          const text = conversation.beginQueueEdit(
                            item,
                            composerText
                          );
                          setComposerText(text);
                          setTimeout(() => textareaRef.current?.focus(), 20);
                        }
                      : null,
                  onCancelEdit: isEditing
                    ? () => {
                        const restored = conversation.cancelQueueEdit();
                        setComposerText(restored || '');
                      }
                    : null,
                  removable: !isPromoted && !isEditing,
                  onRemove: () => conversation.removeQueuedInput?.(item.id),
                };
              })}
            />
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
                  ? `Queue follow-up for ${activeDisplayName}…`
                  : activeAgentId === 'ops'
                  ? 'Ask Chief of Staff, or type @ to message a Department Lead…'
                  : `Message ${activeDisplayName}…`
              }
            />

            <div className="chat-panel__input-footer">
              <div className="chat-panel__input-footer-left">
                <button
                  type="button"
                  className="chat-panel__model-pill"
                  onClick={() => setIsAgentModelSelectorOpen(true)}
                  title={`Change model for ${activeAgent?.name || 'this agent'}`}
                >
                  <span className="chat-panel__model-pill-icon">✦</span>
                  <span className="chat-panel__model-name">
                    {currentModelObj?.name || effectiveModelId || 'Select a model...'}
                  </span>
                  <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polyline points="6 9 12 15 18 9"></polyline>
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
              </div>

              <div className="chat-panel__input-footer-right">
                <button
                  type="button"
                  className="chat-panel__attach-btn"
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach media or files"
                  aria-label="Attach files"
                >
                  <svg
                    width="13.5"
                    height="13.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                  </svg>
                </button>

                <ComposerAdvancedMenu
                  variant="chat"
                  modelObj={currentModelObj}
                  models={models}
                  selectedModel={effectiveModelId}
                  selectedEffort={liveSpec?.reasoningEffort || reasoningEffort}
                  onSelectEffort={handleSelectAgentEffort}
                  mcpCount={connectedMcpCount}
                  onOpenMcp={() => setIsMcpModalOpen(true)}
                  pluginsCount={activePluginsCount}
                  onOpenPlugins={() => setIsPluginsModalOpen(true)}
                />

                {conversation.busy && !conversation.hitlPending ? (
                  <div className="chat-panel__run-actions">
                    {(composerText.trim() || stagedFiles.length > 0) && (
                      <button
                        type="button"
                        className="chat-panel__send chat-panel__send--queue"
                        onClick={() => handleSend()}
                        title="Queue message for next turn (↵)"
                        aria-label="Queue message"
                      >
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <line x1="2" y1="4" x2="11.5" y2="4" />
                          <line x1="2" y1="8" x2="8.5" y2="8" />
                          <line x1="2" y1="12" x2="8.5" y2="12" />
                          <line x1="12.5" y1="8.5" x2="12.5" y2="13.5" />
                          <line x1="10" y1="11" x2="15" y2="11" />
                        </svg>
                      </button>
                    )}
                    <button
                      type="button"
                      className="chat-panel__send chat-panel__send--stop"
                      onClick={conversation.stop}
                      disabled={conversation.stopping}
                      title={conversation.stopping ? 'Stopping…' : 'Stop agent (Esc)'}
                      aria-label="Stop agent"
                    >
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <rect x="5" y="5" width="14" height="14" rx="2.5" ry="2.5"></rect>
                      </svg>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="chat-panel__send"
                    disabled={!composerText.trim() && stagedFiles.length === 0}
                    onClick={() => handleSend()}
                    title="Send message"
                    aria-label="Send message"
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

          <ContextGauge telemetry={conversation.sessionTelemetry} />
        </div>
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

      <ModelSelector
        isOpen={isAgentModelSelectorOpen}
        onClose={() => setIsAgentModelSelectorOpen(false)}
        selectedModel={effectiveModelId}
        onSelectModel={(mId) => {
          void handleSelectAgentModel(mId);
          setIsAgentModelSelectorOpen(false);
        }}
        models={models}
        providers={providers}
        onRefreshModels={onRefreshModels}
      />
      </div>
    </div>
  );
}
