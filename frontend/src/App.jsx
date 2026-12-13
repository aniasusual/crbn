import { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import TabBar from './components/TabBar';
import WorkspacePreparationView from './components/WorkspacePreparationView';
import ModelSelector from './components/ModelSelector';
import { normalizeSubagentName, isSubagentTool } from './components/subagentUtils';
import { API_BASE_URL, WS_BASE_URL } from './config';
const WelcomeView = lazy(() => import('./components/WelcomeView'));
const WorkspaceView = lazy(() => import('./components/WorkspaceView'));
const AuthView = lazy(() => import('./components/AuthView'));
import {
  bootstrapAuthSession,
  onAuthUnauthorized,
  resolveAuthenticatedWsUrl,
  signOutSession,
  startSessionKeepAlive,
} from './lib/app-auth';
import './index.css';
import './theme-modes.css';

function StudioApp({ authUser, onSignOut, theme, setTheme }) {
  const [tabs, setTabs] = useState(() => {
    try {
      const saved = localStorage.getItem('80degrees_open_tabs');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [activeTabId, setActiveTabId] = useState(() => {
    try {
      return localStorage.getItem('80degrees_active_tab_id') || null;
    } catch {
      return null;
    }
  });

  const [currentView, setCurrentView] = useState(() => {
    try {
      localStorage.removeItem('80degrees_active_company');
      const savedTabs = localStorage.getItem('80degrees_open_tabs');
      const parsed = savedTabs ? JSON.parse(savedTabs) : [];
      return parsed.length > 0 ? 'workspace' : 'welcome';
    } catch {
      return 'welcome';
    }
  });
  const [dashboardUpdateSignal, setDashboardUpdateSignal] = useState(null);
  const [runningCompanyDeptsByProject, setRunningCompanyDeptsByProject] = useState({});
  const [cosNotificationSignal, setCosNotificationSignal] = useState(null);
  const [agentSpecUpdateSignal, setAgentSpecUpdateSignal] = useState(null);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [creationProgress, setCreationProgress] = useState(null);
  const [hardwareInfo, setHardwareInfo] = useState(null);
  const [models, setModels] = useState([]);
  const [providers, setProviders] = useState([]);
  const [globalDefaultModel, setGlobalDefaultModel] = useState(() => {
    return localStorage.getItem('80degrees_selected_model') || null;
  });
  const [reasoningEffort, setReasoningEffort] = useState(() => {
    return localStorage.getItem('80degrees_reasoning_effort') || null;
  });
  const [welcomePrompt, setWelcomePrompt] = useState('');
  const [activeCompany, setActiveCompany] = useState(() => {
    try {
      const savedCompany = localStorage.getItem('80degrees_active_company');
      return savedCompany ? JSON.parse(savedCompany) : null;
    } catch {
      return null;
    }
  });
  const [isGlobalModelSelectorOpen, setIsGlobalModelSelectorOpen] = useState(false);
  const socketSeqRef = useRef(new Map());

  // Map of tabId -> WebSocket connection
  const socketsRef = useRef(new Map());
  // Map of tabId -> pending initial prompt string
  const pendingPromptsRef = useRef(new Map());
  const handleSendMessageRef = useRef(null);
  const connectTabSocketRef = useRef(null);

  // Save open tabs list to localStorage whenever it changes
  useEffect(() => {
    try {
      const serialized = tabs.map((t) => ({
        id: t.id,
        projectName: t.projectName,
        model: t.model,
        mode: t.mode || 'build',
        activeSessionId: t.activeSessionId || null,
        isSessionsDrawerOpen: t.isSessionsDrawerOpen ?? false,
        pendingPlanProposal: t.pendingPlanProposal || null,
      }));
      localStorage.setItem('80degrees_open_tabs', JSON.stringify(serialized));
    } catch (e) {
      console.error('Failed to persist open tabs:', e);
    }
  }, [tabs]);

  // Save active tab ID to localStorage
  useEffect(() => {
    try {
      if (activeTabId) {
        localStorage.setItem('80degrees_active_tab_id', activeTabId);
      } else {
        localStorage.removeItem('80degrees_active_tab_id');
      }
    } catch (e) {
      console.error('Failed to persist active tab id:', e);
    }
  }, [activeTabId]);

  // Fetch System Specs and Models
  const fetchModelsAndHardware = async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/api/system/models-and-hardware`);
      if (response.ok) {
        const data = await response.json();
        setHardwareInfo(data.hardware);
        setModels(data.models || []);
        setProviders(data.providers || []);

        // Validate user-selected model or project models among AUTHENTICATED models — never auto-select a fallback model
        if (data.models && data.models.length > 0) {
          const authenticatedModels = data.models.filter((m) => Boolean(m.has_auth || m.installed));
          const findAuthModel = (modelStr) => {
            if (!modelStr) return null;
            return (
              authenticatedModels.find(
                (m) =>
                  m.canonical_id === modelStr ||
                  `${m.provider}/${m.id}` === modelStr ||
                  m.id === modelStr
              ) || null
            );
          };

          const savedModel = localStorage.getItem('80degrees_selected_model') || data.active_model || null;
          const savedMatch = findAuthModel(savedModel);
          const effectiveModel = savedMatch
            ? (savedMatch.canonical_id || `${savedMatch.provider}/${savedMatch.id}`)
            : null;

          if (effectiveModel && data.active_model !== effectiveModel) {
            fetch(`${API_BASE_URL}/api/system/selected-model`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ model: effectiveModel }),
            }).catch(() => {});
          }

          const savedEffort =
            localStorage.getItem('80degrees_reasoning_effort') ||
            data.active_reasoning_effort ||
            null;
          if (savedEffort) {
            setReasoningEffort(savedEffort);
          }
          setGlobalDefaultModel((prevModel) => {
            const prevMatch = findAuthModel(prevModel);
            if (prevMatch) {
              return prevMatch.canonical_id || `${prevMatch.provider}/${prevMatch.id}`;
            }
            return effectiveModel;
          });
          setTabs((prev) =>
            prev.map((t) => {
              const tabMatch = findAuthModel(t.model) || findAuthModel(t.project?.model);
              if (tabMatch) {
                const canonical = tabMatch.canonical_id || `${tabMatch.provider}/${tabMatch.id}`;
                return t.model === canonical ? t : { ...t, model: canonical };
              }
              if (!t.model && effectiveModel) {
                const socket = socketsRef.current.get(t.id);
                if (socket && socket.readyState === WebSocket.OPEN) {
                  socket.send(JSON.stringify({ action: 'set_model', model: effectiveModel }));
                }
                return { ...t, model: effectiveModel };
              }
              return t;
            })
          );
        }
      }
    } catch (err) {
      console.error('Failed to fetch hardware and models:', err);
    }
  };

  // Helper to mutate a single tab's state
  const updateTab = useCallback((tabId, updater) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        const patch = typeof updater === 'function' ? updater(t) : updater;
        return { ...t, ...patch };
      })
    );
  }, []);

  // Connects a dedicated WebSocket for a specific tab
  const connectTabSocket = useCallback(
    (tabId, projectName, modelName, initialPrompt, initialAttachments, initialMode = 'build', isRefresh = false, targetSessionId = undefined) => {
      // Close existing socket for this tab if any
      const oldWs = socketsRef.current.get(tabId);
      if (oldWs) {
        try {
          oldWs.close();
        } catch {}
      }

      if (initialPrompt || (initialAttachments && (initialAttachments.images?.length > 0 || initialAttachments.videos?.length > 0 || initialAttachments.files?.length > 0))) {
        pendingPromptsRef.current.set(tabId, { prompt: initialPrompt || '', attachments: initialAttachments });
      }

      const connectSeq = (socketSeqRef.current.get(tabId) || 0) + 1;
      socketSeqRef.current.set(tabId, connectSeq);

      resolveAuthenticatedWsUrl(WS_BASE_URL).then((authedWsUrl) => {
        if (socketSeqRef.current.get(tabId) !== connectSeq) return;

        const ws = new WebSocket(authedWsUrl);
        socketsRef.current.set(tabId, ws);

        ws.onopen = () => {
          updateTab(tabId, { isConnected: true, mode: initialMode });
          ws.send(
            JSON.stringify({
              action: 'open_project',
              name: projectName,
              model: modelName,
              reasoning_effort: localStorage.getItem('80degrees_reasoning_effort') || undefined,
              mode: initialMode,
              refresh: isRefresh,
              sessionId: targetSessionId,
            })
          );
        };

        ws.onclose = () => {
          updateTab(tabId, { isConnected: false, agentStatus: null });
        };

        ws.onerror = () => {
          updateTab(tabId, { isConnected: false, agentStatus: null });
        };

        ws.onmessage = (event) => {
        try {
          if (!event || !event.data) return;
          const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
          if (!data || typeof data !== 'object') return;
          const timestamp = new Date().toISOString();

          // Explicit agent status event from backend bridge
          if (data.type === 'agent_status') {
            const rawStatus = data.status;
            const newStatus =
              rawStatus === 'idle'
                ? null
                : rawStatus === 'generating' ||
                  rawStatus === 'retrying' ||
                  rawStatus === 'awaiting_human' ||
                  rawStatus === 'done' ||
                  rawStatus === 'error'
                ? rawStatus
                : null;
            updateTab(tabId, (t) => ({
              agentStatus: newStatus,
              ...(newStatus === 'done' || newStatus === 'error' || newStatus === null
                ? {
                    isDeploying: false,
                    messages: (t.messages || []).map((m) =>
                      m.type === 'tool_call' || m.type === 'tool_result' || m.type === 'thinking'
                        ? { ...m, collapsed: true }
                        : m
                    ),
                  }
                : {}),
            }));
            return;
          }

          // Self-heal running status when active streaming tokens arrive
          if (
            (data.type === 'status' && data.content === 'Running') ||
            data.type === 'token' ||
            data.type === 'thinking' ||
            data.type === 'tool_call'
          ) {
            updateTab(tabId, (t) => ({
              agentStatus: t.agentStatus !== 'awaiting_human' && t.agentStatus !== 'retrying' ? 'generating' : t.agentStatus,
            }));
          }
          if (data.type === 'session_cleared') {
            updateTab(tabId, (t) => {
              const msgs = t.messages || [];
              const hasDivider = msgs.length > 0 && (msgs[msgs.length - 1].type === 'reset_boundary' || msgs[msgs.length - 1].type === 'reset_divider');
              const divider = {
                id: `reset_boundary_${Date.now()}`,
                type: 'reset_boundary',
                role: 'system',
                content: 'Context Reset — New Conversation',
                timestamp: new Date().toISOString(),
              };
              return {
                agentStatus: null,
                messages: hasDivider ? msgs : [...msgs, divider],
                queuedMessages: { steering: [], followUp: [], liveSteered: 0 },
                inputText: '',
                contextTelemetry: t.contextTelemetry ? {
                  ...t.contextTelemetry,
                  total_tokens: 0,
                  provider_prompt_tokens: 0,
                  usage_pct: 0,
                  status: 'normal',
                } : t.contextTelemetry,
              };
            });
            return;
          }

          if (data.type === 'queue_update') {
            updateTab(tabId, {
              queuedMessages: {
                steering: Array.isArray(data.steering) ? data.steering : [],
                followUp: Array.isArray(data.followUp) ? data.followUp : [],
                liveSteered: data.liveSteered || 0,
              },
            });
            return;
          }

          if (data.type === 'context_telemetry' && data.telemetry) {
            updateTab(tabId, { contextTelemetry: data.telemetry });
            return;
          }
          if (data.type === 'available_commands' && Array.isArray(data.commands)) {
            updateTab(tabId, { availableCommands: data.commands });
            return;
          }

          if (data.type === 'reasoning_effort_changed' && data.reasoning_effort) {
            setReasoningEffort(data.reasoning_effort);
            return;
          }

          if (data.type === 'command_output' && typeof data.content === 'string') {
            updateTab(tabId, (t) => ({
              agentStatus: 'done',
              messages: [
                ...(t.messages || []),
                {
                  role: 'assistant',
                  content: data.content,
                  timestamp: data.timestamp || timestamp,
                },
              ],
            }));
            return;
          }

          if (data.type === 'todo_update' && Array.isArray(data.phases)) {
            updateTab(tabId, {
              todoState: {
                op: data.op || 'view',
                phases: data.phases,
                timestamp: Date.now(),
              },
            });
            return;
          }

          if (data.type === 'mcp_status') {
            updateTab(tabId, {
              mcpState: {
                servers: Array.isArray(data.servers) ? data.servers : [],
                timestamp: Date.now(),
              },
            });
            return;
          }
          if (data.type === 'plugins_status') {
            updateTab(tabId, {
              pluginsState: {
                plugins: Array.isArray(data.plugins) ? data.plugins : [],
                timestamp: Date.now(),
              },
            });
            return;
          }


          if (data.type === 'mcp_status_update') {
            updateTab(tabId, (t) => {
              if (data.status?.servers) {
                return {
                  mcpState: {
                    servers: data.status.servers,
                    timestamp: Date.now(),
                  },
                };
              }
              const currentServers = t.mcpState?.servers || [];
              const evt = data.event;
              if (evt && evt.serverName) {
                const nextServers = currentServers.map((s) => {
                  if (s.name === evt.serverName) {
                    return {
                      ...s,
                      status:
                        evt.type === 'connected'
                          ? 'connected'
                          : evt.type === 'connecting'
                          ? 'connecting'
                          : evt.type === 'failed'
                          ? 'disconnected'
                          : s.status,
                    };
                  }
                  return s;
                });
                return {
                  mcpState: {
                    servers: nextServers,
                    timestamp: Date.now(),
                  },
                };
              }
              return {};
            });
            return;
          }

          if (data.type === 'project_opened' && data.mode) {
            updateTab(tabId, { mode: data.mode });
          }

          if (data.type === 'mode_changed') {
            updateTab(tabId, { mode: data.mode || 'build' });
            return;
          }

          if (data.type === 'plan_proposal_request') {
            updateTab(tabId, { pendingPlanProposal: data });
            return;
          }

          if (data.type === 'preview_ready') {
            updateTab(tabId, (t) => ({
              previewData: {
                port: data.port,
                url: data.url,
                backend_port: data.backend_port ?? t.previewData?.backend_port ?? null,
                backend_url:
                  data.backend_url ??
                  (data.backend_port
                    ? `http://127.0.0.1:${data.backend_port}`
                    : t.previewData?.backend_url ?? null),
              },
              lastChangeTimestamp: Date.now(),
            }));
            return;
          }

          if (data.type === 'preview_stopped') {
            updateTab(tabId, { previewData: null });
            return;
          }
          if (data.type === 'deployment_updated') {
            updateTab(tabId, (t) => {
              if (data.project && t.projectName && data.project !== t.projectName) {
                return {};
              }
              return {
                project: {
                  ...(t.project || { name: t.projectName }),
                  live_url: data.live_url ?? data.deployment?.live_url ?? null,
                  deployment: data.deployment ?? null,
                },
              };
            });
            return;
          }

          if (data.type === 'file_changed' || data.type === 'workspace_files_changed') {
            updateTab(tabId, (t) => {
              if (data.project && t.projectName && data.project !== t.projectName) {
                return {};
              }
              return { lastChangeTimestamp: Date.now() };
            });
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('crbn:workspace-files-changed', { detail: data })
              );
            }
            return;
          }
          if (data.type === 'company_dashboard_updated') {
            setDashboardUpdateSignal({
              project: data.project,
              department: data.department,
              dashboard: data.dashboard,
              timestamp: data.timestamp || Date.now(),
            });
            return;
          }
          if (data.type === 'company_agent_spec_updated') {
            setAgentSpecUpdateSignal({
              project: data.project,
              agentId: data.agentId,
              spec: data.spec,
              seq: data.timestamp || Date.now(),
              source: 'ws',
            });
            return;
          }
          if (data.type === 'company_agent_status' && data.project && data.department) {
            setRunningCompanyDeptsByProject((prev) => ({
              ...prev,
              [data.project]: {
                ...(prev[data.project] || {}),
                [data.department]: data.status === 'running',
              },
            }));
            return;
          }
          if (data.type === 'cos_notified_from_engineering') {
            setCosNotificationSignal(data);
            return;
          }
          if (data.type === 'engineering_task_dispatched') {
            updateTab(tabId, (t) => {
              if (t.projectName !== data.project) return {};
              return {
                agentStatus: 'generating',
                messages: [
                  ...(t.messages || []),
                  {
                    role: 'user',
                    content: `[Delegated by Company] ${data.prompt}`,
                    timestamp: new Date().toISOString(),
                  },
                ],
              };
            });
            return;
          }
          if (data.type === 'step_checkpoint_created' && data.step_id) {
            updateTab(tabId, (t) => {
              const msgs = [...t.messages];
              if (msgs.length > 0) {
                const lastIdx = msgs.length - 1;
                msgs[lastIdx] = { ...msgs[lastIdx], step_id: data.step_id };
              }
              return { messages: msgs };
            });
            return;
          }

          if (data.type === 'checkpoint_timeline') {
            updateTab(tabId, (t) => {
              if (data.project && t.projectName && data.project !== t.projectName) {
                return {};
              }
              return {
                checkpointTimeline: Array.isArray(data.steps) ? data.steps : [],
              };
            });
            return;
          }

          if (data.type === 'branch_state') {
            updateTab(tabId, {
              activeBranch: data.active_branch || 'main',
              branches: Array.isArray(data.branches) ? data.branches : [],
            });
            return;
          }

          if (data.type === 'rewind_completed') {
            updateTab(tabId, (t) => ({
              agentStatus: null,
              lastChangeTimestamp: Date.now(),
              messages: Array.isArray(data.messages)
                ? data.messages.map((m) => ({
                    ...m,
                    collapsed:
                      m.type === 'tool_call' || m.type === 'tool_result' || m.type === 'thinking'
                        ? true
                        : m.collapsed,
                  }))
                : t.messages,
            }));
            return;
          }

          if (data.type === 'project_opened') {
            updateTab(tabId, (t) => {
              const prev = t.previewData;
              const port = data.project?.port ?? prev?.port;
              const backendPort = data.project?.backend_port ?? prev?.backend_port ?? null;
              return {
                project: data.project,
                model: data.project?.model || t.model || modelName || null,
                activeSessionId: data.activeSessionId || t.activeSessionId,
                previewData: port
                  ? {
                      port,
                      url: `http://127.0.0.1:${port}`,
                      backend_port: backendPort,
                      backend_url: backendPort
                        ? prev?.backend_url || `http://127.0.0.1:${backendPort}`
                        : null,
                    }
                  : prev,
              };
            });

            // If an initial prompt was queued for this tab, dispatch it only if a model is selected;
            // otherwise keep it pending and open the ModelSelector modal so it dispatches once the user picks a model.
            const effectiveTabModel = data.project?.model || modelName || null;
            const pending = pendingPromptsRef.current.get(tabId);
            if (pending) {
              if (!effectiveTabModel) {
                updateTab(tabId, { agentStatus: null, openModelSelectorRequest: Date.now() });
                return;
              }
              pendingPromptsRef.current.delete(tabId);
              const promptText = typeof pending === 'string' ? pending : pending.prompt;
              const attachments = typeof pending === 'object' ? pending.attachments : undefined;
              updateTab(tabId, (t) => {
                const alreadyHasPrompt = t.messages.some(
                  (m) => (m.role === 'user' || m.type === 'user') && m.content === promptText
                );
                return {
                  agentStatus: 'generating',
                  messages: alreadyHasPrompt
                    ? t.messages
                    : [
                        ...t.messages,
                        {
                          role: 'user',
                          content: promptText,
                          images: attachments?.images,
                          videos: attachments?.videos,
                          files: attachments?.files,
                          timestamp: new Date().toISOString(),
                        },
                      ],
                };
              });
              ws.send(
                JSON.stringify({
                  action: 'prompt',
                  prompt: promptText,
                  images: attachments?.images,
                  videos: attachments?.videos,
                  files: attachments?.files,
                  model: effectiveTabModel,
                })
              );
            }
            return;
          }
          if (data.type === 'sessions_list') {
            updateTab(tabId, (t) => ({
              sessions: Array.isArray(data.sessions) ? data.sessions : [],
              activeSessionId: data.activeSessionId || t.activeSessionId || (data.sessions?.[0]?.id ?? null),
            }));
            return;
          }

          if (data.type === 'session_created') {
            updateTab(tabId, (t) => ({
              activeSessionId: data.session?.id || t.activeSessionId,
              messages: [],
              agentStatus: null,
              todoState: { op: 'clear', phases: [], timestamp: Date.now() },
            }));
            return;
          }

          if (data.type === 'session_switched') {
            updateTab(tabId, {
              activeSessionId: data.sessionId,
              agentStatus: null,
              todoState: null,
            });
            return;
          }

          if (data.type === 'session_deleted') {
            updateTab(tabId, (t) => ({
              sessions: (t.sessions || []).filter((s) => s.id !== data.deletedSessionId),
              activeSessionId: data.nextActiveSessionId || t.activeSessionId,
              agentStatus: null,
              todoState: null,
            }));
            return;
          }


          if (data.type === 'chat_history_loaded') {
            const rawEvents = Array.isArray(data.messages) ? data.messages : [];
            const loaded = [];
            for (const ev of rawEvents) {
              if (ev.type === 'tool_result') {
                const matchedCall = loaded
                  .slice()
                  .reverse()
                  .find(
                    (m) => m.type === 'tool_call' && (m.id === ev.id || (!m.result && m.name === ev.name))
                  );
                if (matchedCall) {
                  matchedCall.result = ev.result;
                  matchedCall.is_error = ev.is_error;
                  if (ev.arguments) matchedCall.arguments = ev.arguments;
                  if (ev.subagentStatus) matchedCall.subagentStatus = ev.subagentStatus;
                  continue;
                }
              }
              loaded.push({ ...ev });
            }

            const lastMsg = loaded[loaded.length - 1];
            const lastWasAsk = Boolean(
              lastMsg &&
                (lastMsg.type === 'ask_human' ||
                  (lastMsg.type === 'tool_call' && lastMsg.name === 'ask_human') ||
                  lastMsg.content === 'AwaitingHuman')
            );

            updateTab(tabId, (t) => {
              const mappedLoaded = loaded.map((m) => ({
                ...m,
                collapsed:
                  m.type === 'tool_call' || m.type === 'tool_result' || m.type === 'thinking'
                    ? true
                    : m.collapsed,
              }));

              // Only preserve a user prompt if it was sent while generating and not yet recorded
              const inFlight =
                !data.is_rewind && t.agentStatus === 'generating'
                  ? (t.messages || []).filter(
                      (activeMsg) =>
                        activeMsg.role === 'user' &&
                        !mappedLoaded.some(
                          (histMsg) =>
                            (histMsg.id && activeMsg.id && histMsg.id === activeMsg.id) ||
                            (histMsg.role === activeMsg.role && histMsg.content === activeMsg.content)
                        )
                    )
                  : [];

              return {
                agentStatus:
                  t.agentStatus === 'generating' && !data.is_rewind
                    ? 'generating'
                    : lastWasAsk && t.pendingAsk
                    ? 'awaiting_human'
                    : null,
                pendingAsk: t.agentStatus === 'generating' ? t.pendingAsk : null,
                messages: inFlight.length > 0 ? [...mappedLoaded, ...inFlight] : mappedLoaded,
              };
            });
            return;
          }

          if (data.type === 'ask_human') {
            updateTab(tabId, {
              agentStatus: 'awaiting_human',
              pendingAsk: data,
            });
            return;
          }

          if (data.type === 'ask_resolved') {
            updateTab(tabId, (t) => ({
              pendingAsk: !data.id || t.pendingAsk?.id === data.id ? null : t.pendingAsk,
            }));
            return;
          }
          if (data.type === 'deploy_credential_request') {
            updateTab(tabId, {
              agentStatus: 'awaiting_human',
              pendingDeployCredential: data,
            });
            return;
          }

          if (data.type === 'deploy_credential_resolved') {
            updateTab(tabId, (t) => ({
              pendingDeployCredential:
                !data.id || t.pendingDeployCredential?.id === data.id
                  ? null
                  : t.pendingDeployCredential,
            }));
            return;
          }


          if (data.type === 'command_approval_request') {
            updateTab(tabId, { pendingApproval: data });
            return;
          }

          if (data.type === 'plan_proposal_request') {
            updateTab(tabId, { pendingPlanProposal: data });
            return;
          }
          // Subagent event correlation
          if (
            data.type === 'subagent_event' ||
            data.event === 'subagent_event' ||
            (data.subagent && (data.event || data.type))
          ) {
            updateTab(tabId, (t) => {
              const updated = [...t.messages];
              const normSubagent = normalizeSubagentName(data.subagent);
              let matchIdx = -1;
              for (let i = updated.length - 1; i >= 0; i--) {
                const msg = updated[i];
                if (msg.type !== 'tool_call') continue;
                if (
                  msg.name === 'task' ||
                  msg.name === data.subagent ||
                  normalizeSubagentName(msg.name) === normSubagent
                ) {
                  matchIdx = i;
                  break;
                }
              }

              if (matchIdx >= 0) {
                const msg = updated[matchIdx];
                const existingEvents = msg.subagentEvents || [];
                updated[matchIdx] = {
                  ...msg,
                  subagentEvents: [...existingEvents, { ...data, timestamp }],
                  subagentStatus:
                    data.event === 'finish' || data.type === 'finish'
                      ? data.status === 'failed'
                        ? 'failed'
                        : 'completed'
                      : 'running',
                };
                return { messages: updated };
              }

              return {
                messages: [
                  ...updated,
                  {
                    type: 'tool_call',
                    name: data.subagent || 'task',
                    arguments: { agent: data.subagent, id: data.id, task: data.task || '' },
                    subagentEvents: [{ ...data, timestamp }],
                    subagentStatus: 'running',
                    timestamp,
                  },
                ],
              };
            });
            return;
          }

          // In-place Tool Result Correlation
          if (data.type === 'tool_result') {
            const isSubagent = isSubagentTool(data.name);
            const normName = normalizeSubagentName(data.name);

            updateTab(tabId, (t) => {
              const updated = [...t.messages];
              let matchIdx = -1;
              for (let i = updated.length - 1; i >= 0; i--) {
                const msg = updated[i];
                if (msg.type !== 'tool_call') continue;
                const isIdMatch = Boolean(data.id && msg.id && msg.id === data.id);
                const isNameMatch =
                  !msg.result &&
                  (msg.name === data.name ||
                    (isSubagent && (msg.name === 'task' || normalizeSubagentName(msg.name) === normName)));
                if (isIdMatch || isNameMatch) {
                  matchIdx = i;
                  break;
                }
              }

              if (matchIdx >= 0) {
                const prevCall = updated[matchIdx];
                updated[matchIdx] = {
                  ...prevCall,
                  result: data.result,
                  is_error: data.is_error,
                  arguments: data.arguments || prevCall.arguments,
                  subagentStatus: isSubagent ? data.subagentStatus || 'completed' : prevCall.subagentStatus,
                };
                return { messages: updated };
              }
              return { messages: [...updated, { ...data, timestamp }] };
            });
            return;
          }
          if (data.type === 'assistant_error' || data.type === 'error') {
            const rawError = data.message ?? data.content ?? data.error ?? 'An unexpected error occurred';
            const errorMsg =
              typeof rawError === 'object' && rawError !== null
                ? rawError
                : {
                    role: 'assistant',
                    content: `⚠️ **Error**: ${rawError}`,
                    timestamp,
                  };
            updateTab(tabId, (t) => ({
              agentStatus: 'error',
              messages: [...t.messages, errorMsg],
            }));
            return;
          }
          if (data.type === 'model_required' || data.type === 'auth_required') {
            updateTab(tabId, {
              agentStatus: null,
              openModelSelectorRequest: Date.now(),
            });
            return;
          }

          if (data.type === 'status' && typeof data.content === 'string' && data.content.startsWith('Retrying')) {
            updateTab(tabId, { agentStatus: 'retrying' });
            return;
          }

          const isTerminalStatus =
            data.type === 'status' &&
            (data.content === 'Done' ||
              data.content === 'AwaitingHuman' ||
              data.content === 'idle' ||
              data.content?.startsWith('Error') ||
              data.content?.startsWith('Harness Error') ||
              data.content?.startsWith('Stopped'));

          if (isTerminalStatus) {
            updateTab(tabId, (t) => ({
              agentStatus:
                data.content === 'AwaitingHuman'
                  ? 'awaiting_human'
                  : data.content === 'Done'
                  ? 'done'
                  : data.content?.startsWith('Error') || data.content?.startsWith('Harness Error')
                  ? 'error'
                  : null,
              ...(data.content !== 'AwaitingHuman' ? { isDeploying: false } : {}),
              lastChangeTimestamp: data.content === 'Done' ? Date.now() : t.lastChangeTimestamp,
              messages: t.messages.map((m) =>
                m.type === 'tool_call' || m.type === 'tool_result' || m.type === 'thinking'
                  ? { ...m, collapsed: true }
                  : m
              ),
            }));
            return;
          }

          // Streaming tokens and thinking deltas
          if (data.type === 'token' || data.type === 'thinking') {
            updateTab(tabId, (t) => {
              const prevMsgs = t.messages;
              const lastMsg = prevMsgs[prevMsgs.length - 1];
              if (lastMsg && lastMsg.type === data.type) {
                const updatedLast = { ...lastMsg, content: lastMsg.content + data.content };
                return { messages: [...prevMsgs.slice(0, -1), updatedLast] };
              }
              if (data.type === 'token' && !data.content.trim()) {
                return {};
              }
              return { messages: [...prevMsgs, { ...data, timestamp }] };
            });
            return;
          }

          // Fallback append
          updateTab(tabId, (t) => ({
            messages: [...t.messages, { ...data, timestamp }],
          }));
        } catch (e) {
          console.error(`[Tab ${tabId}] WebSocket message error:`, e);
          }
        };
      }).catch((wsAuthErr) => {
        if (socketSeqRef.current.get(tabId) !== connectSeq) return;
        updateTab(tabId, (t) => ({
          isConnected: false,
          agentStatus: null,
          messages: [
            ...(t.messages || []),
            {
              role: 'system',
              type: 'error',
              content: `Failed to authenticate workspace WebSocket: ${wsAuthErr?.message || String(wsAuthErr)}`,
              timestamp: new Date().toISOString(),
            },
          ],
        }));
      });
    },
    [updateTab]
  );
  connectTabSocketRef.current = connectTabSocket;

  // Rehydrate open tabs on initial load
  useEffect(() => {
    fetchModelsAndHardware();

    try {
      const savedTabs = localStorage.getItem('80degrees_open_tabs');
      const parsedTabs = savedTabs ? JSON.parse(savedTabs) : [];
      if (Array.isArray(parsedTabs) && parsedTabs.length > 0) {
        const initialized = parsedTabs.map((t) => ({
          id: t.id,
          projectName: t.projectName,
          project: { name: t.projectName },
          model: t.model || localStorage.getItem('80degrees_selected_model') || null,
          inputText: '',
          messages: [],
          agentStatus: null,
          previewData: null,
          contextTelemetry: null,
          todoState: null,
          checkpointTimeline: [],
          pendingApproval: null,
          pendingPlanProposal: t.pendingPlanProposal || null,
          pendingAsk: null,
          pendingDeployCredential: null,
          isDeploying: false,
          mode: t.mode || 'build',
          lastChangeTimestamp: 0,
          activeBranch: 'main',
          branches: [],
          isConnected: false,
          queuedMessages: { steering: [], followUp: [] },
          isSessionsDrawerOpen: t.isSessionsDrawerOpen ?? false,
        }));
        setTabs(initialized);

        // Connect sockets for all saved tabs
        for (const t of initialized) {
          connectTabSocketRef.current?.(t.id, t.projectName, t.model, undefined, undefined, t.mode || 'build');
        }

        const savedActiveId = localStorage.getItem('80degrees_active_tab_id');
        const activeExists = initialized.some((t) => t.id === savedActiveId);
        setActiveTabId(activeExists ? savedActiveId : initialized[0].id);
        setCurrentView('workspace');
      }
    } catch (e) {
      console.error('Failed to restore open tabs:', e);
    }

    const activeSockets = socketsRef.current;
    return () => {
      for (const ws of activeSockets.values()) {
        try {
          ws.close();
        } catch {}
      }
      activeSockets.clear();
    };
  }, []);

  // Handle Opening a Project (from Welcome screen or Finder)
  const handleOpenProject = useCallback(
    (projectInfo, initialPrompt, initialAttachments, initialMode = 'build') => {
      const projectName = projectInfo.name;
      const projectPath = projectInfo.path;
      const tabId = `tab_${projectName}`;
      const chosenModel = projectInfo.model || globalDefaultModel || null;

      // If already open, switch to that tab
      const existingTab = tabs.find(
        (t) => t.id === tabId || t.projectName === projectName || (projectPath && t.project?.path && t.project.path === projectPath)
      );
      if (existingTab) {
        if (projectInfo.initialDepartment) {
          updateTab(existingTab.id, { activeDepartment: projectInfo.initialDepartment });
        }
        setActiveTabId(existingTab.id);
        setCurrentView('workspace');
        if (initialPrompt || initialAttachments) {
          if (!existingTab.model && !chosenModel) {
            pendingPromptsRef.current.set(existingTab.id, {
              prompt: initialPrompt || '',
              attachments: initialAttachments,
            });
            updateTab(existingTab.id, { openModelSelectorRequest: Date.now() });
            return;
          }
          handleSendMessageRef.current?.(initialPrompt, initialAttachments);
        }
        return;
      }

      const initialMessages = (initialPrompt || initialAttachments)
        ? [
            {
              role: 'user',
              content: initialPrompt || '',
              images: initialAttachments?.images,
              files: initialAttachments?.files,
              timestamp: new Date().toISOString(),
            },
          ]
        : [];

      // Create new tab
      const newTab = {
        id: tabId,
        projectName,
        project: projectInfo,
        model: chosenModel,
        inputText: '',
        activeDepartment: projectInfo.initialDepartment || 'engineering',
        messages: initialMessages,
        agentStatus: initialPrompt && chosenModel ? 'generating' : null,
        openModelSelectorRequest: null,
        previewData: null,
        contextTelemetry: null,
        todoState: null,
        checkpointTimeline: [],
        pendingApproval: null,
        pendingPlanProposal: null,
        pendingAsk: null,
        pendingDeployCredential: null,
        isDeploying: false,
        mode: initialMode || 'build',
        lastChangeTimestamp: 0,
        activeBranch: 'main',
        branches: [],
        isConnected: false,
        queuedMessages: { steering: [], followUp: [] },
        isSessionsDrawerOpen: false,
      };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(tabId);
      setCurrentView('workspace');

      // Establish dedicated WebSocket connection for this tab
      connectTabSocket(tabId, projectName, chosenModel, initialPrompt, initialAttachments, initialMode || 'build');
    },
    [tabs, globalDefaultModel, connectTabSocket, updateTab]
  );

  // Handle Creating a New Project from Welcome Screen with Real-Time Preparation Progress
  const handleCreateProject = useCallback(
    async (prompt, projectName, attachments, initialMode = 'build', templateId = 'node_react') => {
      try {
        const cleanName = (projectName || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-');
        const existingTab = tabs.find((t) => t.projectName?.toLowerCase() === cleanName);
        if (existingTab) {
          setActiveTabId(existingTab.id);
          setCurrentView('workspace');
          alert(`A workspace named "${cleanName}" already exists.`);
          return;
        }

        setIsTransitioning(true);
        setCreationProgress({
          phase: 'scaffolding',
          message: 'Scaffolding project template...',
          percent: 20,
          projectName: cleanName,
        });

        const response = await fetch(`${API_BASE_URL}/api/projects?stream=true`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: cleanName,
            template: templateId || 'node_react',
            model: globalDefaultModel,
            ...(typeof prompt === 'string' && prompt.trim()
              ? { initial_prompt: prompt.trim() }
              : {}),
          }),
        });

        if (!response.ok) {
          const errData = await response.json().catch(() => ({}));
          throw new Error(errData.detail || 'Failed to create project');
        }

        const reader = response.body?.getReader();
        let projectData = null;

        if (reader) {
          const decoder = new TextDecoder();
          let buffer = '';

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              if (!line.trim()) continue;
              let event;
              try {
                event = JSON.parse(line);
              } catch (parseErr) {
                console.warn('Failed to parse progress event:', parseErr);
                continue;
              }
              if (event.type === 'ping') continue;
              if (event.type === 'progress') {
                let percent = 25;
                if (event.phase === 'scaffolding') percent = 25;
                else if (event.phase === 'git') percent = 45;
                else if (event.phase === 'dependencies') percent = 70;
                else if (event.phase === 'preview') percent = 90;
                else if (event.phase === 'ready') percent = 100;

                setCreationProgress({
                  phase: event.phase,
                  message: event.message,
                  percent,
                });
              } else if (event.type === 'complete') {
                projectData = event.project;
                setCreationProgress({
                  phase: 'ready',
                  message: 'Workspace live! Launching studio...',
                  percent: 100,
                });
              } else if (event.type === 'error') {
                throw new Error(event.detail || 'Project creation failed');
              }
            }
          }
        } else {
          projectData = await response.json();
        }

        if (!projectData) {
          throw new Error('Project preparation completed without result payload');
        }

        // Brief delay so the user sees 100% completion before smooth transition
        await new Promise((r) => setTimeout(r, 450));
        setWelcomePrompt('');
        handleOpenProject(projectData, prompt, attachments, initialMode);
        setIsTransitioning(false);
        setCreationProgress(null);
      } catch (err) {
        console.error('Failed to create project:', err);
        alert(`Failed to create project: ${err.message || err}`);
        setIsTransitioning(false);
        setCreationProgress(null);
      }
    },
    [tabs, globalDefaultModel, handleOpenProject]
  );
  // Handle Cloning and Building on a GitHub Repository
  const handleConnectAndBuild = useCallback(
    async (repo, prompt, attachments, targetBranch, initialMode = 'build', options = {}) => {
      try {
        setIsTransitioning(true);
        const branchToUse = targetBranch || repo.default_branch;
        const response = await fetch(`${API_BASE_URL}/api/github/clone`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            full_name: repo.full_name,
            branch: branchToUse,
            model: globalDefaultModel,
            fork: Boolean(options.fork),
          }),
        });
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.detail || 'Failed to clone repository');
        }
        setWelcomePrompt('');
        handleOpenProject(data, prompt, attachments, initialMode);
        setIsTransitioning(false);
      } catch (err) {
        console.error('Failed to clone and build on repository:', err);
        alert(`Failed to clone and build on repository: ${err instanceof Error ? err.message : String(err)}`);
        setIsTransitioning(false);
      }
    },
    [globalDefaultModel, handleOpenProject]
  );

  // Handle Importing a Local Folder into Workspace
  const handleImportLocalProject = useCallback(
    async (dirPath) => {
      try {
        setIsTransitioning(true);
        const response = await fetch(`${API_BASE_URL}/api/projects/import-local`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: dirPath }),
        });
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.detail || 'Failed to open local directory');
        }
        handleOpenProject(data);
        setIsTransitioning(false);
      } catch (err) {
        console.error('Failed to import local folder:', err);
        alert(`Failed to open local folder: ${err instanceof Error ? err.message : String(err)}`);
        setIsTransitioning(false);
      }
    },
    [handleOpenProject]
  );


  // Handle Closing a Tab
  const handleCloseTab = useCallback(
    (tabId) => {
      const ws = socketsRef.current.get(tabId);
      if (ws) {
        try {
          ws.send(JSON.stringify({ action: 'close_project' }));
          ws.close();
        } catch {}
        socketsRef.current.delete(tabId);
      }
      pendingPromptsRef.current.delete(tabId);

      setTabs((prev) => {
        const remaining = prev.filter((t) => t.id !== tabId);
        if (activeTabId === tabId) {
          if (remaining.length > 0) {
            setActiveTabId(remaining[remaining.length - 1].id);
          } else {
            setActiveTabId(null);
            setCurrentView('welcome');
          }
        }
        return remaining;
      });
    },
    [activeTabId]
  );
  // Handle Deleting a Project from Welcome screen (closes any open tabs for it)
  const handleDeleteProjectFromTabs = useCallback(
    (projectName) => {
      const matching = tabs.filter((t) => t.projectName === projectName || t.id === `tab_${projectName}`);
      for (const tab of matching) {
        handleCloseTab(tab.id);
      }
    },
    [tabs, handleCloseTab]
  );


  // Active Tab Derived State
  const activeTab = tabs.find((t) => t.id === activeTabId) || null;
  // Handle Opening Agenta Company Dashboard
  const handleOpenCompany = useCallback(
    (company) => {
      setActiveCompany(null);
      try {
        localStorage.removeItem('80degrees_active_company');
      } catch {}
      const projName = company?.projectName || company?.name;
      if (!projName) return;
      handleOpenProject({ name: projName, initialDepartment: 'hq' });
    },
    [handleOpenProject]
  );
  const handleSendTaskToEngineering = useCallback(
    (projectName, task) => {
      if (!projectName || !task) return;
      if (task.id) {
        fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/blackboard/tasks/${encodeURIComponent(task.id)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'in_progress' }),
          }
        ).catch(() => {});
      }
      const header = task.id
        ? `[Blackboard Task #${task.id}] ${task.title || 'Implement task'}`
        : task.title || 'Implement task';
      const promptText = task.description
        ? `${header}\n\n${task.description}`
        : header;
      setActiveCompany(null);
      handleOpenProject({ name: projectName }, promptText, undefined, 'build');
    },
    [handleOpenProject]
  );

  // Active Tab Action Handlers
  const handleClearContext = useCallback(() => {
    if (!activeTabId) return;
    updateTab(activeTabId, (t) => {
      const msgs = t.messages || [];
      const hasDivider = msgs.length > 0 && (msgs[msgs.length - 1].type === 'reset_boundary' || msgs[msgs.length - 1].type === 'reset_divider');
      const divider = {
        id: `reset_boundary_${Date.now()}`,
        type: 'reset_boundary',
        role: 'system',
        content: 'Context Reset — New Conversation',
        timestamp: new Date().toISOString(),
      };
      return {
        agentStatus: null,
        messages: hasDivider ? msgs : [...msgs, divider],
        queuedMessages: { steering: [], followUp: [], liveSteered: 0 },
        pendingAsk: null,
        inputText: '',
        contextTelemetry: t.contextTelemetry ? {
          ...t.contextTelemetry,
          total_tokens: 0,
          provider_prompt_tokens: 0,
          usage_pct: 0,
          status: 'normal',
        } : t.contextTelemetry,
      };
    });
    const ws = socketsRef.current.get(activeTabId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ action: 'clear' }));
    }
  }, [activeTabId, updateTab]);

  const handleUndoClear = useCallback(() => {
    if (!activeTabId) return;
    updateTab(activeTabId, (t) => {
      const msgs = t.messages || [];
      const lastIdx = msgs.findLastIndex((m) => m.type === 'reset_boundary' || m.type === 'reset_divider');
      if (lastIdx === -1) return {};
      const restored = msgs.filter((_, i) => i !== lastIdx);
      return { messages: restored };
    });
    const ws = socketsRef.current.get(activeTabId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ action: 'undo_clear' }));
    }
  }, [activeTabId, updateTab]);

  const handleSendMessage = useCallback(
    (prompt, attachments) => {
      if ((!prompt && (!attachments || (!attachments.images?.length && !attachments.files?.length))) || !activeTabId) return;
      const ws = socketsRef.current.get(activeTabId);
      const tab = tabs.find((t) => t.id === activeTabId);
      if (!ws || !tab) return;

      if (ws.readyState !== WebSocket.OPEN && ws.readyState !== WebSocket.CONNECTING) {
        updateTab(activeTabId, (t) => ({
          isConnected: false,
          agentStatus: null,
          messages: [
            ...(t.messages || []),
            {
              role: 'system',
              type: 'error',
              content: 'Workspace WebSocket is disconnected. Click Refresh to reconnect before sending.',
              timestamp: new Date().toISOString(),
            },
          ],
        }));
        return;
      }

      if (typeof prompt === 'string' && prompt.trim() === '/clear') {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ action: 'clear' }));
        } else {
          ws.addEventListener('open', () => ws.send(JSON.stringify({ action: 'clear' })), { once: true });
        }
        return;
      }
      const images = attachments?.images ?? [];
      const videos = attachments?.videos ?? [];
      const files = attachments?.files ?? [];

      // If the agent is paused waiting on a docked Ask card and user types a freeform message in the composer,
      // dismiss the Ask dialog with kind: 'chat' so the queued follow-up flows immediately instead of stalling.
      if (tab.pendingAsk?.id && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            action: 'tool_response',
            id: tab.pendingAsk.id,
            response: { kind: 'chat' },
          })
        );
      }
      if (tab.pendingDeployCredential?.id && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            action: 'deploy_credential_response',
            id: tab.pendingDeployCredential.id,
            cancelled: true,
          })
        );
      }
      const isManualDeployCmd =
        typeof prompt === 'string' && /^\/(deploy|redeploy)(?:\s|$)/i.test(prompt.trim());

      const isAlreadyGenerating =
        tab.agentStatus === 'generating' ||
        tab.agentStatus === 'retrying' ||
        tab.agentStatus === 'awaiting_human';

      if (!isAlreadyGenerating) {
        updateTab(activeTabId, (t) => ({
          agentStatus: 'generating',
          ...(isManualDeployCmd ? { isDeploying: true } : {}),
          pendingAsk: null,
          pendingDeployCredential: null,
          queuedMessages: {
            steering: Array.isArray(t.queuedMessages?.steering) ? t.queuedMessages.steering : [],
            followUp: (t.queuedMessages?.followUp || []).filter(
              (item) => (typeof item === 'string' ? item : item?.text) !== prompt
            ),
            liveSteered: t.queuedMessages?.liveSteered || 0,
          },
          messages: [
            ...t.messages,
            {
              role: 'user',
              content: prompt,
              images: images.length > 0 ? images : undefined,
              videos: videos.length > 0 ? videos : undefined,
              files: files.length > 0 ? files : undefined,
              timestamp: new Date().toISOString(),
            },
          ],
        }));
      } else {
        updateTab(activeTabId, (t) => ({
          agentStatus: 'generating',
          pendingAsk: null,
          queuedMessages: {
            ...t.queuedMessages,
            followUp: [...(t.queuedMessages?.followUp || []), prompt],
          },
        }));
      }

      const payload = JSON.stringify({
        action: isAlreadyGenerating ? 'queue_message' : 'prompt',
        prompt,
        images: images.length > 0 ? images : undefined,
        videos: videos.length > 0 ? videos : undefined,
        files: files.length > 0 ? files : undefined,
        model: tab.model || globalDefaultModel || localStorage.getItem('80degrees_selected_model') || undefined,
        reasoning_effort: reasoningEffort || localStorage.getItem('80degrees_reasoning_effort') || undefined,
      });

      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      } else if (ws.readyState === WebSocket.CONNECTING) {
        ws.addEventListener('open', () => ws.send(payload), { once: true });
      }
    },
    [activeTabId, tabs, globalDefaultModel, reasoningEffort, updateTab]
  );
  const handleRemoveQueuedMessage = useCallback(
    (text, queue = 'followUp') => {
      if (!activeTabId) return;
      const ws = socketsRef.current.get(activeTabId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ action: 'remove_queued_message', text, queue }));
      }
      updateTab(activeTabId, (t) => {
        if (!t.queuedMessages) return {};
        const qKey = queue === 'steering' ? 'steering' : 'followUp';
        const currentList = Array.isArray(t.queuedMessages[qKey]) ? [...t.queuedMessages[qKey]] : [];
        const index = currentList.findIndex(
          (item) => (typeof item === 'string' ? item : item.text) === text
        );
        if (index >= 0) {
          currentList.splice(index, 1);
        }
        return {
          queuedMessages: {
            ...t.queuedMessages,
            [qKey]: currentList,
          },
        };
      });
    },
    [activeTabId, updateTab]
  );

  handleSendMessageRef.current = handleSendMessage;

  const sendOpenTabSocketOrReport = useCallback(
    (tabId, actionPayload, actionLabel) => {
      const ws = socketsRef.current.get(tabId);
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        updateTab(tabId, (t) => ({
          isConnected: false,
          messages: [
            ...(t.messages || []),
            {
              role: 'system',
              type: 'error',
              content: `Cannot ${actionLabel}: workspace connection is offline. Click Refresh to reconnect.`,
              timestamp: new Date().toISOString(),
            },
          ],
        }));
        return false;
      }
      ws.send(JSON.stringify(actionPayload));
      return true;
    },
    [updateTab]
  );

  const handleToolResponse = useCallback(
    (id, response) => {
      if (!activeTabId) return;
      if (!sendOpenTabSocketOrReport(activeTabId, { action: 'tool_response', id, response }, 'submit response')) {
        return;
      }
      updateTab(activeTabId, { agentStatus: 'generating', pendingAsk: null });
    },
    [activeTabId, sendOpenTabSocketOrReport, updateTab]
  );
  const handleSubmitDeployCredential = useCallback(
    (id, payload) => {
      if (!activeTabId) return;
      if (
        !sendOpenTabSocketOrReport(
          activeTabId,
          {
            action: 'deploy_credential_response',
            id,
            cancelled: Boolean(payload?.cancelled),
            scope: payload?.scope || 'global',
            values: payload?.values || {},
          },
          'submit deployment credentials'
        )
      ) {
        return;
      }
      updateTab(activeTabId, {
        agentStatus: 'generating',
        pendingDeployCredential: null,
      });
    },
    [activeTabId, sendOpenTabSocketOrReport, updateTab]
  );

  const handleCancelDeployCredential = useCallback(
    (id) => {
      if (!activeTabId) return;
      if (
        !sendOpenTabSocketOrReport(
          activeTabId,
          {
            action: 'deploy_credential_response',
            id,
            cancelled: true,
          },
          'cancel deployment credentials'
        )
      ) {
        return;
      }
      updateTab(activeTabId, {
        agentStatus: 'generating',
        pendingDeployCredential: null,
      });
    },
    [activeTabId, sendOpenTabSocketOrReport, updateTab]
  );

  const handleDeployProject = useCallback(
    ({ mode = 'initial', customDomain = '' } = {}) => {
      if (!activeTabId) return;
      const tab = tabs.find((t) => t.id === activeTabId);
      if (!tab) return;
      const isBusy =
        tab.agentStatus === 'generating' ||
        tab.agentStatus === 'retrying' ||
        tab.agentStatus === 'awaiting_human';
      if (isBusy) return;

      const chosenModel =
        tab.model || globalDefaultModel || localStorage.getItem('80degrees_selected_model') || null;
      if (!chosenModel) {
        updateTab(activeTabId, {
          activeDepartment: 'engineering',
          openModelSelectorRequest: Date.now(),
        });
        return;
      }

      let displayLabel = 'Deploy application';
      if (mode === 'redeploy') {
        displayLabel = 'Redeploy latest changes';
      } else if (mode === 'reconfigure') {
        displayLabel = 'Configure deployment platform';
      } else if (mode === 'custom_domain' && customDomain) {
        displayLabel = `Connect custom domain ${customDomain}`;
      } else if (mode === 'verify_domain') {
        displayLabel = customDomain
          ? `Verify custom domain ${customDomain}`
          : 'Verify custom domain DNS & SSL';
      }

      const sent = sendOpenTabSocketOrReport(
        activeTabId,
        {
          action: 'deploy_project',
          mode,
          ...(customDomain ? { custom_domain: customDomain } : {}),
          model: chosenModel,
          reasoning_effort:
            reasoningEffort || localStorage.getItem('80degrees_reasoning_effort') || undefined,
        },
        'start deployment'
      );
      if (!sent) return;

      updateTab(activeTabId, (t) => ({
        activeDepartment: 'engineering',
        agentStatus: 'generating',
        isDeploying: true,
        pendingAsk: null,
        pendingDeployCredential: null,
        messages: [
          ...(t.messages || []),
          {
            role: 'user',
            content: displayLabel,
            timestamp: new Date().toISOString(),
          },
        ],
      }));
    },
    [activeTabId, tabs, globalDefaultModel, reasoningEffort, sendOpenTabSocketOrReport, updateTab]
  );


  const persistModelSelectionToBackend = useCallback((modelId, projectName, nextEffort) => {
    fetch(`${API_BASE_URL}/api/system/selected-model`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(modelId !== undefined ? { model: modelId } : {}),
        ...(nextEffort !== undefined ? { reasoning_effort: nextEffort } : {}),
        ...(projectName ? { projectName } : {}),
      }),
    }).catch(() => {});
  }, []);

  const handleSelectReasoningEffort = useCallback(
    (effort) => {
      setReasoningEffort(effort);
      try {
        if (effort) {
          localStorage.setItem('80degrees_reasoning_effort', effort);
        } else {
          localStorage.removeItem('80degrees_reasoning_effort');
        }
      } catch {}
      const targetProjectName =
        currentView === 'company' && activeCompany?.projectName
          ? activeCompany.projectName
          : tabs.find((t) => t.id === activeTabId)?.projectName ||
            activeCompany?.projectName ||
            undefined;
      persistModelSelectionToBackend(undefined, targetProjectName, effort);
      for (const [, ws] of socketsRef.current.entries()) {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ action: 'set_reasoning_effort', reasoning_effort: effort }));
        }
      }
    },
    [activeTabId, currentView, tabs, activeCompany?.projectName, persistModelSelectionToBackend]
  );
  const handleSelectModel = useCallback(
    (modelId) => {
      const targetProjectName =
        currentView === 'company' && activeCompany?.projectName
          ? activeCompany.projectName
          : tabs.find((t) => t.id === activeTabId)?.projectName ||
            activeCompany?.projectName ||
            undefined;
      persistModelSelectionToBackend(modelId, targetProjectName);

      const targetTabId =
        currentView === 'company' && activeCompany?.projectName
          ? tabs.find((t) => t.projectName === activeCompany.projectName)?.id || null
          : activeTabId;

      setGlobalDefaultModel(modelId);
      localStorage.setItem('80degrees_selected_model', modelId);
      if (!targetTabId) {
        return;
      }
      updateTab(targetTabId, { model: modelId });
      const ws = socketsRef.current.get(targetTabId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ action: 'set_model', model: modelId }));

        const pending = pendingPromptsRef.current.get(targetTabId);
        if (pending) {
          pendingPromptsRef.current.delete(targetTabId);
          const promptText = typeof pending === 'string' ? pending : pending.prompt;
          const attachments = typeof pending === 'object' ? pending.attachments : undefined;
          updateTab(targetTabId, (t) => {
            const alreadyHasPrompt = t.messages.some(
              (m) => (m.role === 'user' || m.type === 'user') && m.content === promptText
            );
            return {
              agentStatus: 'generating',
              messages: alreadyHasPrompt
                ? t.messages
                : [
                    ...t.messages,
                    {
                      role: 'user',
                      content: promptText,
                      images: attachments?.images,
                      videos: attachments?.videos,
                      files: attachments?.files,
                      timestamp: new Date().toISOString(),
                    },
                  ],
            };
          });
          ws.send(
            JSON.stringify({
              action: 'prompt',
              prompt: promptText,
              images: attachments?.images,
              videos: attachments?.videos,
              files: attachments?.files,
              model: modelId,
            })
          );
        }
      }
    },
    [activeTabId, currentView, tabs, activeCompany?.projectName, persistModelSelectionToBackend, updateTab]
  );

  const handleStopAgent = useCallback(() => {
    if (!activeTabId) return;
    const ws = socketsRef.current.get(activeTabId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ action: 'stop_agent' }));
    }
    updateTab(activeTabId, {
      agentStatus: null,
      queuedMessages: { steering: [], followUp: [], liveSteered: 0 },
      pendingApproval: null,
      pendingPlanProposal: null,
      pendingAsk: null,
      pendingDeployCredential: null,
      isDeploying: false,
    });
  }, [activeTabId, updateTab]);

  const handleRewindToStep = useCallback(
    (stepId, mode = 'code_and_messages') => {
      if (!activeTabId || !stepId) return;
      const ws = socketsRef.current.get(activeTabId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ action: 'rewind_to_step', step_id: stepId, mode }));
      }
    },
    [activeTabId]
  );

  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if (e.key === 'Escape') {
        const tab = tabs.find((t) => t.id === activeTabId);
        if (tab && (tab.agentStatus === 'generating' || tab.agentStatus === 'retrying' || tab.agentStatus === 'awaiting_human')) {
          handleStopAgent();
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [tabs, activeTabId, handleStopAgent]);

  const handleApproveCommand = useCallback(
    (requestId) => {
      if (!activeTabId) return;
      if (
        !sendOpenTabSocketOrReport(
          activeTabId,
          { action: 'command_approval', request_id: requestId, approved: true },
          'approve command'
        )
      ) {
        return;
      }
      updateTab(activeTabId, { pendingApproval: null });
    },
    [activeTabId, sendOpenTabSocketOrReport, updateTab]
  );

  const handleDenyCommand = useCallback(
    (requestId) => {
      if (!activeTabId) return;
      if (
        !sendOpenTabSocketOrReport(
          activeTabId,
          { action: 'command_approval', request_id: requestId, approved: false },
          'deny command'
        )
      ) {
        return;
      }
      updateTab(activeTabId, { pendingApproval: null });
    },
    [activeTabId, sendOpenTabSocketOrReport, updateTab]
  );

  const handleToggleMode = useCallback(
    (targetMode) => {
      if (!activeTabId) return;
      const tab = tabs.find((t) => t.id === activeTabId);
      const nextMode = targetMode || (tab?.mode === 'plan' ? 'build' : 'plan');
      if (!sendOpenTabSocketOrReport(activeTabId, { action: 'set_mode', mode: nextMode }, 'switch mode')) {
        return;
      }
      updateTab(activeTabId, { mode: nextMode });
    },
    [activeTabId, sendOpenTabSocketOrReport, tabs, updateTab]
  );

  const handleApprovePlan = useCallback(
    (requestId) => {
      if (!activeTabId) return;
      if (
        !sendOpenTabSocketOrReport(
          activeTabId,
          { action: 'plan_approval', request_id: requestId, approved: true },
          'approve plan'
        )
      ) {
        return;
      }
      updateTab(activeTabId, { pendingPlanProposal: null, mode: 'build' });
    },
    [activeTabId, sendOpenTabSocketOrReport, updateTab]
  );

  const handleRefinePlan = useCallback(
    (requestId, feedback) => {
      if (!activeTabId) return;
      if (
        !sendOpenTabSocketOrReport(
          activeTabId,
          { action: 'plan_approval', request_id: requestId, approved: false, feedback },
          'refine plan'
        )
      ) {
        return;
      }
      updateTab(activeTabId, { pendingPlanProposal: null });
    },
    [activeTabId, sendOpenTabSocketOrReport, updateTab]
  );

  const handleRefreshTab = useCallback(
    (tabId) => {
      const targetId = tabId || activeTabId;
      if (!targetId) return;
      const tab = tabs.find((t) => t.id === targetId);
      if (!tab) return;

      // Authoritative reset of transient UI locks
      updateTab(targetId, {
        isRefreshing: true,
        isConnected: false,
        agentStatus: null,
        pendingApproval: null,
        pendingPlanProposal: null,
        pendingAsk: null,
        pendingDeployCredential: null,
        isDeploying: false,
      });

      const oldWs = socketsRef.current.get(targetId);
      if (oldWs) {
        try {
          oldWs.close();
        } catch {}
        socketsRef.current.delete(targetId);
      }

      connectTabSocket(
        targetId,
        tab.projectName,
        tab.model,
        undefined,
        undefined,
        tab.mode || 'build',
        true
      );

      setTimeout(() => {
        const newWs = socketsRef.current.get(targetId);
        if (newWs && newWs.readyState === WebSocket.OPEN) {
          newWs.send(JSON.stringify({ action: 'get_mcp_status' }));
          newWs.send(JSON.stringify({ action: 'list_checkpoints' }));
          newWs.send(JSON.stringify({ action: 'get_plugins_status' }));
        }
        updateTab(targetId, { isRefreshing: false });
      }, 900);
    },
    [activeTabId, tabs, connectTabSocket, updateTab]
  );

  const handleStopPreview = useCallback(() => {
    if (!activeTabId) return;
    const ws = socketsRef.current.get(activeTabId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ action: 'stop_preview' }));
    }
    updateTab(activeTabId, { previewData: null });
  }, [activeTabId, updateTab]);

  const handleSelectBranch = useCallback(
    (branchName) => {
      if (!activeTabId) return;
      const ws = socketsRef.current.get(activeTabId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ action: 'switch_branch', branch_name: branchName }));
      }
    },
    [activeTabId]
  );

  const handleCreateBranch = useCallback(
    (branchName, fromStepId) => {
      if (!activeTabId || !activeTab) return;
      const ws = socketsRef.current.get(activeTabId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        const lastStep = activeTab.checkpointTimeline?.[activeTab.checkpointTimeline.length - 1]?.step_id;
        ws.send(
          JSON.stringify({
            action: 'create_branch',
            branch_name: branchName,
            from_step_id: fromStepId || lastStep || 'step_0',
          })
        );
      }
    },
    [activeTabId, activeTab]
  );

  const handleDeleteBranch = useCallback(
    (branchName) => {
      if (!activeTabId) return;
      const ws = socketsRef.current.get(activeTabId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ action: 'delete_branch', branch_name: branchName }));
      }
    },
    [activeTabId]
  );

  const handleBranchFromStep = useCallback(
    (stepId, branchName, fromBranch) => {
      if (!activeTabId) return;
      const ws = socketsRef.current.get(activeTabId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            action: 'create_branch',
            branch_name: branchName,
            from_step_id: stepId,
            from_branch: fromBranch,
          })
        );
      }
    },
    [activeTabId]
  );

  const handleReloadMcp = useCallback(() => {
    if (!activeTabId) return;
    const ws = socketsRef.current.get(activeTabId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ action: 'reload_mcp' }));
    }
  }, [activeTabId]);

  const handleReloadPlugins = useCallback(() => {
    if (!activeTabId) return;
    const ws = socketsRef.current.get(activeTabId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ action: 'reload_plugins' }));
    }
  }, [activeTabId]);
  const handleCreateSession = useCallback((tabId, title) => {
    const socket = socketsRef.current.get(tabId);
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ action: 'create_session', title }));
    }
  }, []);

  const handleSwitchSession = useCallback((tabId, sessionId) => {
    const socket = socketsRef.current.get(tabId);
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ action: 'switch_session', sessionId }));
    }
  }, []);

  const handleDeleteSession = useCallback((tabId, sessionId) => {
    const socket = socketsRef.current.get(tabId);
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ action: 'delete_session', sessionId }));
    }
  }, []);

  const handleRenameSession = useCallback((tabId, sessionId, title) => {
    const socket = socketsRef.current.get(tabId);
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ action: 'rename_session', sessionId, title }));
    }
  }, []);

  const handleToggleSessionsDrawer = useCallback((tabId) => {
    updateTab(tabId, (t) => ({
      isSessionsDrawerOpen: !t.isSessionsDrawerOpen,
    }));
  }, [updateTab]);


  return (
    <div className="app-container">
      {/* Unified Top Tab Bar with Home tab and Context Gauge */}
      <TabBar
        tabs={tabs}
        activeTabId={activeTabId}
        isHomeActive={currentView === 'welcome'}
        onSelectHome={() => {
          setActiveCompany(null);
          setCurrentView('welcome');
        }}
        onSelectTab={(tabId) => {
          setActiveCompany(null);
          setActiveTabId(tabId);
          setCurrentView('workspace');
        }}
        onCloseTab={handleCloseTab}
        onRefreshTab={handleRefreshTab}
        onNewTab={() => {
          setCurrentView('welcome');
        }}
        theme={theme}
        onSelectTheme={setTheme}
        user={authUser}
        onSignOut={onSignOut}
      />

      {currentView === 'welcome' && !creationProgress && (
        <Suspense fallback={<div className="app-container" />}>
        <WelcomeView
          onSubmit={handleCreateProject}
          onConnectAndBuild={handleConnectAndBuild}
          onOpenProject={(proj) => handleOpenProject(proj)}
          onImportLocalProject={handleImportLocalProject}
          onDeleteProject={handleDeleteProjectFromTabs}
          onOpenCompany={handleOpenCompany}
          isTransitioning={isTransitioning}
          hardwareInfo={hardwareInfo}
          models={models}
          providers={providers}
          selectedModel={globalDefaultModel}
          reasoningEffort={reasoningEffort}
          onSelectReasoningEffort={handleSelectReasoningEffort}
          onSelectModel={(mId) => {
            setGlobalDefaultModel(mId);
            localStorage.setItem('80degrees_selected_model', mId);
            persistModelSelectionToBackend(mId, activeCompany?.projectName);
          }}
          onRefreshModels={fetchModelsAndHardware}
          prompt={welcomePrompt}
          onPromptChange={setWelcomePrompt}
          theme={theme}
          onSelectTheme={setTheme}
        />
        </Suspense>
      )}

      {creationProgress && (
        <WorkspacePreparationView progress={creationProgress} />
      )}

      {currentView === 'workspace' && activeTab && !creationProgress && (
        <Suspense fallback={<div className="app-container" />}>
        <WorkspaceView
          messages={activeTab.messages}
          onSendMessage={handleSendMessage}
          onToolResponse={handleToolResponse}
          isConnected={activeTab.isConnected}
          isAgentRunning={activeTab.agentStatus === 'generating' || activeTab.agentStatus === 'retrying'}
          agentStatus={activeTab.agentStatus}
          onClearStatus={() => updateTab(activeTab.id, { agentStatus: null })}
          onClearContext={handleClearContext}
          onUndoClear={handleUndoClear}
          previewData={activeTab.previewData}
          lastChangeTimestamp={activeTab.lastChangeTimestamp}
          onStopPreview={handleStopPreview}
          onGoBack={() => setCurrentView('welcome')}
          projectName={activeTab.projectName}
          template={activeTab.project?.template}
          pendingApproval={activeTab.pendingApproval}
          onApproveCommand={handleApproveCommand}
          onDenyCommand={handleDenyCommand}
          pendingAsk={activeTab.pendingAsk}
          pendingDeployCredential={activeTab.pendingDeployCredential}
          onSubmitDeployCredential={handleSubmitDeployCredential}
          onCancelDeployCredential={handleCancelDeployCredential}
          deployment={activeTab.project?.deployment || null}
          liveUrl={activeTab.project?.live_url || null}
          isDeploying={Boolean(activeTab.isDeploying)}
          onDeployProject={handleDeployProject}
          mode={activeTab.mode || 'build'}
          onToggleMode={handleToggleMode}
          pendingPlanProposal={activeTab.pendingPlanProposal}
          onApprovePlan={handleApprovePlan}
          onRefinePlan={handleRefinePlan}
          hardwareInfo={hardwareInfo}
          models={models}
          providers={providers}
          selectedModel={activeTab.model}
          onSelectModel={handleSelectModel}
          reasoningEffort={reasoningEffort}
          onSelectReasoningEffort={handleSelectReasoningEffort}
          openModelSelectorRequest={activeTab.openModelSelectorRequest}
          onRefreshModels={fetchModelsAndHardware}
          contextTelemetry={activeTab.contextTelemetry}
          onStopAgent={handleStopAgent}
          todoState={activeTab.todoState}
          checkpointTimeline={activeTab.checkpointTimeline}
          onRewindToStep={handleRewindToStep}
          input={activeTab.inputText || ''}
          onInputChange={(val) => updateTab(activeTab.id, { inputText: val })}
          activeBranch={activeTab.activeBranch || 'main'}
          branches={activeTab.branches || []}
          onSelectBranch={handleSelectBranch}
          onCreateBranch={handleCreateBranch}
          onDeleteBranch={handleDeleteBranch}
          onBranchFromStep={handleBranchFromStep}
          mcpState={activeTab.mcpState}
          onReloadMcp={handleReloadMcp}
          pluginsState={activeTab.pluginsState}
          onReloadPlugins={handleReloadPlugins}
          onRefreshTab={() => handleRefreshTab(activeTab.id)}
          queuedMessages={activeTab.queuedMessages}
          onRemoveQueuedMessage={handleRemoveQueuedMessage}
          sessions={activeTab.sessions || []}
          activeSessionId={activeTab.activeSessionId}
          isSessionsDrawerOpen={activeTab.isSessionsDrawerOpen ?? false}
          onToggleSessionsDrawer={() => handleToggleSessionsDrawer(activeTab.id)}
          onCreateSession={(title) => handleCreateSession(activeTab.id, title)}
          onSwitchSession={(sessionId) => handleSwitchSession(activeTab.id, sessionId)}
          onDeleteSession={(sessionId) => handleDeleteSession(activeTab.id, sessionId)}
          onRenameSession={(sessionId, title) => handleRenameSession(activeTab.id, sessionId, title)}
          availableCommands={activeTab.availableCommands || []}
          activeDepartment={activeTab.activeDepartment || 'engineering'}
          onSelectDepartment={(dept) => updateTab(activeTab.id, { activeDepartment: dept })}
          dashboardUpdateSignal={
            dashboardUpdateSignal?.project === activeTab.projectName
              ? dashboardUpdateSignal
              : null
          }
          runningDepartments={runningCompanyDeptsByProject[activeTab.projectName] || {}}
          cosNotificationSignal={
            cosNotificationSignal?.project === activeTab.projectName
              ? cosNotificationSignal
              : null
          }
          agentSpecUpdateSignal={
            agentSpecUpdateSignal?.project === activeTab.projectName
              ? agentSpecUpdateSignal
              : null
          }
          onOpenModelSelector={() => setIsGlobalModelSelectorOpen(true)}
          onSendTaskToEngineering={handleSendTaskToEngineering}
        />
        </Suspense>
      )}
      <ModelSelector
        isOpen={isGlobalModelSelectorOpen}
        onClose={() => setIsGlobalModelSelectorOpen(false)}
        selectedModel={activeTab?.model || globalDefaultModel}
        onSelectModel={(mId) => {
          handleSelectModel(mId);
          setIsGlobalModelSelectorOpen(false);
        }}
        _hardwareInfo={hardwareInfo}
        models={models}
        providers={providers}
        onRefreshModels={fetchModelsAndHardware}
      />
    </div>
  );
}

