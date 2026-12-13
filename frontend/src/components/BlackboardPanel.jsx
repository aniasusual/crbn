import { useState, useEffect, useCallback, useRef } from 'react';
import { API_BASE_URL } from '../config';
import { getAgentaSessionHeaders } from '../lib/agenta-session';
import MediaArtifactPreview, {
  extractMediaPathsFromRecord,
} from './company/MediaArtifactPreview';
import { ConnectIntegrationModal } from './company/AgentaIntegrationsSection';
import {
  cleanHumanText,
  distillArtifactTitle,
  summarizeApprovalPayload,
} from '../lib/dashboard-distiller';
import './BlackboardPanel.css';

const TASK_STATUS_GROUPS = [
  { key: 'in_progress', label: 'In progress', dotVar: 'var(--ag-run-status-processing)' },
  { key: 'review', label: 'In review', dotVar: 'var(--ag-run-status-warning)' },
  { key: 'blocked', label: 'Blocked', dotVar: 'var(--ag-run-status-error)' },
  { key: 'backlog', label: 'Backlog', dotVar: 'var(--ag-run-status-default)' },
  { key: 'done', label: 'Done', dotVar: 'var(--ag-run-status-success)' },
];

const TASK_STATUS_BY_KEY = Object.fromEntries(
  TASK_STATUS_GROUPS.map((g) => [g.key, g])
);

const PRIORITY_STYLES = {
  urgent: { label: 'Urgent', tone: 'error' },
  high: { label: 'High', tone: 'warning' },
  medium: { label: 'Medium', tone: 'neutral' },
  low: { label: 'Low', tone: 'muted' },
};

const ARTIFACT_TYPE_LABELS = {
  git_milestone: { label: 'Git milestone', tone: 'success' },
  release_notes: { label: 'Release notes', tone: 'success' },
  launch_kit: { label: 'Launch kit', tone: 'warning' },
  bug_reproduction: { label: 'Bug report', tone: 'error' },
  research: { label: 'Research', tone: 'neutral' },
  live_url: { label: 'Live URL', tone: 'neutral' },
  demo_video: { label: 'Demo video', tone: 'warning' },
  carousel_deck: { label: 'Carousel deck', tone: 'neutral' },
  social_graphic: { label: 'Social graphic', tone: 'neutral' },
  ad_creative: { label: 'Ad creative', tone: 'warning' },
  ad_campaign: { label: 'Ad campaign', tone: 'warning' },
  generic: { label: 'Artifact', tone: 'muted' },
};

const ACTION_CONNECT_DEFAULTS = {
  publish_release: { defaultKey: 'github', verb: 'Publish Release' },
  publish_post: { defaultKey: 'twitter', verb: 'Publish' },
  send_campaign: { defaultKey: 'gmail', verb: 'Send' },
  send_proposal: { defaultKey: 'gmail', verb: 'Send' },
  launch_ad_campaign: { defaultKey: 'meta_ads', verb: 'Launch' },
  ad_spend_change: { defaultKey: 'meta_ads', verb: 'Update' },
};

function resolveApprovalIntegrationTarget(item) {
  const action = String(item?.action_type || '').toLowerCase();
  const meta = ACTION_CONNECT_DEFAULTS[action];
  if (!meta) return null;
  const payload = item?.payload && typeof item.payload === 'object' ? item.payload : {};
  const rawPlatform = String(
    payload.platform || payload.channel || payload.provider || meta.defaultKey
  )
    .trim()
    .toLowerCase();
  const normalizedKey =
    rawPlatform === 'x' ? 'twitter' : rawPlatform === 'meta' ? 'meta_ads' : rawPlatform;
  return {
    key: normalizedKey || meta.defaultKey,
    verb: meta.verb,
  };
}
const PlusIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M224,128a8,8,0,0,1-8,8H136v80a8,8,0,0,1-16,0V136H40a8,8,0,0,1,0-16h80V40a8,8,0,0,1,16,0v80h80A8,8,0,0,1,224,128Z" />
  </svg>
);

const CloseIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z" />
  </svg>
);

const ArrowClockwiseIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M240,56v48a8,8,0,0,1-8,8H184a8,8,0,0,1,0-16H211.4L184.81,71.64l-.25-.24a80,80,0,1,0-1.67,114.78,8,8,0,0,1,11,11.63A95.44,95.44,0,0,1,128,224h-1.32A96,96,0,1,1,195.75,60L224,85.8V56a8,8,0,1,1,16,0Z" />
  </svg>
);

const CheckIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z" />
  </svg>
);

const ArrowUpRightIcon = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M200,64V168a8,8,0,0,1-16,0V83.31L69.66,197.66a8,8,0,0,1-11.32-11.32L172.69,72H88a8,8,0,0,1,0-16H192A8,8,0,0,1,200,64Z" />
  </svg>
);

