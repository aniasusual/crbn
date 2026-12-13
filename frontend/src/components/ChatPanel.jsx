import { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import ChatHeaderActionsMenu from './ChatHeaderActionsMenu';
import BranchTreeModal from './BranchTreeModal';
import GitHubSyncModal from './GitHubSyncModal';
import ChatMessage from './ChatMessage';
import CommandApproval from './CommandApproval';
import AskQuestionCard from './AskQuestionCard';
import DeploymentCredentialCard from './DeploymentCredentialCard';
import ComposerStatusHeader from './ComposerStatusHeader';
import ModelSelector from './ModelSelector';
import { findModelInCatalog } from './ReasoningEffortSelector';
import ComposerAdvancedMenu from './ComposerAdvancedMenu';
import McpConnectModal from './McpConnectModal';
import PluginsModal from './PluginsModal';
import SubagentPanel from './SubagentPanel';
import ContextGauge from './ContextGauge';
import { getSubagentSessionData, isSubagentTool, normalizeSubagentName } from './subagentUtils';
import AttachmentRibbon from './AttachmentRibbon';
import { useMediaAttachments } from '../hooks/useMediaAttachments';
import { API_BASE_URL } from '../config';
import AgentHierarchyDropdown from './company/AgentHierarchyDropdown';
import './ChatPanel.css';
import PlanProposalCard from './PlanProposalCard';
import SessionsDrawer from './SessionsDrawer';
import EngineeringComposerAutocomplete, {
  DEFAULT_ENGINEERING_COMMANDS,
  buildTriggerSuggestions,
  detectEngineeringTrigger,
} from './EngineeringComposerAutocomplete';
const SendIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="19" x2="12" y2="5"></line>
    <polyline points="5 12 12 5 19 12"></polyline>
  </svg>
);

const StopIcon = () => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
    <rect x="5" y="5" width="14" height="14" rx="2" ry="2"></rect>
  </svg>
);

