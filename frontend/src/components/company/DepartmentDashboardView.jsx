import { useState, useEffect, useCallback, useMemo } from 'react';
import { API_BASE_URL } from '../../config';
import { getAgentaSessionHeaders } from '../../lib/agenta-session';
import {
  DepartmentSquircleIcon,
  getDepartmentMeta,
} from './DepartmentDock';
import AgentSpecPanel from './AgentSpecPanel';
import BlackboardPanel from '../BlackboardPanel';
import '../AgentaEmbeddedView.css';
import './DepartmentDashboardView.css';

function formatRelativeTime(iso) {
  if (!iso) return '';
  try {
    const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (sec < 45) return 'Updated just now';
    if (sec < 3600) return `Updated ${Math.floor(sec / 60)}m ago`;
    if (sec < 86400) return `Updated ${Math.floor(sec / 3600)}h ago`;
    return `Updated ${Math.floor(sec / 86400)}d ago`;
  } catch {
    return '';
  }
}

function renderFormattedInline(text) {
  if (!text) return null;
  const tokens = String(text).split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={idx}>{part.slice(1, -1)}</code>;
    }
    return <span key={idx}>{part}</span>;
  });
}

function SimpleMarkdownBlock({ content }) {
  if (!content) return null;
  const paragraphs = String(content)
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  return (
    <div className="dept-markdown">
      {paragraphs.map((para, idx) => (
        <p key={idx}>{renderFormattedInline(para)}</p>
      ))}
    </div>
  );
}