const ChevronDownIcon = ({ size = 11 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
    <path d="M213.66,101.66l-80,80a8,8,0,0,1-11.32,0l-80-80A8,8,0,0,1,53.66,90.34L128,164.69l74.34-74.35a8,8,0,0,1,11.32,11.32Z" />
  </svg>
);

function formatRelativeTime(iso) {
  if (!iso) return '';
  try {
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return 'just now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return `${Math.floor(diffSec / 86400)}d ago`;
  } catch {
    return '';
  }
}

const DEFAULT_ENGINEERING_OPTION = {
  id: 'engineering',
  name: 'Engineering Agent',
  role: 'Full-Stack Coding & Dev Server Agent',
  initials: 'ENG',
  color: '#EA580C',
  workflowId: '00000000-0000-4000-8000-000000000e01',
  isCustom: false,
  isEngineering: true,
};

function resolveTaskAssignee(task, roster = []) {
  if (!task || typeof task !== 'object') return null;
  const rawKey =
    task.assignee_workflow_id ||
    task.assignee_agent_id ||
    task.assignee_role ||
    '';
  const clean = String(rawKey).trim();
  const lower = clean.toLowerCase();
  const matched = clean
    ? roster.find(
        (a) =>
          (a.workflowId && String(a.workflowId).toLowerCase() === lower) ||
          (a.id && String(a.id).toLowerCase() === lower) ||
          (a.slug && String(a.slug).toLowerCase() === lower) ||
          (a.initials && String(a.initials).toLowerCase() === lower) ||
          (a.name && String(a.name).toLowerCase() === lower)
      )
    : null;

  if (matched) {
    return {
      id: matched.id,
      name: matched.name,
      initials: matched.initials,
      color: matched.color || '#3B82F6',
      workflowId: matched.workflowId || clean,
      isCustom: Boolean(matched.isCustom),
      isEngineering: Boolean(matched.isEngineering || matched.id === 'engineering'),
      removed: false,
      selectValue: matched.workflowId || matched.id,
    };
  }

  if (task.assignee_initials || task.assignee_name) {
    return {
      id: task.assignee_role || clean,
      name: task.assignee_name || task.assignee_role || 'Agent',
      initials: task.assignee_initials || 'AG',
      color: task.assignee_color || '#3B82F6',
      workflowId: task.assignee_workflow_id || clean || undefined,
      isCustom: Boolean(task.assignee_is_custom),
      isEngineering: Boolean(
        task.assignee_is_engineering || task.assignee_role === 'engineering'
      ),
      removed: false,
      selectValue: task.assignee_workflow_id || task.assignee_agent_id || task.assignee_role || '',
    };
  }

  if (task.assignee_removed) {
    return { removed: true, selectValue: '' };
  }

  return null;
}

export default function BlackboardPanel({
  projectName,
  companyAgents = [],
  isReady = true,
  theme = 'dark',
  embedded = false,
  isOpen,
  onClose,
  onMetricsUpdate,
  onSendTaskToEngineering,
  onOpenSpecialistChat,
  onOpenDeliverable,
}) {
  const [activeTab, setActiveTab] = useState('kanban');
  const userPickedTabRef = useRef(false);
  const isOfflineRef = useRef(false);
  const [showResolvedApprovals, setShowResolvedApprovals] = useState(false);
  const [showCompletedTasks, setShowCompletedTasks] = useState(false);
  const [tasks, setTasks] = useState([]);
  const [approvals, setApprovals] = useState([]);
  const [artifacts, setArtifacts] = useState([]);
  const [_briefing, setBriefing] = useState(null);
  const [liveAgents, setLiveAgents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // New task creation state
  const [showNewTaskForm, setShowNewTaskForm] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskDesc, setNewTaskDesc] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState('medium');
  const [newTaskAssignee, setNewTaskAssignee] = useState('');
  const [newTaskDepId, setNewTaskDepId] = useState('');
  const [isCreatingTask, setIsCreatingTask] = useState(false);

  // Approval notes state (approvalId -> string)
  const [approvalNotes, setApprovalNotes] = useState({});
  const [resolvingId, setResolvingId] = useState(null);
  const [continuationByApprovalId, setContinuationByApprovalId] = useState({});
  const [lastContinuation, setLastContinuation] = useState(null);
  const [lastTaskDispatch, setLastTaskDispatch] = useState(null);
  const [readiness, setReadiness] = useState(null);
  const [connectApprovalCtx, setConnectApprovalCtx] = useState(null);
  // Artifact filter state
  const [artifactFilter, setArtifactFilter] = useState('all');
  const [taskFilter, setTaskFilter] = useState('all');
  const [expandedTaskIds, setExpandedTaskIds] = useState({});
  const [expandedChangelogById, setExpandedChangelogById] = useState({});

  useEffect(() => {
    userPickedTabRef.current = false;
    setShowResolvedApprovals(false);
  }, [projectName]);

  const handleToggleChangelogPreview = async (artId, mdPath = 'company/CHANGELOG.md') => {
    if (expandedChangelogById[artId]?.open) {
      setExpandedChangelogById((prev) => ({
        ...prev,
        [artId]: { ...prev[artId], open: false },
      }));
      return;
    }
    if (expandedChangelogById[artId]?.content) {
      setExpandedChangelogById((prev) => ({
        ...prev,
        [artId]: { ...prev[artId], open: true },
      }));
      return;
    }
    setExpandedChangelogById((prev) => ({
      ...prev,
      [artId]: { open: true, loading: true, content: '' },
    }));
    try {
      const headers = await getAgentaSessionHeaders();
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          projectName
        )}/company/dashboard-artifact?dept=growth&path=${encodeURIComponent(mdPath)}`,
        { headers }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setExpandedChangelogById((prev) => ({
          ...prev,
          [artId]: {
            open: true,
            loading: false,
            content:
              res.status === 404
                ? 'CHANGELOG.md has not been generated yet.'
                : json?.detail || `Failed to load CHANGELOG.md (HTTP ${res.status}).`,
          },
        }));
        return;
      }
      setExpandedChangelogById((prev) => ({
        ...prev,
        [artId]: {
          open: true,
          loading: false,
          content: json?.content || 'CHANGELOG.md is empty.',
        },
      }));
    } catch {
      setExpandedChangelogById((prev) => ({
        ...prev,
        [artId]: { open: true, loading: false, content: 'Could not load CHANGELOG.md.' },
      }));
    }
  };
  const baseUrl = projectName
    ? `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/blackboard`
    : null;

  const fetchBlackboardData = useCallback(
    async (silent = false) => {
      if (!baseUrl || !isReady) return;
      if (!silent) setLoading(true);
      try {
        const sessionHeaders = await getAgentaSessionHeaders();
        const readinessUrl = projectName
          ? `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/readiness`
          : null;
        const [tasksRes, approvalsRes, artifactsRes, briefingRes, readinessRes] = await Promise.all([
          fetch(`${baseUrl}/tasks`, { headers: sessionHeaders }),
          fetch(`${baseUrl}/approvals`, { headers: sessionHeaders }),
          fetch(`${baseUrl}/artifacts`, { headers: sessionHeaders }),
          fetch(`${baseUrl}/briefing`, { headers: sessionHeaders }),
          readinessUrl ? fetch(readinessUrl, { headers: sessionHeaders }).catch(() => null) : Promise.resolve(null),
        ]);
        let nextTasks = [];
        let nextApprovals = [];
        let nextArtifacts = [];

        if (tasksRes.ok) {
          const d = await tasksRes.json();
          nextTasks = Array.isArray(d?.tasks) ? d.tasks : [];
          setTasks(nextTasks);
          if (Array.isArray(d?.agents) && d.agents.length > 0) {
            setLiveAgents(d.agents);
          }
        }
        if (approvalsRes.ok) {
          const d = await approvalsRes.json();
          nextApprovals = Array.isArray(d?.approvals) ? d.approvals : [];
          setApprovals(nextApprovals);
        }
        if (artifactsRes.ok) {
          const d = await artifactsRes.json();
          nextArtifacts = Array.isArray(d?.artifacts) ? d.artifacts : [];
          setArtifacts(nextArtifacts);
        }
        let isStillProvisioning = false;
        if (briefingRes.ok) {
          const nextBriefing = await briefingRes.json();
          isStillProvisioning = Boolean(nextBriefing?.provisioning);
          isOfflineRef.current = Boolean(nextBriefing?.offline || nextBriefing?.provisioning);
          setBriefing(nextBriefing);
          if (Array.isArray(nextBriefing?.agents) && nextBriefing.agents.length > 0) {
            setLiveAgents(nextBriefing.agents);
          }
        }
        if (readinessRes && readinessRes.ok) {
          const nextReadiness = await readinessRes.json().catch(() => null);
          if (nextReadiness) setReadiness(nextReadiness);
        }
        const failedRes = [tasksRes, approvalsRes, artifactsRes, briefingRes].find((r) => !r.ok);
        if (failedRes) {
          const errData = await failedRes.json().catch(() => ({}));
          setError(
            errData?.detail ||
              `Blackboard runtime unavailable (HTTP ${failedRes.status}). Verify Agenta is running and click Refresh.`
          );
        } else if (isStillProvisioning) {
          setError('Connecting to Agenta runtime to finish company setup…');
        } else {
          setError(null);
        }
        const pendingCount = nextApprovals.filter((a) => a.status === 'pending').length;
        if (!userPickedTabRef.current && pendingCount > 0) {
          setActiveTab('approvals');
        }

        if (typeof onMetricsUpdate === 'function') {
          onMetricsUpdate({
            totalTasks: nextTasks.length,
            inProgressTasks: nextTasks.filter((t) => t.status === 'in_progress').length,
            blockedTasks: nextTasks.filter((t) => t.status === 'blocked').length,
            doneTasks: nextTasks.filter((t) => t.status === 'done').length,
            pendingApprovals: pendingCount,
            totalArtifacts: nextArtifacts.length,
          });
        }
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : 'Failed to load Blackboard');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [baseUrl, isReady, onMetricsUpdate, projectName]
  );

  useEffect(() => {
    if (!projectName || !isReady) return;
    let cancelled = false;
    let timerId = null;

    const scheduleNext = () => {
      if (cancelled) return;
      const delayMs = isOfflineRef.current ? 15000 : 5000;
      timerId = setTimeout(async () => {
        if (cancelled) return;
        if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
          await fetchBlackboardData(true);
        }
        scheduleNext();
      }, delayMs);
    };

    fetchBlackboardData(false).finally(scheduleNext);
    return () => {
      cancelled = true;
      clearTimeout(timerId);
    };
  }, [projectName, isReady, fetchBlackboardData]);
  const handleCreateTask = async (e) => {
    e.preventDefault();
    if (!baseUrl || !newTaskTitle.trim() || isCreatingTask) return;
    setIsCreatingTask(true);
    try {
      const sessionHeaders = await getAgentaSessionHeaders();
      const payload = {
        title: newTaskTitle.trim(),
        description: newTaskDesc.trim() || undefined,
        priority: newTaskPriority,
        dependencies: newTaskDepId ? [newTaskDepId] : [],
        ...(newTaskAssignee ? { assignee_agent_id: newTaskAssignee } : {}),
      };
      const res = await fetch(`${baseUrl}/tasks`, {
        method: 'POST',
        headers: { ...sessionHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.continuation?.dispatched || data?.continuation?.needsModelSetup) {
          setLastTaskDispatch({
            taskTitle: data?.task?.title || newTaskTitle.trim() || 'Task',
            ...data.continuation,
          });
        }
        setNewTaskTitle('');
        setNewTaskDesc('');
        setNewTaskPriority('medium');
        setNewTaskAssignee('');
        setNewTaskDepId('');
        setShowNewTaskForm(false);
        await fetchBlackboardData(true);
      } else {
        const errData = await res.json().catch(() => ({}));
        setError(errData?.detail || `Failed to create task (HTTP ${res.status}).`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error creating task.');
    } finally {
      setIsCreatingTask(false);
    }
  };

  const handleUpdateTaskStatus = async (taskId, nextStatus) => {
    if (!baseUrl || !taskId) return;
    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, status: nextStatus } : t)));
    try {
      const sessionHeaders = await getAgentaSessionHeaders();
      const res = await fetch(`${baseUrl}/tasks/${encodeURIComponent(taskId)}`, {
        method: 'PATCH',
        headers: { ...sessionHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const disp =
          (Array.isArray(data?.unblocked_dispatches) && data.unblocked_dispatches[0]) ||
          data?.continuation;
        if (disp?.dispatched || disp?.needsModelSetup) {
          setLastTaskDispatch({
            taskTitle: data?.task?.title || 'Task',
            ...disp,
          });
        }
      } else {
        const errData = await res.json().catch(() => ({}));
        setError(errData?.detail || `Failed to update task status (HTTP ${res.status}).`);
      }
      await fetchBlackboardData(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error updating task.');
      await fetchBlackboardData(true);
    }
  };

  const activeRoster = (() => {
    const source = liveAgents.length > 0 ? liveAgents : companyAgents;
    const list = Array.isArray(source) ? [...source] : [];
    if (!list.some((a) => a.id === 'engineering' || a.isEngineering)) {
      list.push(DEFAULT_ENGINEERING_OPTION);
    }
    return list;
  })();

  const handleUpdateTaskAssignee = async (taskId, nextAssigneeValue) => {
    if (!baseUrl || !taskId) return;
    const matched = resolveTaskAssignee({ assignee_agent_id: nextAssigneeValue }, activeRoster);
    setTasks((prev) =>
      prev.map((t) =>
        t.id === taskId
          ? {
              ...t,
              assignee_agent_id: nextAssigneeValue || null,
              assignee_workflow_id: matched?.workflowId || nextAssigneeValue || null,
              assignee_role: matched?.id || null,
              assignee_name: matched?.name || null,
              assignee_initials: matched?.initials || null,
              assignee_color: matched?.color || null,
              assignee_is_engineering: Boolean(matched?.isEngineering),
              assignee_removed: false,
            }
          : t
      )
    );
    try {
      const sessionHeaders = await getAgentaSessionHeaders();
      const res = await fetch(`${baseUrl}/tasks/${encodeURIComponent(taskId)}`, {
        method: 'PATCH',
        headers: { ...sessionHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignee_agent_id: nextAssigneeValue || null,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setError(errData?.detail || `Failed to reassign task (HTTP ${res.status}).`);
      }
      await fetchBlackboardData(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error reassigning task.');
      await fetchBlackboardData(true);
    }
  };

  const handleOpenTaskInAgentChat = (task) => {
    if (!task) return;
    const resolvedAssignee = resolveTaskAssignee(task, activeRoster);
    const isSpecialist =
      Boolean(resolvedAssignee && !resolvedAssignee.removed) &&
      !resolvedAssignee.isEngineering &&
      resolvedAssignee.id !== 'engineering';

    if (isSpecialist && typeof onOpenSpecialistChat === 'function') {
      if (task.id && task.status === 'backlog') {
        handleUpdateTaskStatus(task.id, 'in_progress');
      }
      onOpenSpecialistChat(
        {
          id: resolvedAssignee.id,
          name: resolvedAssignee.name,
          initials: resolvedAssignee.initials,
          workflowId: resolvedAssignee.workflowId,
        },
        task
      );
      return;
    }

    if (!isSpecialist && typeof onSendTaskToEngineering === 'function') {
      onSendTaskToEngineering(task);
    }
  };
  const handleResolveApproval = async (approvalId, resolutionStatus) => {
    if (!baseUrl || !approvalId || resolvingId) return;
    setResolvingId(approvalId);
    try {
      const sessionHeaders = await getAgentaSessionHeaders();
      const notes = (approvalNotes[approvalId] || '').trim();
      const res = await fetch(`${baseUrl}/approvals/${encodeURIComponent(approvalId)}/resolve`, {
        method: 'POST',
        headers: { ...sessionHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: resolutionStatus,
          ...(notes ? { founder_notes: notes } : {}),
        }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const cont = data?.continuation || data?.approval?.continuation;
        const receipt = data?.execution_receipt || data?.approval?.execution_receipt || null;
        if (cont || receipt) {
          if (cont) {
            setContinuationByApprovalId((prev) => ({ ...prev, [approvalId]: cont }));
          }
          setLastContinuation({
            approvalId,
            status: resolutionStatus,
            actionType: data?.approval?.action_type || 'action',
            receipt,
            ...(cont || {}),
          });
        }
        await fetchBlackboardData(true);
      } else {
        const errData = await res.json().catch(() => ({}));
        setError(errData?.detail || `Approval execution failed (HTTP ${res.status}).`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error resolving approval.');
    } finally {
      setResolvingId(null);
    }
  };

  if (!isOpen) return null;

  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  const resolvedApprovals = approvals.filter((a) => a.status !== 'pending');
  const taskTitleById = new Map(tasks.map((t) => [t.id, t.title]));

  const humanArtifacts = artifacts.filter(
    (a) => a.type !== 'git_milestone' && a.data?.artifact_kind !== 'git_milestone'
  );
  const activeTasksCount = tasks.filter((t) => t.status !== 'done').length;
  const doneTasksCount = tasks.length - activeTasksCount;
  const filteredArtifacts =
    artifactFilter === 'all'
      ? humanArtifacts
      : humanArtifacts.filter(
          (a) =>
            a.type === artifactFilter ||
            (a.data && a.data.artifact_kind === artifactFilter)
        );
  return (
    <aside
      className={`ag-bb-panel ${embedded ? 'ag-bb-panel--embedded' : ''} ${
        theme === 'light' ? 'ag-bb-theme-light' : 'ag-bb-theme-dark'
      }`}
      aria-label="Company Board"
    >
      <div className="ag-bb-header">
        <div className="ag-bb-header__bar">
          <div className="ag-bb-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'approvals'}
              className={`ag-bb-tab ${activeTab === 'approvals' ? 'ag-bb-tab--active' : ''}`}
              onClick={() => {
                userPickedTabRef.current = true;
                setActiveTab('approvals');
              }}
            >
              <span>Needs approval</span>
              <span
                className={`ag-bb-tab__badge ${
                  pendingApprovals.length > 0 ? 'ag-bb-tab__badge--warning' : ''
                }`}
              >
                {pendingApprovals.length}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'kanban'}
              className={`ag-bb-tab ${activeTab === 'kanban' ? 'ag-bb-tab--active' : ''}`}
              onClick={() => {
                userPickedTabRef.current = true;
                setActiveTab('kanban');
              }}
            >
              <span>Tasks</span>
              <span className="ag-bb-tab__badge">{activeTasksCount}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'artifacts'}
              className={`ag-bb-tab ${activeTab === 'artifacts' ? 'ag-bb-tab--active' : ''}`}
              onClick={() => {
                userPickedTabRef.current = true;
                setActiveTab('artifacts');
              }}
            >
              <span>Deliverables</span>
              <span className="ag-bb-tab__badge">{humanArtifacts.length}</span>
            </button>
          </div>

          <div className="ag-bb-header__actions">
            {activeTab === 'kanban' && (
              <button
                type="button"
                className="ag-bb-btn ag-bb-btn--primary ag-bb-btn--sm"
                onClick={() => setShowNewTaskForm((v) => !v)}
              >
                <PlusIcon size={13} />
                <span>{showNewTaskForm ? 'Cancel' : 'New task'}</span>
              </button>
            )}
            <button
              type="button"
              className="ag-bb-btn ag-bb-btn--ghost ag-bb-btn--icon-sm"
              onClick={() => fetchBlackboardData(false)}
              title="Refresh"
              aria-label="Refresh board"
            >
              <ArrowClockwiseIcon size={14} />
            </button>
            {typeof onClose === 'function' && (
              <button
                type="button"
                className="ag-bb-btn ag-bb-btn--ghost ag-bb-btn--icon-sm"
                onClick={onClose}
                title="Close"
                aria-label="Close board"
              >
                <CloseIcon size={15} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="ag-bb-body ag-scroll-quiet">
        {error && <div className="ag-bb-callout ag-bb-callout--error">{error}</div>}

        {/* TAB 1: KANBAN */}
        {activeTab === 'kanban' && (
          <>
            {(lastTaskDispatch?.dispatched || lastTaskDispatch?.needsModelSetup) && (
              <div
                className="ag-bb-card"
              >
                <div className="ag-bb-card__header">
                  <span className="ag-bb-card__title">
                    {lastTaskDispatch.needsModelSetup
                      ? `${
                          lastTaskDispatch.agentInitials
                            ? `${lastTaskDispatch.agentInitials} · ${lastTaskDispatch.agentName || 'Specialist'}`
                            : lastTaskDispatch.agentName || 'Agent'
                        } needs a model selected before running this task`
                      : `${
                          lastTaskDispatch.agentInitials
                            ? `${lastTaskDispatch.agentInitials} · ${lastTaskDispatch.agentName || 'Specialist'}`
                            : lastTaskDispatch.agentName || 'Agent'
                        } started working on unblocked task`}
                  </span>
                  {typeof onOpenSpecialistChat === 'function' && lastTaskDispatch.workflowId && (
                    <button
                      type="button"
                      className={`ag-bb-btn ${
                        lastTaskDispatch.needsModelSetup ? 'ag-bb-btn--primary' : 'ag-bb-btn--outline'
                      } ag-bb-btn--xs`}
                      onClick={() =>
                        onOpenSpecialistChat({
                          id: lastTaskDispatch.agentId,
                          name: lastTaskDispatch.agentName,
                          initials: lastTaskDispatch.agentInitials,
                          workflowId: lastTaskDispatch.workflowId,
                          sessionId: lastTaskDispatch.sessionId,
                        })
                      }
                    >
                      <span>{lastTaskDispatch.needsModelSetup ? 'Choose model' : 'View live session'}</span>
                      <ArrowUpRightIcon size={11} />
                    </button>
                  )}
                </div>
              </div>
            )}

            {showNewTaskForm && (
              <form className="ag-bb-card ag-bb-form" onSubmit={handleCreateTask}>
                <div className="ag-bb-form__header">Create task</div>
                <input
                  type="text"
                  className="ag-bb-input"
                  placeholder="Task title"
                  value={newTaskTitle}
                  onChange={(e) => setNewTaskTitle(e.target.value)}
                  required
                />
                <textarea
                  className="ag-bb-textarea"
                  placeholder="Description or acceptance criteria (optional)"
                  rows={2}
                  value={newTaskDesc}
                  onChange={(e) => setNewTaskDesc(e.target.value)}
                />
                <div className="ag-bb-form__row">
                  <div className="ag-bb-field">
                    <label className="ag-bb-label">Assignee</label>
                    <select
                      className="ag-bb-select"
                      value={newTaskAssignee}
                      onChange={(e) => setNewTaskAssignee(e.target.value)}
                    >
                      <option value="">Unassigned</option>
                      {activeRoster.map((agent) => {
                        const val = agent.workflowId || agent.id;
                        return (
                          <option key={val} value={val}>
                            {agent.initials} · {agent.name}
                            {agent.isCustom ? ' (Custom)' : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <div className="ag-bb-field">
                    <label className="ag-bb-label">Priority</label>
                    <select
                      className="ag-bb-select"
                      value={newTaskPriority}
                      onChange={(e) => setNewTaskPriority(e.target.value)}
                    >
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                      <option value="urgent">Urgent</option>
                    </select>
                  </div>
                  <div className="ag-bb-field">
                    <label className="ag-bb-label">Blocked by</label>
                    <select
                      className="ag-bb-select"
                      value={newTaskDepId}
                      onChange={(e) => setNewTaskDepId(e.target.value)}
                    >
                      <option value="">None</option>
                      {tasks
                        .filter((t) => t.status !== 'done')
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.title.slice(0, 44)}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="ag-bb-form__actions">
                    <button
                      type="button"
                      className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--sm"
                      onClick={() => setShowNewTaskForm(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="ag-bb-btn ag-bb-btn--primary ag-bb-btn--sm"
                      disabled={isCreatingTask || !newTaskTitle.trim()}
                    >
                      {isCreatingTask ? 'Saving…' : 'Create'}
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* Status Filter Bar — only shown when more than 3 tasks exist */}
            {tasks.length > 3 && (
              <div className="ag-bb-filter-bar">
                {[
                  { id: 'all', label: 'All', count: tasks.length },
                  ...TASK_STATUS_GROUPS.map((g) => ({
                    id: g.key,
                    label: g.label,
                    dotVar: g.dotVar,
                    count: tasks.filter((t) => t.status === g.key).length,
                  })),
                ]
                  .filter((f) => f.id === 'all' || f.count > 0)
                  .map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      className={`ag-bb-filter-btn ${
                        taskFilter === f.id ? 'ag-bb-filter-btn--active' : ''
                      }`}
                      onClick={() => setTaskFilter(f.id)}
                    >
                      {f.dotVar && (
                        <span
                          className="ag-bb-status-dot"
                          style={{ background: f.dotVar }}
                        />
                      )}
                      <span>{f.label}</span>
                      <span className="ag-bb-filter-btn__count">{f.count}</span>
                    </button>
                  ))}
              </div>
            )}

            {/* Task Groups & Cards */}
            {tasks.length === 0 ? (
              <div className="ag-bb-empty-box">
                {loading
                  ? 'Loading…'
                  : 'Nothing running right now. Ask Chief of Staff on the left what to tackle next.'}
              </div>
            ) : (
              <div className="ag-bb-task-groups">
                {activeTasksCount === 0 && taskFilter === 'all' && !showCompletedTasks && (
                  <div className="ag-bb-empty-box">
                    All {doneTasksCount} task{doneTasksCount === 1 ? '' : 's'} finished.
                  </div>
                )}
                {TASK_STATUS_GROUPS.filter((group) => {
                  if (taskFilter !== 'all') return group.key === taskFilter;
                  if (group.key === 'done' && !showCompletedTasks) return false;
                  return tasks.some((t) => t.status === group.key);
                }).map((group) => {
                  const groupTasks = tasks.filter((t) => t.status === group.key);
                  return (
                    <section key={group.key} className="ag-bb-task-group">
                      <div className="ag-bb-col-header">
                        <span
                          className="ag-bb-status-dot"
                          style={{ background: group.dotVar }}
                        />
                        <span className="ag-bb-col-header__label">{group.label}</span>
                        <span className="ag-bb-col-header__count">{groupTasks.length}</span>
                      </div>

                      {groupTasks.length === 0 ? (
                        <div className="ag-bb-empty-box">
                          No tasks in {group.label.toLowerCase()}.
                        </div>
                      ) : (
                        <div className="ag-bb-task-grid">
                          {groupTasks.map((task) => {
                            const pr = PRIORITY_STYLES[task.priority] || PRIORITY_STYLES.medium;
                            const stMeta =
                              TASK_STATUS_BY_KEY[task.status] || TASK_STATUS_BY_KEY.backlog;
                            const depNames = (task.dependencies || [])
                              .map((depId) => taskTitleById.get(depId) || depId.slice(0, 8))
                              .join(', ');
                            const isDescExpanded = Boolean(expandedTaskIds[task.id]);
                            const hasLongDesc =
                              typeof task.description === 'string' && task.description.length > 120;
                            const resolvedAssignee = resolveTaskAssignee(task, activeRoster);
                            const currentAssigneeValue = resolvedAssignee?.selectValue || '';
                            const timeLabel = formatRelativeTime(
                              task.updated_at || task.created_at
                            );

                            return (
                              <div
                                key={task.id}
                                className={`ag-bb-task-card ${
                                  task.status === 'blocked' ? 'ag-bb-task-card--blocked' : ''
                                }`}
                              >
                                {/* Row 1: Status Selector Pill + Priority Chip + Timestamp/Commit */}
                                <div className="ag-bb-task-card__top">
                                  <div className="ag-bb-task-card__top-left">
                                    <label
                                      className="ag-bb-status-pill"
                                      title="Change task status"
                                    >
                                      <span
                                        className="ag-bb-status-dot"
                                        style={{ background: stMeta.dotVar }}
                                      />
                                      <span>{stMeta.label}</span>
                                      <ChevronDownIcon size={10} />
                                      <select
                                        className="ag-bb-overlay-select"
                                        value={task.status}
                                        onChange={(e) =>
                                          handleUpdateTaskStatus(task.id, e.target.value)
                                        }
                                        aria-label={`Status for ${task.title}`}
                                      >
                                        <option value="backlog">Backlog</option>
                                        <option value="in_progress">In progress</option>
                                        <option value="review">In review</option>
                                        <option value="done">Done</option>
                                        <option value="blocked">Blocked</option>
                                      </select>
                                    </label>

                                    <span className={`ag-bb-chip ag-bb-chip--${pr.tone}`}>
                                      {pr.label}
                                    </span>
                                  </div>

                                  <div className="ag-bb-task-card__top-right">
                                    {timeLabel ? (
                                      <span className="ag-bb-task-card__time">{timeLabel}</span>
                                    ) : null}
                                  </div>
                                </div>

                                {/* Row 2: Full-Width Task Title */}
                                <h3 className="ag-bb-task-card__title">
                                  {cleanHumanText(task.title)}
                                </h3>

                                {/* Row 3: Clamped Description (click to expand) */}
                                {task.description && (
                                  <div className="ag-bb-task-card__desc-wrap">
                                    <p
                                      className={`ag-bb-task-card__desc ${
                                        !isDescExpanded ? 'ag-bb-task-card__desc--clamped' : ''
                                      }`}
                                    >
                                      {cleanHumanText(task.description)}
                                    </p>
                                    {hasLongDesc && (
                                      <button
                                        type="button"
                                        className="ag-bb-task-card__expand-btn"
                                        onClick={() =>
                                          setExpandedTaskIds((prev) => ({
                                            ...prev,
                                            [task.id]: !prev[task.id],
                                          }))
                                        }
                                      >
                                        {isDescExpanded ? 'Show less' : 'Show more'}
                                      </button>
                                    )}
                                  </div>
                                )}

                                {/* Row 4: Dependency Notice (when present) */}
                                {depNames && (
                                  <div className="ag-bb-task-card__deps">
                                    <span className="ag-bb-task-card__deps-text">
                                      Waiting on: <strong>{depNames}</strong>
                                    </span>
                                    {task.status === 'blocked' && (
                                      <button
                                        type="button"
                                        className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--xs"
                                        onClick={() =>
                                          handleUpdateTaskStatus(task.id, 'in_progress')
                                        }
                                      >
                                        Unblock
                                      </button>
                                    )}
                                  </div>
                                )}

                                {/* Row 5: Footer — Interactive Assignee Chip + Open in Chat CTA */}
                                <div className="ag-bb-task-card__footer">
                                  <label
                                    className="ag-bb-assignee-pill"
                                    title="Assign task to a specialist or engineering agent"
                                  >
                                    {resolvedAssignee && !resolvedAssignee.removed ? (
                                      <>
                                        <span
                                          className="ag-bb-agent-badge"
                                          style={{
                                            '--ag-agent-color':
                                              resolvedAssignee.color || '#3B82F6',
                                          }}
                                        >
                                          {resolvedAssignee.initials}
                                        </span>
                                        <span className="ag-bb-assignee-pill__name">
                                          {resolvedAssignee.name}
                                        </span>
                                      </>
                                    ) : resolvedAssignee?.removed ? (
                                      <span className="ag-bb-assignee-pill__unassigned">
                                        Removed agent · Reassign
                                      </span>
                                    ) : (
                                      <span className="ag-bb-assignee-pill__unassigned">
                                        Unassigned
                                      </span>
                                    )}
                                    <ChevronDownIcon size={10} />
                                    <select
                                      className="ag-bb-overlay-select"
                                      value={currentAssigneeValue}
                                      onChange={(e) =>
                                        handleUpdateTaskAssignee(task.id, e.target.value)
                                      }
                                      aria-label={`Assignee for ${task.title}`}
                                    >
                                      <option value="">Unassigned</option>
                                      {activeRoster.map((agent) => {
                                        const val = agent.workflowId || agent.id;
                                        return (
                                          <option key={val} value={val}>
                                            {agent.initials} · {agent.name}
                                            {agent.isCustom ? ' (Custom)' : ''}
                                          </option>
                                        );
                                      })}
                                    </select>
                                  </label>

                                  {(typeof onSendTaskToEngineering === 'function' ||
                                    typeof onOpenSpecialistChat === 'function') &&
                                    task.status !== 'done' && (
                                      <button
                                        type="button"
                                        className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--xs ag-bb-task-card__open-btn"
                                        onClick={() => handleOpenTaskInAgentChat(task)}
                                        title={
                                          resolvedAssignee?.initials &&
                                          !resolvedAssignee.isEngineering &&
                                          resolvedAssignee.id !== 'engineering'
                                            ? `Open in ${resolvedAssignee.name} chat`
                                            : 'Send task to 80degrees coding agent'
                                        }
                                      >
                                        <span>
                                          {resolvedAssignee?.initials
                                            ? `Open in ${resolvedAssignee.initials}`
                                            : 'Open in chat'}
                                        </span>
                                        <ArrowUpRightIcon size={11} />
                                      </button>
                                    )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  );
                })}
                {taskFilter === 'all' && doneTasksCount > 0 && (
                  <button
                    type="button"
                    className="ag-bb-btn ag-bb-btn--ghost ag-bb-btn--sm"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() => setShowCompletedTasks((v) => !v)}
                  >
                    {showCompletedTasks
                      ? `Hide ${doneTasksCount} completed`
                      : `Show ${doneTasksCount} completed task${doneTasksCount === 1 ? '' : 's'}`}
                  </button>
                )}
              </div>
            )}
          </>
        )}

        {/* TAB 2: FOUNDER APPROVALS */}
        {activeTab === 'approvals' && (
          <div className="ag-bb-stack">
            {lastContinuation && (() => {
              const rcpt = lastContinuation.receipt;
              const isLiveExec = rcpt?.status === 'executed_live';
              const isExportPack = rcpt?.status === 'approved_ready_to_export';
              const isFailed = rcpt?.status === 'execution_failed' || (!lastContinuation.dispatched && !isLiveExec && !isExportPack);
              const dotColor = isLiveExec
                ? 'var(--ag-run-status-success, #22c55e)'
                : isExportPack
                ? 'var(--ag-run-status-warning, #f59e0b)'
                : lastContinuation.dispatched
                ? 'var(--ag-run-status-processing)'
                : 'var(--ag-run-status-error)';
              const launchPackHref =
                rcpt?.launch_pack_path && projectName
                  ? `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/launch-pack?path=${encodeURIComponent(rcpt.launch_pack_path)}`
                  : null;

              return (
                <div className="ag-bb-card">
                  <div className="ag-bb-card__header">
                    <span className="ag-bb-card__title" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span className="ag-bb-status-dot" style={{ background: dotColor }} />
                      <span>
                        {isLiveExec
                          ? `Executed live${rcpt?.integration ? ` on ${rcpt.integration}` : ''}`
                          : isExportPack
                          ? `Approved & exported Launch Pack${rcpt?.integration ? ` (${rcpt.integration} not connected)` : ''}`
                          : lastContinuation.dispatched
                          ? `${
                              lastContinuation.agentInitials
                                ? `${lastContinuation.agentInitials} · ${lastContinuation.agentName || 'Agent'}`
                                : lastContinuation.agentName || 'Agent'
                            } is now executing your ${
                              lastContinuation.status === 'approved' ? 'approved' : 'rejected'
                            } decision`
                          : isFailed
                          ? `Execution failed${rcpt?.integration ? ` on ${rcpt.integration}` : ''}`
                          : 'Decision recorded'}
                      </span>
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      {rcpt?.external_url && (
                        <a
                          href={rcpt.external_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="ag-bb-btn ag-bb-btn--primary ag-bb-btn--xs"
                        >
                          <span>View live</span>
                          <ArrowUpRightIcon size={11} />
                        </a>
                      )}
                      {launchPackHref && (
                        <a
                          href={launchPackHref}
                          download
                          className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--xs"
                        >
                          <span>Download Launch Pack</span>
                        </a>
                      )}
                      {typeof onOpenSpecialistChat === 'function' && lastContinuation.workflowId && lastContinuation.dispatched && (
                        <button
                          type="button"
                          className="ag-bb-btn ag-bb-btn--primary ag-bb-btn--xs"
                          onClick={() =>
                            onOpenSpecialistChat({
                              id: lastContinuation.agentId,
                              name: lastContinuation.agentName,
                              initials: lastContinuation.agentInitials,
                              workflowId: lastContinuation.workflowId,
                              sessionId: lastContinuation.sessionId,
                            })
                          }
                        >
                          <span>Watch live session</span>
                          <ArrowUpRightIcon size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="ag-bb-card__desc">
                    {rcpt?.summary ? (
                      <>{rcpt.summary}</>
                    ) : lastContinuation.dispatched ? (
                      <>Your team is working on this now.</>
                    ) : (
                      <>{lastContinuation.error || 'Agent invocation did not start.'}</>
                    )}
                  </div>
                </div>
              );
            })()}

            {pendingApprovals.length === 0 ? (
              <div className="ag-bb-empty-box">
                No decisions waiting on your approval.
              </div>
            ) : (
              <div className="ag-bb-stack">
                {pendingApprovals.map((item) => {
                  const targetInt = resolveApprovalIntegrationTarget(item);
                  const connectedSet = new Set(
                    (readiness?.connectedIntegrations || []).map((k) => String(k).toLowerCase())
                  );
                  const isProviderConnected = targetInt ? connectedSet.has(targetInt.key) : true;
                  const payloadObj =
                    item.payload && typeof item.payload === 'object' ? item.payload : {};
                  const dailyBudget =
                    typeof payloadObj.daily_budget_usd === 'number'
                      ? payloadObj.daily_budget_usd
                      : null;
                  const killSwitch =
                    payloadObj.kill_switch && typeof payloadObj.kill_switch === 'object'
                      ? payloadObj.kill_switch
                      : null;
                  const summary = summarizeApprovalPayload(item);
                  const mediaPaths = extractMediaPathsFromRecord(item.payload);
                  const sourceDoc =
                    typeof payloadObj.source_doc === 'string'
                      ? payloadObj.source_doc.split('#')[0]
                      : typeof payloadObj.html_template === 'string'
                      ? payloadObj.html_template
                      : null;

                  return (
                    <div key={item.id} className="ag-bb-card ag-bb-decision-card">
                      <div className="ag-bb-card__header">
                        <div className="ag-bb-decision-card__heading">
                          <span className="ag-bb-card__title">{summary.title}</span>
                        </div>
                        <div className="ag-bb-card__badges">
                          <span className="ag-bb-chip ag-bb-chip--neutral">
                            {summary.actionLabel}
                          </span>
                          {dailyBudget !== null && (
                            <span className="ag-bb-chip ag-bb-chip--warning">
                              ${dailyBudget}/day cap
                            </span>
                          )}
                          {item.agent_initials && (
                            <span
                              className="ag-bb-agent-badge"
                              style={{
                                '--ag-agent-color': item.agent_color || '#3B82F6',
                              }}
                              title={item.agent_name || item.agent_role}
                            >
                              {item.agent_initials}
                            </span>
                          )}
                        </div>
                      </div>

                      {summary.snippet && (
                        <p className="ag-bb-card__desc">{summary.snippet}</p>
                      )}

                      {summary.details.length > 0 && (
                        <dl className="ag-bb-kv-grid">
                          {summary.details.map((row) => (
                            <div key={row.label} className="ag-bb-kv-row">
                              <dt>{row.label}</dt>
                              <dd>{row.value}</dd>
                            </div>
                          ))}
                          {killSwitch?.max_cpa_usd && (
                            <div className="ag-bb-kv-row">
                              <dt>Auto-pause</dt>
                              <dd>
                                CPA &gt; ${killSwitch.max_cpa_usd} or CTR &lt;{' '}
                                {killSwitch.min_ctr_pct_after_1000_impressions}%
                              </dd>
                            </div>
                          )}
                        </dl>
                      )}

                      {mediaPaths.length > 0 && (
                        <MediaArtifactPreview
                          projectName={projectName}
                          department="growth"
                          paths={mediaPaths}
                          title={summary.title}
                          compact={true}
                        />
                      )}

                      {sourceDoc && typeof onOpenDeliverable === 'function' && (
                        <div>
                          <button
                            type="button"
                            className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--xs"
                            onClick={() => onOpenDeliverable(sourceDoc, summary.title)}
                          >
                            Preview draft
                          </button>
                        </div>
                      )}

                      <div className="ag-bb-approval-bar">
                        <input
                          type="text"
                          className="ag-bb-input"
                          placeholder="Optional note for agent…"
                          value={approvalNotes[item.id] || ''}
                          onChange={(e) =>
                            setApprovalNotes((prev) => ({
                              ...prev,
                              [item.id]: e.target.value,
                            }))
                          }
                        />
                        <div className="ag-bb-approval-bar__btns">
                          <button
                            type="button"
                            className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--sm"
                            disabled={resolvingId === item.id}
                            onClick={() => handleResolveApproval(item.id, 'rejected')}
                          >
                            Reject
                          </button>
                          {targetInt && !isProviderConnected ? (
                            <>
                              <button
                                type="button"
                                className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--sm"
                                disabled={resolvingId === item.id}
                                onClick={() => handleResolveApproval(item.id, 'approved')}
                              >
                                Approve draft
                              </button>
                              <button
                                type="button"
                                className="ag-bb-btn ag-bb-btn--primary ag-bb-btn--sm"
                                disabled={resolvingId === item.id}
                                onClick={() =>
                                  setConnectApprovalCtx({
                                    approvalId: item.id,
                                    integrationKey: targetInt.key,
                                    verb: targetInt.verb,
                                  })
                                }
                              >
                                Connect &amp; {targetInt.verb}
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="ag-bb-btn ag-bb-btn--primary ag-bb-btn--sm"
                              disabled={resolvingId === item.id}
                              onClick={() => handleResolveApproval(item.id, 'approved')}
                            >
                              <CheckIcon size={13} />
                              <span>{targetInt ? `Approve & ${targetInt.verb}` : 'Approve'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {resolvedApprovals.length > 0 && (
              <div className="ag-bb-resolved-section">
                <button
                  type="button"
                  className="ag-bb-toggle-link"
                  onClick={() => setShowResolvedApprovals((v) => !v)}
                >
                  {showResolvedApprovals
                    ? `Hide ${resolvedApprovals.length} past decision${
                        resolvedApprovals.length > 1 ? 's' : ''
                      }`
                    : `Show ${resolvedApprovals.length} past decision${
                        resolvedApprovals.length > 1 ? 's' : ''
                      }`}
                </button>

                {showResolvedApprovals && (
                  <div className="ag-bb-stack" style={{ marginTop: 8 }}>
                    {resolvedApprovals.map((item) => {
                      const summary = summarizeApprovalPayload(item);
                      const cont = continuationByApprovalId[item.id] || item.continuation;
                      const rcpt = item.execution_receipt || null;
                      const sessId = cont?.sessionId || item.payload?.session_id;
                      const wfId = cont?.workflowId || item.agent_workflow_id;
                      const launchPackHref =
                        rcpt?.launch_pack_path && projectName
                          ? `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/launch-pack?path=${encodeURIComponent(rcpt.launch_pack_path)}`
                          : null;
                      const badgeClass =
                        item.status !== 'approved' || rcpt?.status === 'execution_failed'
                          ? 'ag-bb-chip--error'
                          : rcpt?.status === 'approved_ready_to_export'
                          ? 'ag-bb-chip--warning'
                          : 'ag-bb-chip--success';
                      const badgeLabel =
                        item.status !== 'approved'
                          ? 'Rejected'
                          : rcpt?.status === 'executed_live'
                          ? 'Published Live'
                          : rcpt?.status === 'approved_ready_to_export'
                          ? 'Export Ready'
                          : rcpt?.status === 'execution_failed'
                          ? 'Delivery Failed'
                          : 'Approved';
                      return (
                        <div key={item.id} className="ag-bb-card">
                          <div className="ag-bb-card__header">
                            <span className="ag-bb-card__title">{summary.title}</span>
                            <div className="ag-bb-card__badges">
                              {item.agent_initials && (
                                <span
                                  className="ag-bb-agent-badge"
                                  style={{
                                    '--ag-agent-color': item.agent_color || '#3B82F6',
                                  }}
                                  title={item.agent_name || item.agent_role}
                                >
                                  {item.agent_initials}
                                </span>
                              )}
                              <span className={`ag-bb-chip ${badgeClass}`}>{badgeLabel}</span>
                            </div>
                          </div>
                          {(rcpt?.summary || item.founder_notes) && (
                            <div className="ag-bb-card__desc">
                              {rcpt?.summary || item.founder_notes}
                            </div>
                          )}
                          <div className="ag-bb-card__meta">
                            <span className="ag-bb-card__meta-text">
                              {item.agent_name || summary.actionLabel}
                            </span>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              {rcpt?.external_url && (
                                <a
                                  href={rcpt.external_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--xs"
                                >
                                  <span>View live</span>
                                  <ArrowUpRightIcon size={11} />
                                </a>
                              )}
                              {launchPackHref && (
                                <a
                                  href={launchPackHref}
                                  download
                                  className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--xs"
                                >
                                  <span>Download Pack</span>
                                </a>
                              )}
                              {typeof onOpenSpecialistChat === 'function' && wfId && (
                                <button
                                  type="button"
                                  className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--xs"
                                  onClick={() =>
                                    onOpenSpecialistChat({
                                      id: item.agent_role,
                                      name: item.agent_name,
                                      initials: item.agent_initials,
                                      workflowId: wfId,
                                      sessionId: sessId,
                                    })
                                  }
                                >
                                  <span>
                                    {item.agent_initials
                                      ? `Open in ${item.agent_initials}`
                                      : 'View session'}
                                  </span>
                                  <ArrowUpRightIcon size={11} />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: DELIVERABLES */}
        {activeTab === 'artifacts' && (
          <div className="ag-bb-stack">
            {artifacts.length > 2 && (
              <div className="ag-bb-filter-bar">
                {[
                  { id: 'all', label: 'All' },
                  { id: 'release_notes', label: 'Release notes' },
                  { id: 'launch_kit', label: 'Launch kits' },
                  { id: 'bug_reproduction', label: 'Bug reports' },
                  { id: 'research', label: 'Research' },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`ag-bb-filter-btn ${
                      artifactFilter === f.id ? 'ag-bb-filter-btn--active' : ''
                    }`}
                    onClick={() => setArtifactFilter(f.id)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            )}

            {filteredArtifacts.length === 0 ? (
              <div className="ag-bb-empty-box">No finished documents or media yet.</div>
            ) : (
              <div className="ag-bb-stack">
                {filteredArtifacts.map((art) => {
                  const artifactKind =
                    art.data && typeof art.data.artifact_kind === 'string'
                      ? art.data.artifact_kind
                      : art.type;
                  const meta =
                    ARTIFACT_TYPE_LABELS[artifactKind] ||
                    ARTIFACT_TYPE_LABELS[art.type] ||
                    ARTIFACT_TYPE_LABELS.generic;
                  const titleInfo = distillArtifactTitle(art.title);
                  const mediaPaths = extractMediaPathsFromRecord(art.data);
                  const docPath =
                    art.data?.path ||
                    art.data?.markdown_path ||
                    art.data?.artifact_path ||
                    null;
                  const summaryText = cleanHumanText(
                    art.data?.summary || titleInfo.subtitle || ''
                  );

                  return (
                    <div key={art.id} className="ag-bb-card">
                      <div className="ag-bb-card__header">
                        <span className="ag-bb-card__title">{titleInfo.title}</span>
                        <div className="ag-bb-card__badges">
                          {art.agent_initials && (
                            <span
                              className="ag-bb-agent-badge"
                              style={{
                                '--ag-agent-color': art.agent_color || '#3B82F6',
                              }}
                              title={art.agent_name || art.agent_role}
                            >
                              {art.agent_initials}
                            </span>
                          )}
                          <span className={`ag-bb-chip ag-bb-chip--${meta.tone}`}>
                            {meta.label}
                          </span>
                        </div>
                      </div>

                      {mediaPaths.length > 0 && (
                        <MediaArtifactPreview
                          projectName={projectName}
                          department="growth"
                          paths={mediaPaths}
                          title={titleInfo.title}
                          compact={true}
                        />
                      )}

                      {summaryText && (
                        <p className="ag-bb-card__desc ag-bb-task-card__desc--clamped">
                          {summaryText}
                        </p>
                      )}

                      {artifactKind === 'release_notes' &&
                        expandedChangelogById[art.id]?.open && (
                          <pre
                            className="ag-bb-code-block"
                            style={{ maxHeight: 220, overflow: 'auto' }}
                          >
                            {expandedChangelogById[art.id].loading
                              ? 'Loading CHANGELOG.md…'
                              : expandedChangelogById[art.id].content}
                          </pre>
                        )}

                      <div className="ag-bb-card__meta">
                        <span className="ag-bb-card__meta-text">
                          {formatRelativeTime(art.created_at)}
                        </span>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {docPath &&
                            mediaPaths.length === 0 &&
                            typeof onOpenDeliverable === 'function' && (
                              <button
                                type="button"
                                className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--xs"
                                onClick={() => onOpenDeliverable(docPath, titleInfo.title)}
                              >
                                Read document
                              </button>
                            )}
                          {artifactKind === 'release_notes' && !onOpenDeliverable && (
                            <button
                              type="button"
                              className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--xs"
                              onClick={() =>
                                handleToggleChangelogPreview(
                                  art.id,
                                  art.data?.markdown_path || 'company/CHANGELOG.md'
                                )
                              }
                            >
                              <span>
                                {expandedChangelogById[art.id]?.open
                                  ? 'Hide changelog'
                                  : 'Open changelog'}
                              </span>
                            </button>
                          )}
                          {art.type === 'bug_reproduction' &&
                            typeof onSendTaskToEngineering === 'function' && (
                              <button
                                type="button"
                                className="ag-bb-btn ag-bb-btn--outline ag-bb-btn--xs"
                                onClick={() =>
                                  onSendTaskToEngineering({
                                    id: art.task_id || undefined,
                                    title: `Fix: ${titleInfo.title}`,
                                    description:
                                      summaryText || JSON.stringify(art.data || {}, null, 2),
                                  })
                                }
                              >
                                <span>Send to Engineering</span>
                                <ArrowUpRightIcon size={11} />
                              </button>
                            )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

      </div>
      <ConnectIntegrationModal
        open={Boolean(connectApprovalCtx)}
        projectName={projectName}
        integration={
          connectApprovalCtx
            ? {
                key: connectApprovalCtx.integrationKey,
                name: connectApprovalCtx.integrationKey.replace(/_/g, ' '),
              }
            : null
        }
        onClose={() => setConnectApprovalCtx(null)}
        onConnected={async () => {
          const pending = connectApprovalCtx;
          setConnectApprovalCtx(null);
          if (pending?.approvalId) {
            await handleResolveApproval(pending.approvalId, 'approved');
          } else {
            await fetchBlackboardData(true);
          }
        }}
      />
    </aside>
  );
}