export default function App() {
  const [theme, setTheme] = useState(() => {
    try {
      const saved = localStorage.getItem('80degrees_theme');
      if (saved === 'light' || saved === 'evening' || saved === 'dark') return saved;
    } catch {}
    return 'light';
  });

  const [authState, setAuthState] = useState({
    status: 'checking',
    authRequired: true,
    user: null,
    providers: null,
    oauthError: null,
  });

  useEffect(() => {
    try {
      const root = document.documentElement;
      root.setAttribute('data-theme', theme);
      if (theme === 'dark') root.classList.add('dark');
      else root.classList.remove('dark');
      localStorage.setItem('80degrees_theme', theme);
    } catch {}
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    bootstrapAuthSession().then((res) => {
      if (cancelled) return;
      setAuthState({
        status: res.authenticated || !res.authRequired ? 'authenticated' : 'unauthenticated',
        authRequired: res.authRequired,
        user: res.user || null,
        providers: res.providers || null,
        oauthError: res.oauthError || null,
      });
    });
    const unsub = onAuthUnauthorized((reason) => {
      setAuthState((prev) =>
        prev.authRequired
          ? {
              ...prev,
              status: 'unauthenticated',
              user: null,
              oauthError:
                typeof reason === 'string' && reason
                  ? reason
                  : 'Your session expired. Please sign in again.',
            }
          : prev
      );
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  useEffect(() => {
    if (authState.status !== 'authenticated' || !authState.authRequired) return undefined;
    return startSessionKeepAlive();
  }, [authState.status, authState.authRequired]);
  const handleSignOut = useCallback(async () => {
    await signOutSession();
    setAuthState((prev) => ({
      ...prev,
      status: 'unauthenticated',
      user: null,
      oauthError: null,
    }));
  }, []);

  if (authState.status === 'checking') {
    return <div className="app-container" />;
  }

  if (authState.status === 'unauthenticated' && authState.authRequired) {
    return (
      <Suspense fallback={<div className="app-container" />}>
        <AuthView
          providers={authState.providers}
          initialError={authState.oauthError}
          theme={theme}
          onSelectTheme={setTheme}
          onAuthenticated={(user) =>
            setAuthState((prev) => ({
              ...prev,
              status: 'authenticated',
              user,
              oauthError: null,
            }))
          }
        />
      </Suspense>
    );
  }

  return (
    <StudioApp
      authUser={authState.user}
      onSignOut={handleSignOut}
      theme={theme}
      setTheme={setTheme}
    />
  );
}