export default function DepartmentDashboardView({
  projectName,
  department,
  companyData,
  dashboardUpdateSignal,
  selectedModel,
  reasoningEffort,
  onSelectReasoningEffort,
  models = [],
  onOpenModelSelector,
  onSelectDepartment,
  onBlackboardMetricsUpdate,
  onSendTaskToEngineering,
}) {
  const deptMeta = useMemo(() => getDepartmentMeta(department), [department]);
  const [dashboard, setDashboard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Slide-over Agent Configuration Drawer state
  const [inspectorAgentId, setInspectorAgentId] = useState(null);

  // Slide-over Deliverable Reader state
  const [readerState, setReaderState] = useState(null); // { path, title, content, loading, error }

  const companyRoster = useMemo(() => {
    const live = Array.isArray(companyData?.agents) ? companyData.agents : [];
    if (live.length > 0) return live;
    return [deptMeta.defaultAgent, ...(deptMeta.specialists || [])];
  }, [companyData?.agents, deptMeta]);

  const resolvedLeadAgent = useMemo(() => {
    for (const cand of deptMeta.candidateAgentIds || []) {
      const found = companyRoster.find(
        (a) => a.id?.toLowerCase() === cand.toLowerCase()
      );
      if (found) return found;
    }
    return deptMeta.defaultAgent;
  }, [companyRoster, deptMeta]);

  const activeInspectorAgent = useMemo(() => {
    if (!inspectorAgentId) return null;
    return (
      companyRoster.find(
        (a) => a.id?.toLowerCase() === inspectorAgentId.toLowerCase()
      ) ||
      deptMeta.specialists?.find(
        (s) => s.id?.toLowerCase() === inspectorAgentId.toLowerCase()
      ) ||
      resolvedLeadAgent
    );
  }, [inspectorAgentId, companyRoster, deptMeta, resolvedLeadAgent]);

  const fetchDashboard = useCallback(
    async (isManual = false) => {
      if (!projectName || !department || department === 'engineering') return;
      if (isManual) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const headers = await getAgentaSessionHeaders();
        const res = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(
            projectName
          )}/company/dashboards/${encodeURIComponent(department)}`,
          { headers }
        );
        if (res.ok) {
          const data = await res.json();
          if (data?.dashboard) {
            setDashboard(data.dashboard);
          }
        }
      } catch {
        // Keep last valid state on transient error
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [projectName, department]
  );

  useEffect(() => {
    setInspectorAgentId(null);
    setReaderState(null);
    fetchDashboard(false);
  }, [fetchDashboard]);

  // Apply instant WebSocket live push when an agent updates its dashboard
  useEffect(() => {
    if (
      dashboardUpdateSignal &&
      dashboardUpdateSignal.department === department &&
      dashboardUpdateSignal.dashboard
    ) {
      setDashboard(dashboardUpdateSignal.dashboard);
      setLoading(false);
    }
  }, [dashboardUpdateSignal, department]);

  const handleToggleChecklistItem = useCallback(
    async (sectionId, itemId) => {
      if (!dashboard || !projectName) return;
      const nextSections = dashboard.sections.map((sec) => {
        if (sec.id !== sectionId || sec.type !== 'checklist') return sec;
        return {
          ...sec,
          items: sec.items.map((it) =>
            it.id === itemId
              ? { ...it, status: it.status === 'done' ? 'pending' : 'done' }
              : it
          ),
        };
      });
      const optimistic = {
        ...dashboard,
        updatedAt: new Date().toISOString(),
        sections: nextSections,
      };
      setDashboard(optimistic);
      try {
        const headers = await getAgentaSessionHeaders();
        await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(
            projectName
          )}/company/dashboards/${encodeURIComponent(department)}`,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              ...headers,
            },
            body: JSON.stringify(optimistic),
          }
        );
      } catch {}
    },
    [dashboard, projectName, department]
  );

  const handleOpenDeliverable = useCallback(
    async (artifactPath, title) => {
      if (!artifactPath || !projectName) return;
      setReaderState({
        path: artifactPath,
        title: title || artifactPath.split('/').pop(),
        content: '',
        loading: true,
        error: null,
      });
      try {
        const headers = await getAgentaSessionHeaders();
        const res = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(
            projectName
          )}/company/dashboard-artifact?dept=${encodeURIComponent(
            department
          )}&path=${encodeURIComponent(artifactPath)}`,
          { headers }
        );
        if (!res.ok) {
          setReaderState((prev) =>
            prev
              ? {
                  ...prev,
                  loading: false,
                  error: `Deliverable not created yet (${artifactPath}). Ask ${deptMeta.mentionHandle} in chat to generate it.`,
                }
              : null
          );
          return;
        }
        const data = await res.json();
        setReaderState((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                content: data.content || '',
              }
            : null
        );
      } catch {
        setReaderState((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                error: 'Could not load deliverable from agent files.',
              }
            : null
        );
      }
    },
    [projectName, department, deptMeta.mentionHandle]
  );

  const companyDisplayName =
    companyData?.name ||
    (projectName
      ? projectName
          .split(/[-_]+/)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ')
      : 'Workspace');

  return (
    <div className="dept-stage ag-bb-theme-dark">
      {/* Top Chip Bar in the outer gap above the curved window */}
      <div className="dept-stage__top-bar">
        <div className="dept-stage__top-bar-left">
          <span className="dept-stage__status-pill">
            <span className="dept-stage__status-dot" />
            <span>{deptMeta.label}</span>
          </span>
          <span className="dept-stage__mount-pill">
            agent-files/{dashboard?.mountFilePath || `dashboards/${department}.json`}
          </span>
        </div>

        <div className="dept-stage__toolbar">
          <button
            type="button"
            className="dept-stage__btn dept-stage__btn--icon"
            onClick={() => fetchDashboard(true)}
            title="Refresh dashboard from agent files"
            aria-label="Refresh dashboard"
          >
            <svg
              className={refreshing ? 'dept-stage__spin' : ''}
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
            </svg>
          </button>

          <button
            type="button"
            className={`dept-stage__btn ${
              inspectorAgentId === resolvedLeadAgent.id ? 'dept-stage__btn--active' : ''
            }`}
            onClick={() =>
              setInspectorAgentId((prev) =>
                prev === resolvedLeadAgent.id ? null : resolvedLeadAgent.id
              )
            }
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>Agent settings</span>
          </button>
        </div>
      </div>

      {/* Curved Window Container */}
      <div className="dept-stage__window">
      <header className="dept-stage__header">
        <div className="dept-stage__identity">
          <DepartmentSquircleIcon id={department} size={34} />
          <div className="dept-stage__titles">
            <div className="dept-stage__title-row">
              <h2 className="dept-stage__title">
                {dashboard?.title || deptMeta.label}
              </h2>
            </div>
            <p className="dept-stage__subtitle">
              {dashboard?.subtitle || deptMeta.leadRole}
            </p>
          </div>
        </div>
          <div className="dept-stage__specialists">
            {(deptMeta.specialists || []).map((spec) => {
              const isHqDeptShortcut = department === 'hq';
              const targetDeptFromHq =
                spec.id === 'engineering'
                  ? 'engineering'
                  : spec.id.replace(/^lead-/, '').replace(/-ops$/, '').replace('customer', 'support');

              return (
                <button
                  key={spec.id}
                  type="button"
                  className={`dept-specialist-pill ${
                    inspectorAgentId === spec.id ? 'dept-specialist-pill--active' : ''
                  }`}
                  onClick={() => {
                    if (isHqDeptShortcut && onSelectDepartment) {
                      onSelectDepartment(targetDeptFromHq);
                      return;
                    }
                    setInspectorAgentId((prev) =>
                      prev === spec.id ? null : spec.id
                    );
                  }}
                  title={
                    isHqDeptShortcut
                      ? `Open ${spec.name} stage`
                      : `Configure ${spec.name} (${spec.role})`
                  }
                >
                  <span className="dept-specialist-pill__initials">{spec.initials}</span>
                  <span>{spec.name}</span>
                </button>
              );
            })}
          </div>

      </header>
      {/* Main Scrollable Bento Body */}
      <div className="dept-stage__scroll">
        {dashboard?.summary && (
          <div className="dept-stage__summary-bar">
            <p className="dept-stage__summary-text">{dashboard.summary}</p>
            {dashboard.updatedAt && (
              <span className="dept-stage__updated">
                {formatRelativeTime(dashboard.updatedAt)}
              </span>
            )}
          </div>
        )}

        {/* KPI Metric Strip */}
        {Array.isArray(dashboard?.kpis) && dashboard.kpis.length > 0 && (
          <div className="dept-kpi-grid">
            {dashboard.kpis.map((kpi) => (
              <div key={kpi.id} className="dept-kpi-card">
                <div className="dept-kpi-card__top">
                  <span className="dept-kpi-card__label">{kpi.label}</span>
                  <span
                    className={`dept-kpi-card__dot dept-kpi-card__dot--${
                      kpi.status || 'neutral'
                    }`}
                  />
                </div>
                <div className="dept-kpi-card__bottom">
                  <span className="dept-kpi-card__value">{kpi.value}</span>
                  {(kpi.trend || kpi.target) && (
                    <span className="dept-kpi-card__meta">
                      {kpi.trend ? (
                        <span className="dept-kpi-card__trend">{kpi.trend}</span>
                      ) : (
                        `Target ${kpi.target}`
                      )}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Structured Sections from dashboard.json */}
        {!loading && Array.isArray(dashboard?.sections) && dashboard.sections.length > 0 && (
          <div className="dept-sections-grid">
            {dashboard.sections.map((section) => {
              const isSingleSection = dashboard.sections.length === 1;
              return (
                <section
                  key={section.id}
                  className={`dept-card ${isSingleSection ? 'dept-card--full' : ''}`}
                >
                  <div className="dept-card__header">
                    <h3 className="dept-card__title">{section.title}</h3>
                    {section.type === 'checklist' && (
                      <span className="dept-card__count">
                        {section.items.filter((i) => i.status === 'done').length} /{' '}
                        {section.items.length} done
                      </span>
                    )}
                  </div>

                  {section.type === 'checklist' && (
                    <div className="dept-checklist">
                      {section.items.map((item) => (
                        <div key={item.id} className="dept-checklist__row">
                          <div className="dept-checklist__left">
                            <button
                              type="button"
                              className={`dept-checklist__check dept-checklist__check--${item.status}`}
                              onClick={() =>
                                handleToggleChecklistItem(section.id, item.id)
                              }
                              aria-label={`Toggle ${item.title}`}
                            >
                              {item.status === 'done' && (
                                <svg
                                  width="11"
                                  height="11"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="3"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                >
                                  <polyline points="20 6 9 17 4 12" />
                                </svg>
                              )}
                            </button>
                            <div className="dept-checklist__text-group">
                              <span
                                className={`dept-checklist__title ${
                                  item.status === 'done'
                                    ? 'dept-checklist__title--done'
                                    : ''
                                }`}
                              >
                                {item.title}
                              </span>
                              {item.note && (
                                <span className="dept-checklist__sub">{item.note}</span>
                              )}
                            </div>
                          </div>

                          <div className="dept-checklist__actions">
                            {item.owner && (
                              <span className="dept-checklist__owner">{item.owner}</span>
                            )}
                            {item.artifactPath && (
                              <button
                                type="button"
                                className="dept-artifact-link"
                                onClick={() =>
                                  handleOpenDeliverable(item.artifactPath, item.title)
                                }
                              >
                                Read deliverable
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {section.type === 'table' && (
                    <div className="dept-table-wrap">
                      <table className="dept-table">
                        <thead>
                          <tr>
                            {section.columns.map((col, idx) => (
                              <th key={idx}>{col}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {section.rows.map((row, rIdx) => (
                            <tr key={rIdx}>
                              {row.map((cell, cIdx) => (
                                <td key={cIdx}>{cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {section.type === 'markdown' && (
                    <>
                      <SimpleMarkdownBlock content={section.content} />
                      {section.artifactPath && (
                        <div>
                          <button
                            type="button"
                            className="dept-artifact-link"
                            onClick={() =>
                              handleOpenDeliverable(section.artifactPath, section.title)
                            }
                          >
                            Read deliverable
                          </button>
                        </div>
                      )}
                    </>
                  )}

                  {section.type === 'artifact_list' && (
                    <div className="dept-checklist">
                      {section.items.map((art) => (
                        <div key={art.id} className="dept-checklist__row">
                          <div className="dept-checklist__text-group">
                            <span className="dept-checklist__title">{art.title}</span>
                            <span className="dept-checklist__sub">{art.path}</span>
                          </div>
                          <div className="dept-checklist__actions">
                            {art.owner && (
                              <span className="dept-checklist__owner">{art.owner}</span>
                            )}
                            <button
                              type="button"
                              className="dept-artifact-link"
                              onClick={() => handleOpenDeliverable(art.path, art.title)}
                            >
                              Read deliverable
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}

        {/* Executive HQ Embeds Full Cross-Department Blackboard Below Summary Cards */}
        {department === 'hq' && (
          <div className="dept-hq-blackboard">
            <BlackboardPanel
              projectName={projectName}
              companyAgents={companyRoster}
              isReady={true}
              theme="dark"
              isOpen={true}
              onMetricsUpdate={onBlackboardMetricsUpdate}
              onSendTaskToEngineering={(task) =>
                onSendTaskToEngineering?.(projectName, task)
              }
            />
          </div>
        )}
      </div>

      {/* Slide-Over Agent Spec Inspector Drawer */}
      {activeInspectorAgent && (
        <div
          className="dept-drawer-backdrop"
          onClick={() => setInspectorAgentId(null)}
        >
          <div
            className="dept-drawer-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <AgentSpecPanel
              agent={activeInspectorAgent}
              companyName={companyDisplayName}
              projectName={projectName}
              allAgents={companyRoster}
              inheritedModelId={selectedModel}
              reasoningEffort={reasoningEffort}
              onSelectReasoningEffort={onSelectReasoningEffort}
              models={models}
              onOpenModelSelector={onOpenModelSelector}
              isDrawer={true}
              onCloseDrawer={() => setInspectorAgentId(null)}
              onSelectAgent={(id) => setInspectorAgentId(id)}
            />
          </div>
        </div>
      )}

      {/* Slide-Over Deliverable Reader Drawer */}
      {readerState && (
        <div
          className="dept-drawer-backdrop"
          onClick={() => setReaderState(null)}
        >
          <div
            className="dept-drawer-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dept-reader-header">
              <span className="dept-reader-title">{readerState.title}</span>
              <button
                type="button"
                className="dept-stage__btn"
                onClick={() => setReaderState(null)}
              >
                Close
              </button>
            </div>
            <div className="dept-reader-body">
              {readerState.loading
                ? 'Loading deliverable from agent files…'
                : readerState.error
                ? readerState.error
                : readerState.content}
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