const SearchIcon = ({ size = 13, className = '' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
    <circle cx="11" cy="11" r="8"></circle>
    <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
  </svg>
);

const ChevronUpIcon = ({ size = 11 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="18 15 12 9 6 15" />
  </svg>
);

const ChevronDownIcon = ({ size = 11 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const CloseIcon = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="18" y1="6" x2="6" y2="18"></line>
    <line x1="6" y1="6" x2="18" y2="18"></line>
  </svg>
);

const ArrowDownIcon = ({ size = 14, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <line x1="12" y1="4" x2="12" y2="20" />
    <polyline points="19 13 12 20 5 13" />
  </svg>
);

const extractSearchableText = (msg) => {
  if (!msg) return '';
  const parts = [];
  if (typeof msg.content === 'string') parts.push(msg.content);
  if (msg.name) parts.push(msg.name);
  if (msg.arguments) {
    parts.push(typeof msg.arguments === 'string' ? msg.arguments : JSON.stringify(msg.arguments));
  }
  if (msg.result) {
    parts.push(typeof msg.result === 'string' ? msg.result : JSON.stringify(msg.result));
  }
  if (msg.summary) parts.push(msg.summary);
  if (msg.question) parts.push(msg.question);
  if (Array.isArray(msg.questions)) {
    for (const q of msg.questions) {
      if (q.question) parts.push(q.question);
      if (Array.isArray(q.options)) {
        for (const opt of q.options) {
          parts.push(typeof opt === 'string' ? opt : opt.label || '');
        }
      }
    }
  }
  if (Array.isArray(msg.files)) {
    for (const f of msg.files) {
      if (f.name) parts.push(f.name);
    }
  }
  return parts.join(' ').toLowerCase();
};

const isUserMessage = (msg) => {
  if (!msg) return false;
  if (msg.role === 'user' || msg.type === 'user') return true;
  if (
    msg.type === 'reset_boundary' ||
    msg.type === 'reset_divider' ||
    msg.role === 'assistant' ||
    msg.type === 'assistant' ||
    msg.type === 'token' ||
    msg.type === 'thinking' ||
    msg.type === 'status' ||
    msg.type === 'compaction_divider' ||
    msg.type === 'compaction' ||
    msg.type === 'tool_call' ||
    msg.type === 'tool_result' ||
    msg.name === 'ask_human' ||
    msg.name === 'ask' ||
    msg.type === 'ask_human' ||
    (msg.question && msg.role !== 'user') ||
    msg.name === 'todo' ||
    msg.type === 'todo'
  ) {
    return false;
  }
  return Boolean(msg.content);
};

const parseTodoText = (text) => {
  if (!text || typeof text !== 'string') return [];
  const phases = [];
  let currentPhase = null;
  const lines = text.split('\n');
  for (const line of lines) {
    const phaseMatch = line.match(/^\s{2}([A-Za-z0-9_\-\s]+):$/);
    if (phaseMatch) {
      currentPhase = { name: phaseMatch[1].trim(), tasks: [] };
      phases.push(currentPhase);
      continue;
    }
    const taskMatch = line.match(/^\s*-\s*\[([ Xx])\]\s*(.+)$/);
    if (taskMatch) {
      if (!currentPhase) {
        currentPhase = { name: 'Tasks', tasks: [] };
        phases.push(currentPhase);
      }
      const isCompleted = taskMatch[1].toUpperCase() === 'X';
      let content = taskMatch[2].trim();
      let status = isCompleted ? 'completed' : 'pending';
      let blocker = null;

      if (content.endsWith('(in progress)')) {
        status = 'in_progress';
        content = content.replace(/\(in progress\)$/, '').trim();
      } else if (content.endsWith('(dropped)')) {
        status = 'abandoned';
        content = content.replace(/\(dropped\)$/, '').trim();
      } else if (content.includes('(blocked')) {
        status = 'blocked';
        const blockMatch = content.match(/\(blocked(?::\s*([^)]+))?\)$/);
        if (blockMatch && blockMatch[1]) {
          blocker = blockMatch[1].trim();
        }
        content = content.replace(/\(blocked.*?\)$/, '').trim();
      }

      currentPhase.tasks.push({ content, status, blocker });
    }
  }
  return phases;
};

const isHiddenTodoMessage = (msg) => {
  if (!msg) return false;
  const isTodo =
    msg.type === 'todo' ||
    msg.type === 'todo_update' ||
    ((msg.type === 'tool_call' || msg.type === 'tool_result') && msg.name === 'todo');
  if (!isTodo) return false;
  return !msg.is_error && !msg.result?.isError;
};

const extractPhasesFromMessage = (msg) => {
  if (!msg) return null;
  if (Array.isArray(msg.phases) && msg.phases.length > 0) {
    return { phases: msg.phases, op: msg.op || 'view' };
  }
  const rawArgs = msg.arguments || msg.data;
  if (rawArgs && Array.isArray(rawArgs.phases) && rawArgs.phases.length > 0) {
    return { phases: rawArgs.phases, op: rawArgs.op || 'view' };
  }
  const detailsPhases = msg.result?.details?.phases;
  if (Array.isArray(detailsPhases) && detailsPhases.length > 0) {
    return { phases: detailsPhases, op: msg.result?.details?.op || rawArgs?.op || 'view' };
  }
  if (msg.name === 'todo') {
    if (typeof msg.result === 'string') {
      const parsed = parseTodoText(msg.result);
      if (parsed.length > 0) return { phases: parsed, op: 'view' };
    }
    const textBlock = Array.isArray(msg.result?.content)
      ? msg.result.content.find((c) => c && c.type === 'text' && typeof c.text === 'string')?.text
      : null;
    if (textBlock) {
      const parsed = parseTodoText(textBlock);
      if (parsed.length > 0) return { phases: parsed, op: 'view' };
    }
  }
  return null;
};

export default function ChatPanel({
  messages,
  onSendMessage,
  onToolResponse,
  isConnected,
  isAgentRunning,
  agentStatus = null,
  onClearStatus,
  onClearContext,
  onUndoClear,
  pendingApproval,
  onApproveCommand,
  onDenyCommand,
  pendingAsk = null,
  pendingDeployCredential = null,
  onSubmitDeployCredential = null,
  onCancelDeployCredential = null,
  models = [],
  providers = [],
  selectedModel,
  hardwareInfo,
  onSelectModel,
  reasoningEffort = null,
  onSelectReasoningEffort = null,
  openModelSelectorRequest = null,
  onRefreshModels,
  contextTelemetry,
  onStopAgent,
  todoState = null,
  checkpointTimeline = [],
  onRewindToStep = null,
  input: controlledInput,
  onInputChange,
  projectName = '',
  _projectName = '',
  activeBranch = 'main',
  branches = [],
  onSelectBranch,
  onCreateBranch,
  onDeleteBranch,
  onBranchFromStep,
  mcpState = null,
  onReloadMcp = null,
  pluginsState = null,
  onReloadPlugins = null,
  mode = 'build',
  onToggleMode = null,
  pendingPlanProposal = null,
  onApprovePlan = null,
  onRefinePlan = null,
  onRefreshTab = null,
  queuedMessages = null,
  onRemoveQueuedMessage = null,
  sessions = [],
  activeSessionId = null,
  isSessionsDrawerOpen = false,
  onToggleSessionsDrawer = null,
  onCreateSession = null,
  onSwitchSession = null,
  onDeleteSession = null,
  onRenameSession = null,
  availableCommands = [],
  onOpenFile = null,
  companyAgents = [],
  onNavigateToAgent = null,
  isCompanyLocked = false,
  onOpenCompanyOnboarding = null,
}) {
  const textareaRef = useRef(null);
  const [undoToast, setUndoToast] = useState(null);
  const undoToastTimerRef = useRef(null);
  const [localInput, setLocalInput] = useState('');
  const input = controlledInput !== undefined ? controlledInput : localInput;
  const setInput = onInputChange || setLocalInput;
  const effectiveProjectName = projectName || _projectName;
  const [cursorPos, setCursorPos] = useState(0);
  const [acSelectedIndex, setAcSelectedIndex] = useState(0);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState(null);
  const [fetchedCommands, setFetchedCommands] = useState([]);
  const [atItems, setAtItems] = useState([]);

  useEffect(() => {
    if (!effectiveProjectName) return;
    let cancelled = false;
    fetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(effectiveProjectName)}/engineering-commands`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && Array.isArray(data?.commands) && data.commands.length > 0) {
          setFetchedCommands(data.commands);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [effectiveProjectName]);

  const effectiveCommands = useMemo(() => {
    if (Array.isArray(availableCommands) && availableCommands.length > 0) {
      return availableCommands;
    }
    if (fetchedCommands.length > 0) {
      return fetchedCommands;
    }
    return DEFAULT_ENGINEERING_COMMANDS;
  }, [availableCommands, fetchedCommands]);

  const rawTrigger = useMemo(
    () => detectEngineeringTrigger(input, cursorPos),
    [input, cursorPos]
  );
  const triggerKey = rawTrigger
    ? `${rawTrigger.type}:${rawTrigger.start}:${rawTrigger.query || ''}:${rawTrigger.commandName || ''}`
    : null;
  const activeTrigger =
    rawTrigger && triggerKey !== dismissedTriggerKey ? rawTrigger : null;

  const activeTriggerType = activeTrigger?.type || null;
  const activeTriggerQuery = activeTrigger?.query || '';
  useEffect(() => {
    if (activeTriggerType !== 'at' || !effectiveProjectName) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(effectiveProjectName)}/engineering-autocomplete?q=${encodeURIComponent(activeTriggerQuery)}`,
        { signal: controller.signal }
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (Array.isArray(data?.items)) {
            setAtItems(data.items);
          }
        })
        .catch(() => {});
    }, activeTriggerQuery ? 35 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [activeTriggerType, activeTriggerQuery, effectiveProjectName]);

  const acItems = useMemo(
    () =>
      buildTriggerSuggestions({
        trigger: activeTrigger,
        commands: effectiveCommands,
        atItems,
        models,
      }),
    [activeTrigger, effectiveCommands, atItems, models]
  );

  useEffect(() => {
    setAcSelectedIndex(0);
  }, [triggerKey]);

  const activeShellSigil = useMemo(() => {
    const t = (input || '').trimStart();
    if (t.startsWith('!!')) return '!! Shell (no-context)';
    if (t.startsWith('!')) return '! Shell';
    if (/^\$\$\s/.test(t)) return '$$ Python (no-context)';
    if (/^\$\s/.test(t)) return '$ Python';
    return null;
  }, [input]);
  const queuedItems = useMemo(() => {
    if (!queuedMessages) return [];
    const items = [];
    if (Array.isArray(queuedMessages.steering)) {
      for (const t of queuedMessages.steering) {
        items.push({ text: typeof t === 'string' ? t : t.text || JSON.stringify(t), type: 'steering' });
      }
    }
    if (Array.isArray(queuedMessages.followUp)) {
      for (const t of queuedMessages.followUp) {
        items.push({ text: typeof t === 'string' ? t : t.text || JSON.stringify(t), type: 'followUp' });
      }
    }
    return items;
  }, [queuedMessages]);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const searchInputRef = useRef(null);

  const displayMessages = useMemo(
    () => (messages || []).filter((msg) => !isHiddenTodoMessage(msg)),
    [messages]
  );

  const matches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const results = [];
    displayMessages.forEach((msg, idx) => {
      const text = extractSearchableText(msg);
      if (text.includes(q)) {
        results.push({ messageIndex: idx, id: `chat-msg-${idx}` });
      }
    });
    return results;
  }, [displayMessages, searchQuery]);

  const matchingIndices = useMemo(() => {
    return new Set(matches.map((m) => m.messageIndex));
  }, [matches]);

  const currentMatch = matches[activeMatchIndex] || null;

  useEffect(() => {
    if (!currentMatch) return;
    const el = document.getElementById(currentMatch.id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeMatchIndex, currentMatch]);

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [searchQuery]);

  const handleNextMatch = () => {
    if (matches.length === 0) return;
    setActiveMatchIndex((prev) => (prev + 1) % matches.length);
  };

  const handlePrevMatch = () => {
    if (matches.length === 0) return;
    setActiveMatchIndex((prev) => (prev - 1 + matches.length) % matches.length);
  };

  const handleCloseSearch = () => {
    setIsSearchOpen(false);
    setSearchQuery('');
  };

  const handleSearchInputKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) {
        handlePrevMatch();
      } else {
        handleNextMatch();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      handleCloseSearch();
    }
  };


  const [isModelSelectorOpen, setIsModelSelectorOpen] = useState(false);
  const [pendingSendAfterModel, setPendingSendAfterModel] = useState(false);
  const justSelectedModelRef = useRef(selectedModel || null);
  useEffect(() => {
    justSelectedModelRef.current = selectedModel || null;
  }, [selectedModel]);

  useEffect(() => {
    if (openModelSelectorRequest) {
      setIsModelSelectorOpen(true);
    }
  }, [openModelSelectorRequest]);
  const [isMcpModalOpen, setIsMcpModalOpen] = useState(false);
  const connectedMcpCount = (mcpState?.servers || []).filter(
    (s) => s.status === 'connected' && !s.disabled
  ).length;
  const [isPluginsModalOpen, setIsPluginsModalOpen] = useState(false);
  const activePluginsCount = (pluginsState?.plugins || []).filter(
    (p) => p.enabled && !p.shadowed
  ).length;
  const {
    attachments,
    isDragging,
    fileInputRef,
    openFilePicker,
    removeAttachment,
    clearAttachments,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handlePaste,
    addFiles,
  } = useMediaAttachments(projectName || _projectName);
  const [selectedSubagentMsg, setSelectedSubagentMsg] = useState(null);
  const [isTreeModalOpen, setIsTreeModalOpen] = useState(false);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const messagesEndRef = useRef(null);
  const scrollContainerRef = useRef(null);
  const isUserScrolledRef = useRef(false);

  // Progressive Reverse Tail-Windowing for 60fps rendering across thousands of turns
  const INITIAL_VISIBLE_COUNT = 40;
  const BATCH_INCREMENT = 30;
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_COUNT);
  const prevScrollHeightRef = useRef(0);
  const isExpandingRef = useRef(false);

  const allMessages = displayMessages;
  const totalMessagesCount = allMessages.length;
  const effectiveVisibleCount = isSearchOpen ? totalMessagesCount : visibleCount;
  const startIndex = Math.max(0, totalMessagesCount - effectiveVisibleCount);
  const visibleMessages = allMessages.slice(startIndex);
  const hasEarlierMessages = startIndex > 0;

  const currentModelObj =
    findModelInCatalog(models, selectedModel) ||
    (selectedModel ? { name: selectedModel, compatibility_label: 'Optimal' } : null);
  const isModelReady = Boolean(
    selectedModel &&
      (models.length === 0 ||
        models.some(
          (m) =>
            (m.canonical_id === selectedModel ||
              `${m.provider}/${m.id}` === selectedModel ||
              m.id === selectedModel) &&
            Boolean(m.has_auth || m.installed)
        ))
  );
  const handleOpenSubagent = (msg) => {
    if (msg && isSubagentTool(msg.name)) {
      setSelectedSubagentMsg(msg);
    }
  };

  const handleCloseSubagent = () => {
    setSelectedSubagentMsg(null);
  };

  // Derive active todo state from todoState prop or latest todo message
  const activeTodos = useMemo(() => {
    if (todoState && Array.isArray(todoState.phases)) {
      return todoState;
    }
    if (Array.isArray(messages)) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const extracted = extractPhasesFromMessage(messages[i]);
        if (extracted) return extracted;
      }
    }
    return null;
  }, [todoState, messages]);

  // Keep active subagent data reactive to incoming live websocket events
  const activeSubagentData = selectedSubagentMsg && isSubagentTool(selectedSubagentMsg.name)
    ? getSubagentSessionData(
        messages?.find((m) => m === selectedSubagentMsg || (selectedSubagentMsg.timestamp && m.timestamp === selectedSubagentMsg.timestamp))
        || messages?.slice().reverse().find(
          (m) =>
            (m.type === 'tool_call' || m.type === 'tool_result') &&
            isSubagentTool(m.name) &&
            (m.name === selectedSubagentMsg.name || normalizeSubagentName(m.name) === normalizeSubagentName(selectedSubagentMsg.name))
        )
        || selectedSubagentMsg,
        messages
      )
    : null;

  const handleScroll = () => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const distanceToBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const isAtBottom = distanceToBottom < 60;
    isUserScrolledRef.current = !isAtBottom;
    setShowScrollBottom(distanceToBottom > 120);

    // Auto-expand earlier messages when scrolling near the top
    if (container.scrollTop < 80 && hasEarlierMessages && !isExpandingRef.current) {
      isExpandingRef.current = true;
      prevScrollHeightRef.current = container.scrollHeight;
      setVisibleCount((prev) => Math.min(prev + BATCH_INCREMENT, totalMessagesCount));
    }
  };

  useLayoutEffect(() => {
    if (isExpandingRef.current && scrollContainerRef.current) {
      const newScrollHeight = scrollContainerRef.current.scrollHeight;
      const heightDiff = newScrollHeight - prevScrollHeightRef.current;
      if (heightDiff > 0) {
        scrollContainerRef.current.scrollTop += heightDiff;
      }
      isExpandingRef.current = false;
    }
  }, [visibleMessages.length]);

  const handleScrollToBottomClick = () => {
    isUserScrolledRef.current = false;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    setShowScrollBottom(false);
  };
  const scrollToBottom = () => {
    if (!isUserScrolledRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const executeLocalStudioSlashCommand = (rawText) => {
    const trimmed = (rawText || '').trim();
    if (!trimmed.startsWith('/')) return false;
    const match = /^\/([a-zA-Z0-9:._-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
    if (!match) return false;
    const cmd = match[1].toLowerCase();
    const args = (match[2] || '').trim();

    if (cmd === 'clear') {
      setInput('');
      clearAttachments();
      handleExecuteClear();
      return true;
    }
    if (cmd === 'new') {
      setInput('');
      clearAttachments();
      onCreateSession?.();
      return true;
    }
    if (cmd === 'sessions') {
      setInput('');
      onToggleSessionsDrawer?.();
      return true;
    }
    if (cmd === 'tree' || cmd === 'branches') {
      setInput('');
      setIsTreeModalOpen(true);
      return true;
    }
    if (cmd === 'push' || cmd === 'sync' || cmd === 'github') {
      setInput('');
      setIsSyncModalOpen(true);
      return true;
    }
    if (cmd === 'mcp' && !args) {
      setInput('');
      setIsMcpModalOpen(true);
      return true;
    }
    if ((cmd === 'plugins' || cmd === 'marketplace') && !args) {
      setInput('');
      setIsPluginsModalOpen(true);
      return true;
    }
    if (cmd === 'model' || cmd === 'models' || cmd === 'switch') {
      if (!args) {
        setInput('');
        setIsModelSelectorOpen(true);
        return true;
      }
      const q = args.toLowerCase();
      const exactOrPartial =
        models.find(
          (m) =>
            (m.canonical_id && m.canonical_id.toLowerCase() === q) ||
            `${m.provider}/${m.id}`.toLowerCase() === q ||
            (m.id && m.id.toLowerCase() === q)
        ) ||
        models.find(
          (m) =>
            Boolean(m.has_auth || m.installed) &&
            ((m.canonical_id && m.canonical_id.toLowerCase().includes(q)) ||
              (m.name && m.name.toLowerCase().includes(q)))
        );
      if (exactOrPartial) {
        const nextId = exactOrPartial.canonical_id || `${exactOrPartial.provider}/${exactOrPartial.id}`;
        justSelectedModelRef.current = nextId;
        onSelectModel?.(nextId);
        setInput('');
        return true;
      }
      setInput('');
      setIsModelSelectorOpen(true);
      return true;
    }
    if (cmd === 'effort' && args) {
      const lvl = args.toLowerCase();
      if (['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(lvl)) {
        onSelectReasoningEffort?.(lvl === 'off' ? null : lvl);
        setInput('');
        return true;
      }
    }
    if (cmd === 'plan' && !args) {
      onToggleMode?.('plan');
      setInput('');
      return true;
    }
    if ((cmd === 'build' || cmd === 'code') && !args) {
      onToggleMode?.('build');
      setInput('');
      return true;
    }
    if (cmd === 'branch' || cmd === 'fork') {
      if (!args) {
        setInput('');
        setIsTreeModalOpen(true);
        return true;
      }
      const existing = (branches || []).find((b) => (typeof b === 'string' ? b : b.name) === args);
      if (existing) {
        onSelectBranch?.(args);
      } else {
        const latestStep = checkpointTimeline?.[checkpointTimeline.length - 1];
        const latestStepId = latestStep?.step_id || latestStep?.id;
        if (latestStepId && onCreateBranch) {
          onCreateBranch(args, latestStepId, activeBranch);
        } else {
          setIsTreeModalOpen(true);
        }
      }
      setInput('');
      return true;
    }
    return false;
  };

  const dispatchSubmittedText = (textToSubmit) => {
    const raw = typeof textToSubmit === 'string' ? textToSubmit : input;
    const trimmed = raw.trim();
    const hasContent = trimmed || attachments.length > 0;
    if (!hasContent) return;

    if (attachments.length === 0 && executeLocalStudioSlashCommand(trimmed)) {
      return;
    }
    if (!isConnected) return;

    if (/^\/plan\s+\S/i.test(trimmed)) {
      onToggleMode?.('plan');
    } else if (/^\/(build|code)\s+\S/i.test(trimmed)) {
      onToggleMode?.('build');
    }

    const isModelFreeSigil =
      trimmed.startsWith('!') || /^\$\$?\s+\S/.test(trimmed);
    const effectiveModel = selectedModel || justSelectedModelRef.current;
    const isEffectiveModelReady = Boolean(
      effectiveModel &&
        (models.length === 0 ||
          models.some(
            (m) =>
              (m.canonical_id === effectiveModel ||
                `${m.provider}/${m.id}` === effectiveModel ||
                m.id === effectiveModel) &&
              Boolean(m.has_auth || m.installed)
          ))
    );
    if (!isModelFreeSigil && (!effectiveModel || !isEffectiveModelReady)) {
      setPendingSendAfterModel(true);
      setIsModelSelectorOpen(true);
      return;
    }

    const images = attachments
      .filter((a) => a.type === 'image')
      .map((a) => ({ data: a.data || a.base64, mimeType: a.mimeType, name: a.name }));
    const videos = attachments
      .filter((a) => a.type === 'video')
      .map((a) => ({
        name: a.name,
        path: a.savedPath || a.path,
        data: (a.savedPath || a.path) ? undefined : (a.data || a.base64),
        mimeType: a.mimeType,
        size: a.size,
        thumbnailUrl: a.thumbnailUrl,
      }));
    const files = attachments
      .filter((a) => a.type === 'file')
      .map((a) => ({
        name: a.name,
        path: a.savedPath || a.path,
        data: (a.savedPath || a.path) ? undefined : a.data,
        size: a.size,
        mimeType: a.mimeType,
      }));

    onSendMessage(raw, { images, videos, files });
    setInput('');
    setCursorPos(0);
    clearAttachments();
    isUserScrolledRef.current = false;
    setTimeout(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, 50);
  };

  const handleSubmit = (e) => {
    e?.preventDefault();
    dispatchSubmittedText(input);
  };

  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        setIsSearchOpen(true);
        setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 50);
        return;
      }

      if (e.key === 'Escape') {
        if (isSearchOpen) {
          e.preventDefault();
          handleCloseSearch();
          return;
        }
        if (isModelSelectorOpen) return;
        if (selectedSubagentMsg) return;

        if (isAgentRunning && onStopAgent) {
          e.preventDefault();
          onStopAgent();
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [isAgentRunning, onStopAgent, isModelSelectorOpen, selectedSubagentMsg, isSearchOpen]);


  const handleExecuteClear = () => {
    onClearContext?.();
    setUndoToast({ visible: true });
    clearTimeout(undoToastTimerRef.current);
    undoToastTimerRef.current = setTimeout(() => {
      setUndoToast(null);
    }, 8000);
  };
  const applyAutocompleteSelection = (item, method = 'tab') => {
    if (!activeTrigger || !item) return;
    const before = input.slice(0, activeTrigger.start);
    const after = input.slice(activeTrigger.end);

    // Directory or URI scheme completion (`@src/components/`, `@skill://`) -> keep open with no trailing space
    if (activeTrigger.type === 'at' || activeTrigger.type === 'caret') {
      const suffix = item.isDirectory ? '' : ' ';
      const nextText = `${before}${item.insertText}${suffix}${after.replace(/^\s+/, suffix ? '' : after)}`;
      const nextCursor = before.length + item.insertText.length + suffix.length;
      setInput(nextText);
      setCursorPos(nextCursor);
      setDismissedTriggerKey(null);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(nextCursor, nextCursor);
        }
      });
      return;
    }

    if (activeTrigger.type === 'slash_arg') {
      const fullCmd = `${before}${item.insertText}`;
      if (method !== 'tab' && !item.hasRequiredArgs && !after.trim()) {
        dispatchSubmittedText(fullCmd);
        return;
      }
      const nextText = `${fullCmd} ${after.replace(/^\s+/, '')}`;
      const nextCursor = fullCmd.length + 1;
      setInput(nextText);
      setCursorPos(nextCursor);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(nextCursor, nextCursor);
        }
      });
      return;
    }

    // Leading or inline `/` command completion
    const alreadyExact = input.trim() === item.insertText;
    const shouldCompleteOnly =
      method === 'tab' ||
      activeTrigger.start > 0 ||
      item.hasRequiredArgs ||
      (item.isSkill && !alreadyExact);

    if (shouldCompleteOnly) {
      const nextText = `${before}${item.insertText} ${after.replace(/^\s+/, '')}`;
      const nextCursor = before.length + item.insertText.length + 1;
      setInput(nextText);
      setCursorPos(nextCursor);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(nextCursor, nextCursor);
        }
      });
      return;
    }

    dispatchSubmittedText(item.insertText);
  };

  const handleKeyDown = (e) => {
    if (activeTrigger && acItems.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAcSelectedIndex((prev) => (prev + 1) % acItems.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAcSelectedIndex((prev) => (prev - 1 + acItems.length) % acItems.length);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        applyAutocompleteSelection(acItems[acSelectedIndex] || acItems[0], 'tab');
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        applyAutocompleteSelection(acItems[acSelectedIndex] || acItems[0], 'enter');
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDismissedTriggerKey(triggerKey);
        return;
      }
    }
    if (e.key === 'Escape' && isAgentRunning && onStopAgent) {
      e.preventDefault();
      onStopAgent();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  // Determine whether the agent has started streaming any content (tokens, thinking, tool calls)
  // for the current user request.
  const lastUserIndex = displayMessages.length > 0
    ? displayMessages.map((m) => m.role === 'user' || m.type === 'user').lastIndexOf(true)
    : -1;
  const messagesAfterUser = lastUserIndex >= 0 ? displayMessages.slice(lastUserIndex + 1) : displayMessages;
  const hasStreamingStarted = messagesAfterUser.some(
    (m) => m.type === 'token' || m.type === 'thinking' || m.type === 'tool_call' || m.type === 'tool_result' || m.role === 'assistant'
  );
  const showLoader = isAgentRunning && !hasStreamingStarted;

  return (
    <div className={`chat-panel ${mode === 'plan' ? 'chat-panel--plan-mode' : 'chat-panel--build-mode'} ${isSessionsDrawerOpen ? 'chat-panel--drawer-open' : 'chat-panel--drawer-collapsed'}`}>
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
            {typeof onNavigateToAgent === 'function' ? (
              <AgentHierarchyDropdown
                activeAgentId="engineering"
                companyAgents={companyAgents}
                busy={Boolean(isAgentRunning)}
                online={Boolean(isConnected)}
                isCompanyLocked={isCompanyLocked}
                onRequestUnlock={onOpenCompanyOnboarding}
                onNavigate={onNavigateToAgent}
              />
            ) : (
              <span className="chat-panel__dept-chip">
                <span className={`chat-panel__dept-dot ${isConnected ? 'is-online' : ''}`} />
                <span>Engineering</span>
              </span>
            )}
          </div>
          <div className="chat-panel__header-right">
            <button
              type="button"
              className={`chat-panel__search-toggle-btn ${isSearchOpen ? 'chat-panel__search-toggle-btn--active' : ''}`}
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
              title="Find in chat (Cmd+F)"
              aria-label="Find in chat"
            >
              <SearchIcon size={13} />
            </button>
            <ChatHeaderActionsMenu
              activeBranch={activeBranch}
              branches={branches}
              onSelectBranch={onSelectBranch}
              onDeleteBranch={onDeleteBranch}
              onOpenTreeView={() => setIsTreeModalOpen(true)}
              onOpenPush={() => setIsSyncModalOpen(true)}
              onExecuteClear={handleExecuteClear}
              isAgentRunning={Boolean(isAgentRunning)}
            />
          </div>
        </div>
        <div className="chat-panel__body-row">
          <SessionsDrawer
            sessions={sessions}
            activeSessionId={activeSessionId}
            isOpen={isSessionsDrawerOpen}
            onToggle={onToggleSessionsDrawer}
            onCreateSession={onCreateSession}
            onSwitchSession={onSwitchSession}
            onDeleteSession={onDeleteSession}
            onRenameSession={onRenameSession}
            disabled={Boolean(isAgentRunning)}
          />
          <div className="chat-panel__window">
      {/* Floating Apple-style Glassmorphic Chat Search Bar */}
      {isSearchOpen && (
        <div className="chat-panel__search-bar">
          <div className="chat-panel__search-input-wrap">
            <SearchIcon size={12} className="chat-panel__search-icon" />
            <input
              ref={searchInputRef}
              type="text"
              className="chat-panel__search-input"
              placeholder="Find in chat..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={handleSearchInputKeyDown}
              autoFocus
              spellCheck="false"
            />
          </div>

          <div className="chat-panel__search-controls">
            {searchQuery.trim() && (
              <span className="chat-panel__search-counter">
                {matches.length > 0 ? `${activeMatchIndex + 1} of ${matches.length}` : 'No matches'}
              </span>
            )}
            <div className="chat-panel__search-nav">
              <button
                type="button"
                className="chat-panel__search-nav-btn"
                onClick={handlePrevMatch}
                disabled={matches.length === 0}
                title="Previous match (Shift+Enter)"
                aria-label="Previous match"
              >
                <ChevronUpIcon size={11} />
              </button>
              <button
                type="button"
                className="chat-panel__search-nav-btn"
                onClick={handleNextMatch}
                disabled={matches.length === 0}
                title="Next match (Enter)"
                aria-label="Next match"
              >
                <ChevronDownIcon size={11} />
              </button>
            </div>
            <button
              type="button"
              className="chat-panel__search-close-btn"
              onClick={handleCloseSearch}
              title="Close search (Esc)"
              aria-label="Close search"
            >
              <CloseIcon size={11} />
            </button>
          </div>
        </div>
      )}



      <div
        className="chat-panel__messages"
        ref={scrollContainerRef}
        onScroll={handleScroll}
      >
        {hasEarlierMessages && (
          <div className="chat-panel__load-older-wrap">
            <button
              type="button"
              className="chat-panel__load-older-btn"
              onClick={() => {
                isExpandingRef.current = true;
                prevScrollHeightRef.current = scrollContainerRef.current?.scrollHeight || 0;
                setVisibleCount((prev) => Math.min(prev + BATCH_INCREMENT, totalMessagesCount));
              }}
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="18 15 12 9 6 15" />
              </svg>
              <span>Load earlier messages ({startIndex} remaining)</span>
            </button>
          </div>
        )}
        {visibleMessages.length === 0 ? (
          <div className="chat-panel__empty-state">
            <div className="chat-panel__empty-ambient-glow" aria-hidden="true" />
            <div className="chat-panel__empty-sparkle">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
              </svg>
            </div>
            <div className="chat-panel__empty-title">
              What do you want to build?
            </div>
            <div className="chat-panel__empty-desc">
              Ask questions, implement new features, or describe changes to start working in this session.
            </div>
            <div className="chat-panel__empty-suggestions">
              {[
                "Create a responsive hero section with CTA buttons",
                "Set up user authentication and database schema",
                "Inspect layout and polish UI styling",
                "Debug current preview and fix errors",
              ].map((promptText, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="chat-panel__empty-suggestion-pill"
                  onClick={() => {
                    setInput(promptText);
                    textareaRef.current?.focus();
                  }}
                >
                  <span className="chat-panel__empty-suggestion-arrow">↳</span>
                  <span>{promptText}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          (() => {
            const lastBoundaryIndex = allMessages.findLastIndex(
              (m) => m.type === 'reset_boundary' || m.type === 'reset_divider'
            );
            return visibleMessages.map((msg, idx) => {
            const i = startIndex + idx;
            const isDivider = msg.type === 'reset_boundary' || msg.type === 'reset_divider';
            const isUser = !isDivider && isUserMessage(msg);
            const isOutOfContext = lastBoundaryIndex >= 0 && i < lastBoundaryIndex;
            return (
              <div
                key={msg.id || i}
                id={`chat-msg-${i}`}
                className={`chat-panel__msg-wrapper ${isDivider ? 'chat-panel__msg-wrapper--divider' : isUser ? 'chat-panel__msg-wrapper--user' : ''} ${currentMatch?.messageIndex === i ? 'chat-panel__msg-wrapper--active-match' : ''}`}
              >
                <ChatMessage
                  message={msg}
                  isActive={isAgentRunning && i === totalMessagesCount - 1}
                  isOutOfContext={isOutOfContext}
                  isSearchActive={currentMatch?.messageIndex === i}
                  isSearchMatch={matchingIndices.has(i)}
                  onOpenSubagent={handleOpenSubagent}
                  onToolResponse={onToolResponse}
                  onSelectOption={(answer, qId) => {
                    if (onToolResponse) {
                      onToolResponse(qId || msg.id, answer);
                    } else if (onSendMessage) {
                      onSendMessage(answer);
                    }
                  }}
                  onRewindToStep={onRewindToStep}
                  onBranchFromStep={(stepId, name) => onBranchFromStep?.(stepId, name, activeBranch)}
                  onOpenFile={onOpenFile}
                />
              </div>
            );
          });
        })())}
        {/* Loader in chat area when agent is working and response has not started streaming yet */}
        {showLoader && (
          <div className="chat-msg chat-msg--assistant chat-msg--loading-stream">
            <div className="chat-msg__assistant-row">
              <div className="chat-msg__assistant-icon">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="4" y="4" width="16" height="16" rx="2" ry="2"></rect>
                  <rect x="9" y="9" width="6" height="6"></rect>
                  <line x1="9" y1="1" x2="9" y2="4"></line>
                  <line x1="15" y1="1" x2="15" y2="4"></line>
                  <line x1="9" y1="20" x2="9" y2="23"></line>
                  <line x1="15" y1="20" x2="15" y2="23"></line>
                </svg>
              </div>
              <div className="chat-msg__loading-box">
                <div className="chat-msg__pulse-dots">
                  <span className="chat-msg__dot"></span>
                  <span className="chat-msg__dot"></span>
                  <span className="chat-msg__dot"></span>
                </div>
                <span className="chat-msg__loading-text">Working on your request...</span>
              </div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {showScrollBottom && (
        <div className="chat-panel__scroll-bottom-anchor">
          <button
            type="button"
            className="chat-panel__scroll-bottom-btn"
            onClick={handleScrollToBottomClick}
            title="Scroll to bottom"
            aria-label="Scroll to bottom"
          >
            <ArrowDownIcon size={14} />
          </button>
        </div>
      )}


      <CommandApproval
        request={pendingApproval}
        onApprove={onApproveCommand}
        onDeny={onDenyCommand}
      />

      <PlanProposalCard
        proposal={pendingPlanProposal}
        onApprove={onApprovePlan}
        onRefine={onRefinePlan}
      />
      <AskQuestionCard
        key={pendingAsk?.id || 'none'}
        request={pendingAsk}
        onSubmit={(id, payload) => onToolResponse?.(id, payload)}
        onChatInstead={(id) => onToolResponse?.(id, { kind: 'chat' })}
      />
      <DeploymentCredentialCard
        key={pendingDeployCredential?.id || 'none-cred'}
        request={pendingDeployCredential}
        onSubmit={onSubmitDeployCredential}
        onCancel={onCancelDeployCredential}
      />
      {undoToast && (
        <div className="chat-panel__undo-toast">
          <span>Context reset. Previous messages dropped from model memory.</span>
          <button
            type="button"
            className="chat-panel__undo-toast-btn"
            onClick={() => {
              setUndoToast(null);
              clearTimeout(undoToastTimerRef.current);
              onUndoClear?.();
            }}
          >
            Undo
          </button>
        </div>
      )}
      {contextTelemetry && contextTelemetry.usage_pct >= 70 && (
        <div className={`chat-panel__context-alert chat-panel__context-alert--${contextTelemetry.usage_pct >= 85 ? 'critical' : 'warning'}`}>
          <div className="chat-panel__context-alert-content">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
            <span>
              Context window is <strong>{contextTelemetry.usage_pct}% full</strong>. Clear context soon to keep responses fast.
            </span>
          </div>
          <button
            type="button"
            className="chat-panel__context-alert-btn"
            onClick={handleExecuteClear}
          >
            Clear Context
          </button>
        </div>
      )}
      <form
        className="chat-panel__input-area"
        onSubmit={handleSubmit}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onPaste={handlePaste}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,video/*,.mp4,.webm,.mov,.mkv,.avi,.m4v,.pdf,.txt,.md,.json,.csv,.js,.jsx,.ts,.tsx,.py,.html,.css,.glb,.gltf,.fbx,.obj,.mp3,.wav,.ogg,.m4a,.hdr,.exr"
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files) addFiles(Array.from(e.target.files));
          }}
        />
        <div
          className={`chat-panel__input-wrapper ${
            isDragging ? 'chat-panel__input-wrapper--dragging' : ''
          }`}
        >
          <ComposerStatusHeader
            key={activeSessionId || 'default'}
            statusVariant={
              !isConnected
                ? 'offline'
                : !selectedModel || !isModelReady
                ? 'awaiting_human'
                : agentStatus === 'generating'
                ? 'generating'
                : agentStatus === 'retrying'
                ? 'retrying'
                : agentStatus === 'awaiting_human'
                ? 'awaiting_human'
                : agentStatus === 'error'
                ? 'error'
                : agentStatus === 'done'
                ? 'done'
                : 'online'
            }
            statusText={
              !isConnected
                ? 'Agent is offline · Engine disconnected'
                : !selectedModel || !isModelReady
                ? 'No model selected'
                : agentStatus === 'generating'
                ? 'Agent is generating…'
                : agentStatus === 'retrying'
                ? 'Agent is retrying…'
                : agentStatus === 'awaiting_human'
                ? 'Awaiting human response'
                : agentStatus === 'error'
                ? 'Agent stopped · Error occurred'
                : agentStatus === 'done'
                ? 'Done'
                : 'Agent is online'
            }
            action={
              !isConnected && onRefreshTab
                ? {
                    label: 'Reconnect',
                    title: 'Reconnect agent & reload project session',
                    onClick: onRefreshTab,
                  }
                : isConnected && (!selectedModel || !isModelReady)
                ? {
                    label: '✦ Select model',
                    title: 'Choose or connect a model',
                    onClick: () => setIsModelSelectorOpen(true),
                  }
                : null
            }
            todoPhases={activeTodos?.phases || []}
            queuedItems={(queuedItems || []).map((item, idx) => {
              const isSteer = item.type === 'steering';
              const isLiveSteered = isSteer && idx < (queuedMessages?.liveSteered || 0);
              return {
                id: `${item.type}-${idx}-${item.text.slice(0, 24)}`,
                text: item.text,
                badge: isSteer ? (isLiveSteered ? 'Sent' : 'Steer') : 'Next turn',
                isSteer,
                removable: Boolean(onRemoveQueuedMessage && !isLiveSteered),
                onRemove: () => onRemoveQueuedMessage?.(item.text, item.type),
              };
            })}
          />
          {attachments && attachments.length > 0 && (
            <div className="chat-panel__inline-attachments">
              <AttachmentRibbon attachments={attachments} onRemove={removeAttachment} />
            </div>
          )}
          <EngineeringComposerAutocomplete
            trigger={activeTrigger}
            items={acItems}
            selectedIndex={acSelectedIndex}
            onHoverIndex={setAcSelectedIndex}
            onSelectItem={(item, method) => applyAutocompleteSelection(item, method)}
          />
          <textarea
            ref={textareaRef}
            className="chat-panel__input"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setCursorPos(e.target.selectionStart ?? e.target.value.length);
              setDismissedTriggerKey(null);
              if (agentStatus === 'done') {
                onClearStatus?.();
              }
            }}
            onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? input.length)}
            onKeyUp={(e) => {
              if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
                setCursorPos(e.currentTarget.selectionStart ?? input.length);
              }
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              !isConnected
                ? 'Connecting...'
                : isAgentRunning
                ? 'Queue a message, /command, or @file...'
                : agentStatus === 'awaiting_human'
                ? 'Answer in the card above, or type / or @ here...'
                : mode === 'plan'
                ? 'Describe what to plan, or type / for commands, @ for files...'
                : 'Describe a change, or type / for commands, @ for files...'
            }
            disabled={!isConnected}
          />

          {/* Bottom footer containing Model Selector & Context Gauge chips on left, and send button on right */}
          <div className="chat-panel__input-footer">
            <div className="chat-panel__input-footer-left">
              {activeShellSigil && (
                <span className="eng-sigil-pill" title="Direct local execution (omp terminal sigil)">
                  {activeShellSigil}
                </span>
              )}
              <div className="chat-panel__mode-segmented" role="radiogroup" aria-label="Mode">
                <button
                  type="button"
                  className={`chat-panel__mode-seg-btn ${mode === 'build' ? 'chat-panel__mode-seg-btn--active' : ''}`}
                  onClick={() => onToggleMode?.('build')}
                  title="Build Mode: Agent directly edits and creates files"
                  aria-checked={mode === 'build'}
                  role="radio"
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
                  </svg>
                  <span>Build</span>
                </button>
                <button
                  type="button"
                  className={`chat-panel__mode-seg-btn ${mode === 'plan' ? 'chat-panel__mode-seg-btn--active-plan' : ''}`}
                  onClick={() => onToggleMode?.('plan')}
                  title="Plan Mode: Working tree is read-only. Agent explores and designs an execution plan"
                  aria-checked={mode === 'plan'}
                  role="radio"
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                    <polyline points="14 2 14 8 20 8"></polyline>
                    <line x1="16" y1="13" x2="8" y2="13"></line>
                    <line x1="16" y1="17" x2="8" y2="17"></line>
                  </svg>
                  <span>Plan</span>
                </button>
              </div>

              <button
                type="button"
                className="chat-panel__model-pill"
                onClick={() => setIsModelSelectorOpen(true)}
                title="Change active model"
              >
                <span className="chat-panel__model-pill-icon">✦</span>
                <span className="chat-panel__model-name">
                  {currentModelObj?.name || selectedModel || 'Select a model...'}
                </span>
                <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <polyline points="6 9 12 15 18 9"></polyline>
                </svg>
              </button>
            </div>

            <div className="chat-panel__input-footer-right">
              <button
                type="button"
                className="chat-panel__attach-btn"
                onClick={openFilePicker}
                title="Attach media or files"
                aria-label="Attach files"
              >
                <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path>
                </svg>
              </button>

              <ComposerAdvancedMenu
                variant="chat"
                modelObj={currentModelObj}
                models={models}
                selectedModel={selectedModel}
                selectedEffort={reasoningEffort}
                onSelectEffort={onSelectReasoningEffort}
                mcpCount={connectedMcpCount}
                onOpenMcp={() => setIsMcpModalOpen(true)}
                pluginsCount={activePluginsCount}
                onOpenPlugins={() => setIsPluginsModalOpen(true)}
              />

              {isAgentRunning ? (
                <div className="chat-panel__run-actions">
                  {(input.trim() || attachments.length > 0) && (
                    <button
                      type="submit"
                      className="chat-panel__send chat-panel__send--queue"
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
                    onClick={onStopAgent}
                    title="Stop agent (Esc)"
                    aria-label="Stop agent"
                  >
                    <StopIcon />
                  </button>
                </div>
              ) : (
                <button
                  type="submit"
                  className="chat-panel__send"
                  disabled={(!input.trim() && attachments.length === 0) || !isConnected}
                  title="Send message"
                  aria-label="Send message"
                >
                  <SendIcon />
                </button>
              )}
            </div>
          </div>
        </div>

        <ContextGauge telemetry={contextTelemetry} />
      </form>
          </div>
        </div>

      {/* Model Selector Modal */}
      <ModelSelector
        isOpen={isModelSelectorOpen}
        onClose={() => {
          setIsModelSelectorOpen(false);
          setPendingSendAfterModel(false);
        }}
        selectedModel={selectedModel}
        onSelectModel={(mId) => {
          justSelectedModelRef.current = mId;
          onSelectModel?.(mId);
          if (pendingSendAfterModel) {
            setPendingSendAfterModel(false);
            setTimeout(() => {
              const form = document.querySelector('.chat-panel__input-area');
              if (form) form.requestSubmit();
            }, 50);
          }
        }}
        hardwareInfo={hardwareInfo}
        models={models}
        providers={providers}
        onRefreshModels={onRefreshModels}
      />

      {/* Subagent Activity Panel Overlay */}
      {activeSubagentData && (
        <SubagentPanel
          subagent={activeSubagentData}
          onClose={handleCloseSubagent}
          isActive={isAgentRunning}
        />
      )}

      {/* Complete Branch & Checkpoint Tree Modal */}
      <BranchTreeModal
        isOpen={isTreeModalOpen}
        onClose={() => setIsTreeModalOpen(false)}
        projectName={projectName || _projectName}
        activeBranch={activeBranch}
        onSelectBranch={onSelectBranch}
        onBranchFromStep={onBranchFromStep}
      />

      {/* GitHub Sync & Publish Modal */}
      <GitHubSyncModal
        isOpen={isSyncModalOpen}
        onClose={() => setIsSyncModalOpen(false)}
        projectName={projectName || _projectName}
        activeBranch={activeBranch}
        isAgentRunning={Boolean(isAgentRunning)}
      />

      {/* MCP Connect Modal */}
      <McpConnectModal
        isOpen={isMcpModalOpen}
        onClose={() => setIsMcpModalOpen(false)}
        projectName={projectName || _projectName}
        onReloadMcp={onReloadMcp}
      />

      {/* Plugins & Extensions Modal */}
      <PluginsModal
        isOpen={isPluginsModalOpen}
        onClose={() => setIsPluginsModalOpen(false)}
        projectName={projectName || _projectName}
        onReloadPlugins={onReloadPlugins}
      />

      </div>
    </div>
  );
}
