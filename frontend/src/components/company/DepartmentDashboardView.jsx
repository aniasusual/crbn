import { useState, useEffect, useCallback, useMemo, lazy, Suspense } from 'react';
import { API_BASE_URL } from '../../config';
import { getAgentaSessionHeaders } from '../../lib/agenta-session';
import {
  DEPARTMENT_DOCK_ITEMS,
  DepartmentSquircleIcon,
  getDepartmentMeta,
} from './DepartmentDock';
const AgentSpecPanel = lazy(() => import('./AgentSpecPanel'));
import BlackboardPanel from '../BlackboardPanel';
import MediaArtifactPreview, {
  getMediaBadgeLabel,
  getMediaKind,
  isBinaryMediaPath,
} from './MediaArtifactPreview';
import DepartmentOpsPanels from './DepartmentOpsPanels';
import MarkdownRenderer from '../MarkdownRenderer';
import { normalizeChatFilePath } from '../../lib/agenta-chat-links';
import {
  canOpenChecklistArtifact,
  cleanHumanText,
  cleanSectionTitle,
  distillArtifactTitle,
  distillKpiValue,
  distillOwnerLabel,
  distillSummary,
  isMachineSidecarArtifact,
  isNoiseDashboardKpi,
  parseStatusCell,
} from '../../lib/dashboard-distiller';
import '../BlackboardPanel.css';
import './DepartmentDashboardView.css';

// Compact top-bar icons (rendered at 13px, matching PreviewPanel)
const DeptIconSettings = () => (
  <svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const DeptIconReload = ({ spinning = false }) => (
  <svg
    viewBox="0 0 16 16"
    width="13"
    height="13"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.55"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={spinning ? 'dept-stage__spin' : undefined}
    aria-hidden="true"
  >
    <path d="M13.5 8a5.5 5.5 0 1 1-1.45-3.72" />
    <path d="M13.5 2.5v2.75h-2.75" />
  </svg>
);

const DeptIconCopy = ({ copied = false }) =>
  copied ? (
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="3 8.5 6.5 12 13 4.5" />
    </svg>
  ) : (
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
    </svg>
  );

const DeptIconClose = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="4" y1="4" x2="12" y2="12" />
    <line x1="12" y1="4" x2="4" y2="12" />
  </svg>
);

function extractInlineArtifactPath(markdownText) {
  if (!markdownText || typeof markdownText !== 'string') return null;
  const match = markdownText.match(
    /(?:company\/artifacts\/|artifacts\/)[a-z0-9_./-]+\.(?:md|mdx|html|pdf)/i
  );
  return match ? match[0] : null;
}

function splitAccountDomain(rawCell) {
  const cleaned = cleanHumanText(rawCell);
  const m = cleaned.match(/^(.+?)\s*\(([a-z0-9.-]+\.[a-z]{2,})\)$/i);
  if (m) {
    return { primary: m[1].trim(), secondary: m[2].trim() };
  }
  if (cleaned.includes(' • ')) {
    const [first, ...rest] = cleaned.split(' • ');
    return { primary: first.trim(), secondary: rest.join(' · ').trim() };
  }
  return { primary: cleaned, secondary: '' };
}

/* ==========================================================================
   KPI Strip — Balanced Single-Row Grid (or Calm Inline Strip when all-zero)
   ========================================================================== */
function DepartmentKpiStrip({ kpis, department }) {
  const filtered = useMemo(() => {
    if (!Array.isArray(kpis) || kpis.length === 0) return [];
    return kpis.filter((k) => !isNoiseDashboardKpi(k, department));
  }, [kpis, department]);

  if (filtered.length === 0) return null;

  const allZeroSupport =
    department === 'support' &&
    filtered.every((k) => String(k.value || '').trim() === '0');

  if (allZeroSupport) {
    return (
      <div className="dept-calm-strip">
        <span className="dept-calm-strip__status">
          <span className="dept-status-dot dept-status-dot--on_track" />
          <span>All clear — no open escalations</span>
        </span>
        <div className="dept-calm-strip__metrics">
          {filtered.map((k) => (
            <span key={k.id} className="dept-calm-strip__item">
              <strong>{k.value}</strong> {cleanHumanText(k.label).toLowerCase()}
            </span>
          ))}
        </div>
      </div>
    );
  }

  const count = Math.min(3, filtered.length);

  return (
    <div className={`dept-kpi-grid dept-kpi-grid--cols-${count}`}>
      {filtered.slice(0, 3).map((kpi) => {
        const metaRaw = kpi.trend || (kpi.target ? `Target ${kpi.target}` : '');
        const { value, subNote } = distillKpiValue(kpi.value, metaRaw);
        const isLongValue = value.length > 13;

        return (
          <div key={kpi.id} className="dept-kpi-card">
            <div className="dept-kpi-card__top">
              <span className="dept-kpi-card__label">{cleanHumanText(kpi.label)}</span>
              <span
                className={`dept-status-dot dept-status-dot--${kpi.status || 'neutral'}`}
              />
            </div>
            <div className="dept-kpi-card__bottom">
              <span
                className={`dept-kpi-card__value ${
                  isLongValue ? 'dept-kpi-card__value--compact' : ''
                }`}
              >
                {value}
              </span>
              {subNote && (
                <span
                  className={`dept-kpi-card__meta ${
                    kpi.trend ? 'dept-kpi-card__trend' : ''
                  }`}
                >
                  {subNote}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ==========================================================================
   Checklist Section — Active Items First, Completed Items Tucked Cleanly
   ========================================================================== */
function ChecklistSectionCard({
  section,
  onToggleItem,
  onOpenDeliverable,
}) {
  const [showCompleted, setShowCompleted] = useState(false);

  const items = Array.isArray(section.items) ? section.items : [];
  const activeItems = items.filter((it) => it.status !== 'done');
  const doneItems = items.filter((it) => it.status === 'done');

  useEffect(() => {
    setShowCompleted(false);
  }, [section.id]);

  const renderRow = (item) => {
    const isDone = item.status === 'done';
    const ownerTag = distillOwnerLabel(item.owner);
    const canOpen = canOpenChecklistArtifact(item);
    const statusBadge =
      item.status === 'in_progress'
        ? { label: 'In progress', tone: 'info' }
        : item.status === 'review'
        ? { label: 'In review', tone: 'warning' }
        : item.status === 'blocked'
        ? { label: 'Blocked', tone: 'error' }
        : null;

    return (
      <div
        key={item.id}
        className={`dept-checklist__row ${isDone ? 'dept-checklist__row--done' : ''}`}
      >
        <div className="dept-checklist__left">
          <button
            type="button"
            className={`dept-checklist__check dept-checklist__check--${item.status}`}
            onClick={() => onToggleItem(section.id, item.id)}
            aria-label={`Toggle ${cleanHumanText(item.title)}`}
          >
            {isDone && (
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
                isDone ? 'dept-checklist__title--done' : ''
              }`}
            >
              {cleanHumanText(item.title)}
            </span>
            {item.note && !isDone && (
              <span className="dept-checklist__sub">{cleanHumanText(item.note)}</span>
            )}
          </div>
        </div>

        <div className="dept-checklist__actions">
          {statusBadge && (
            <span className={`dept-badge dept-badge--${statusBadge.tone}`}>
              {statusBadge.label}
            </span>
          )}
          {ownerTag && <span className="dept-checklist__owner">{ownerTag}</span>}
          {canOpen && (
            <button
              type="button"
              className="dept-artifact-link"
              onClick={() =>
                onOpenDeliverable(item.artifactPath, cleanHumanText(item.title))
              }
            >
              Open
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className="dept-card">
      <div className="dept-card__header">
        <h3 className="dept-card__title">{cleanSectionTitle(section.title)}</h3>
        <span className="dept-card__count">
          {activeItems.length > 0
            ? `${activeItems.length} open${
                doneItems.length > 0 ? ` · ${doneItems.length} done` : ''
              }`
            : `${doneItems.length} completed`}
        </span>
      </div>

      {activeItems.length > 0 && (
        <div className="dept-checklist">{activeItems.map(renderRow)}</div>
      )}

      {doneItems.length > 0 && (
        <div className="dept-completed-group">
          <button
            type="button"
            className="dept-completed-toggle"
            onClick={() => setShowCompleted((v) => !v)}
          >
            <span className="dept-completed-toggle__icon" aria-hidden="true">
              ✓
            </span>
            <span>
              {activeItems.length === 0
                ? `All ${doneItems.length} tasks completed`
                : `${doneItems.length} completed task${doneItems.length > 1 ? 's' : ''}`}
            </span>
            <span className="dept-completed-toggle__action">
              {showCompleted ? 'Hide' : 'Show'}
            </span>
          </button>

          {showCompleted && (
            <div className="dept-checklist dept-checklist--completed">
              {doneItems.map(renderRow)}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/* ==========================================================================
   Table Section — Full-Width, Searchable, Paginated, Semantic Status Badges
   ========================================================================== */
function TableSectionCard({ section }) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');

  const columns = useMemo(
    () => (Array.isArray(section.columns) ? section.columns : []),
    [section.columns]
  );
  const rows = useMemo(
    () => (Array.isArray(section.rows) ? section.rows : []),
    [section.rows]
  );

  useEffect(() => {
    setExpanded(false);
    setQuery('');
  }, [section.id]);

  const statusColIdx = useMemo(() => {
    return columns.findIndex((c) => /status|stage|state|readiness/i.test(String(c)));
  }, [columns]);

  const scoreColIdx = useMemo(() => {
    return columns.findIndex((c) => /^icp(?:\s+score)?$|^score$/i.test(String(c).trim()));
  }, [columns]);

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      r.some((cell) => String(cell || '').toLowerCase().includes(q))
    );
  }, [rows, query]);

  const PAGE_LIMIT = 5;
  const visibleRows = expanded ? filteredRows : filteredRows.slice(0, PAGE_LIMIT);

  return (
    <section className="dept-card">
      <div className="dept-card__header">
        <div className="dept-card__title-group">
          <h3 className="dept-card__title">{cleanSectionTitle(section.title)}</h3>
          {rows.length > 1 && (
            <span className="dept-card__count">{filteredRows.length}</span>
          )}
        </div>

        {rows.length > 6 && (
          <input
            type="search"
            className="dept-search-input"
            placeholder="Filter…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
      </div>

      <div className="dept-table-wrap">
        <table className="dept-table">
          <thead>
            <tr>
              {columns.map((col, idx) => (
                <th key={idx}>{cleanSectionTitle(col)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row, rIdx) => (
              <tr key={rIdx}>
                {row.map((cell, cIdx) => {
                  if (cIdx === 0) {
                    const { primary, secondary } = splitAccountDomain(cell);
                    return (
                      <td key={cIdx}>
                        <div className="dept-cell-primary">{primary}</div>
                        {secondary && <div className="dept-cell-sub">{secondary}</div>}
                      </td>
                    );
                  }

                  if (cIdx === scoreColIdx) {
                    return (
                      <td key={cIdx}>
                        <span className="dept-score-pill">{cleanHumanText(cell)}</span>
                      </td>
                    );
                  }

                  if (cIdx === statusColIdx) {
                    const parsed = parseStatusCell(cell);
                    return (
                      <td key={cIdx}>
                        <div className="dept-status-cell">
                          {parsed.badge && (
                            <span className={`dept-badge dept-badge--${parsed.tone}`}>
                              {parsed.badge}
                            </span>
                          )}
                          {parsed.detail && (
                            <span className="dept-cell-sub">{parsed.detail}</span>
                          )}
                        </div>
                      </td>
                    );
                  }

                  return (
                    <td key={cIdx}>
                      <span className="dept-cell-body">{cleanHumanText(cell)}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {filteredRows.length > PAGE_LIMIT && (
        <div className="dept-card__footer">
          <button
            type="button"
            className="dept-text-btn"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded
              ? `Show first ${PAGE_LIMIT}`
              : `Show all ${filteredRows.length} rows`}
          </button>
        </div>
      )}
    </section>
  );
}

/* ==========================================================================
   Markdown Section — Crisp Digest Card with Progressive Expand / Reader Sheet
   ========================================================================== */
function MarkdownSectionCard({
  section,
  defaultCollapsed = false,
  onOpenDeliverable,
}) {
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [section.id]);

  const linkedPath = useMemo(
    () => section.artifactPath || extractInlineArtifactPath(section.content),
    [section.artifactPath, section.content]
  );

  const cleanedContent = useMemo(() => {
    let raw = String(section.content || '');
    raw = raw.replace(/^Full\s+spec:\s*`?[^\n`]+`?[^\n]*\n+/i, '');
    return cleanHumanText(raw);
  }, [section.content]);

  if (!cleanedContent) return null;

  const isTechnicalDump =
    /GET\s+\/api\/|POST\s+\/api\/|server\/index\.|data-testid/i.test(cleanedContent);
  const shouldCollapseByDefault = defaultCollapsed || isTechnicalDump;
  const isLong = cleanedContent.length > 260 || cleanedContent.split('\n').length > 4;
  const displayTitle = cleanSectionTitle(section.title);

  return (
    <section className="dept-card">
      <div className="dept-card__header">
        <h3 className="dept-card__title">{displayTitle}</h3>
        <div className="dept-card__header-actions">
          {linkedPath && (
            <button
              type="button"
              className="dept-artifact-link"
              onClick={() => onOpenDeliverable(linkedPath, displayTitle)}
            >
              Read full doc
            </button>
          )}
          {(isLong || shouldCollapseByDefault) && (
            <button
              type="button"
              className="dept-text-btn"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? 'Collapse' : 'Read notes'}
            </button>
          )}
        </div>
      </div>

      {(!shouldCollapseByDefault || expanded) && (
        <div
          className={`dept-markdown ${
            isLong && !expanded ? 'dept-markdown--clamped' : ''
          }`}
        >
          <MarkdownRenderer
            content={cleanedContent}
            onOpenFile={(p) => onOpenDeliverable(p)}
          />
        </div>
      )}
    </section>
  );
}

/* ==========================================================================
   Artifact List Section — Human Deliverables Upfront, Sidecars Tucked Away
   ========================================================================== */
function ArtifactListSectionCard({
  section,
  excludePaths = new Set(),
  onOpenDeliverable,
}) {
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    setShowAll(false);
  }, [section.id]);

  const humanItems = useMemo(() => {
    const human = [];
    for (const art of section.items || []) {
      if (!art?.path && !art?.title) continue;
      if (art.path && excludePaths.has(art.path)) continue;
      if (!isMachineSidecarArtifact(art)) {
        human.push(art);
      }
    }
    return human;
  }, [section.items, excludePaths]);

  if (humanItems.length === 0) return null;

  const LIMIT = 4;
  const visibleHuman = showAll ? humanItems : humanItems.slice(0, LIMIT);

  const renderArtifactRow = (art) => {
    const mediaBadge = getMediaBadgeLabel(art.path);
    const { title, subtitle } = distillArtifactTitle(art.title, art.path);
    const ownerLabel = distillOwnerLabel(art.owner);

    return (
      <div key={art.id} className="dept-doc-row">
        <div className="dept-doc-row__main">
          <div className="dept-doc-row__title-line">
            <span className="dept-doc-row__title">{title}</span>
            {mediaBadge && <span className="ag-media-ext-badge">{mediaBadge}</span>}
          </div>
          {subtitle && <span className="dept-doc-row__sub">{subtitle}</span>}
        </div>

        <div className="dept-doc-row__actions">
          {ownerLabel && <span className="dept-checklist__owner">{ownerLabel}</span>}
          {art.path && (
            <button
              type="button"
              className="dept-artifact-link"
              onClick={() => onOpenDeliverable(art.path, title)}
            >
              {mediaBadge ? 'Preview' : 'Read'}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className="dept-card">
      <div className="dept-card__header">
        <div className="dept-card__title-group">
          <h3 className="dept-card__title">{cleanSectionTitle(section.title)}</h3>
          <span className="dept-card__count">{humanItems.length}</span>
        </div>

      </div>

      {visibleHuman.length > 0 && (
        <div className="dept-doc-list">{visibleHuman.map(renderArtifactRow)}</div>
      )}

      {humanItems.length > LIMIT && (
        <div className="dept-card__footer">
          <button
            type="button"
            className="dept-text-btn"
            onClick={() => setShowAll((v) => !v)}
          >
            {showAll
              ? `Show latest ${LIMIT}`
              : `Show all ${humanItems.length} deliverables`}
          </button>
        </div>
      )}

    </section>
  );
}

/* ==========================================================================
   Featured Creative & Launch Media Strip (Growth / Creative Deliverables)
   ========================================================================== */
function FeaturedMediaStrip({ items, onOpenDeliverable }) {
  if (!Array.isArray(items) || items.length === 0) return null;

  return (
    <section className="dept-card">
      <div className="dept-card__header">
        <div className="dept-card__title-group">
          <h3 className="dept-card__title">Launch Media &amp; Creative</h3>
          <span className="dept-card__count">{items.length}</span>
        </div>
      </div>

      <div className="dept-media-grid">
        {items.map((item) => {
          const kind = getMediaKind(item.path);
          const badge = getMediaBadgeLabel(item.path) || 'MEDIA';
          const { title, subtitle } = distillArtifactTitle(item.title, item.path);

          return (
            <button
              key={item.id}
              type="button"
              className="dept-media-tile"
              onClick={() => onOpenDeliverable(item.path, title)}
            >
              <div className="dept-media-tile__top">
                <span className="dept-badge dept-badge--info">
                  {kind === 'video' ? `Video · ${badge}` : badge}
                </span>
                {item.owner && (
                  <span className="dept-checklist__owner">
                    {distillOwnerLabel(item.owner)}
                  </span>
                )}
              </div>
              <span className="dept-media-tile__title">{title}</span>
              {subtitle && (
                <span className="dept-media-tile__desc">{subtitle}</span>
              )}
              <span className="dept-media-tile__cta">
                {kind === 'video' ? 'Watch film →' : 'View asset →'}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/* ==========================================================================
   Main Department Dashboard Stage
   ========================================================================== */
const SHORT_AGENT_LABEL_BY_ID = {
  ops: 'Chief of Staff',
  product: 'Product Lead',
  qa: 'QA & Security',
  growth: 'Growth Lead',
  creative: 'Creative Producer',
  copywriter: 'Copywriter',
  changelog: 'Release Manager',
  sales: 'Sales Lead',
  support: 'Support Lead',
  finance: 'Finance & Ops',
};

function doesAgentBelongToDepartment(agentObj, deptId, deptMeta) {
  if (!agentObj?.id || !deptId) return false;
  const idLower = String(agentObj.id).toLowerCase();
  if (idLower === 'engineering' || agentObj.isEngineering) return false;
  if (deptId === 'growth' && ['growth', 'lead-growth', 'creative', 'copywriter', 'changelog'].includes(idLower)) {
    return true;
  }
  if (deptId === 'hq' && (idLower === 'ops' || idLower === 'cos' || idLower === 'qa')) {
    return true;
  }
  const primaryCands = (deptMeta?.candidateAgentIds || []).filter((c) => c !== 'ops');
  if (primaryCands.some((c) => c.toLowerCase() === idLower)) return true;
  if ((deptMeta?.specialists || []).some((s) => s.id?.toLowerCase() === idLower)) return true;
  const agDept = String(agentObj.department || '').toLowerCase();
  if (agDept === deptId) return true;
  if (deptId === 'hq' && (agDept === 'engineering' || !agDept)) return true;
  const parentLower = String(agentObj.parentId || '').toLowerCase();
  if (parentLower === deptId) return true;
  return false;
}

export default function DepartmentDashboardView({
  projectName,
  department,
  companyData,
  selectedAgentId = null,
  onSelectAgentId = null,
  dashboardUpdateSignal,
  selectedModel,
  reasoningEffort,
  onSelectReasoningEffort,
  models = [],
  providers = [],
  onRefreshModels = null,
  onOpenModelSelector,
  onBlackboardMetricsUpdate,
  onSendTaskToEngineering,
  agentSpecSyncEvent = null,
  onAgentSpecSynced = null,
  openFileRequest = null,
}) {
  const deptMeta = useMemo(() => getDepartmentMeta(department), [department]);
  const [dashboard, setDashboard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [copiedReader, setCopiedReader] = useState(false);

  // Slide-over Agent Configuration Drawer state
  const [inspectorAgentId, setInspectorAgentId] = useState(null);

  // Slide-over Deliverable Reader state
  const [readerState, setReaderState] = useState(null);

  const companyRoster = useMemo(() => {
    const live = Array.isArray(companyData?.agents) ? companyData.agents : [];
    if (live.length > 0) return live;
    const seen = new Set();
    const fallback = [];
    for (const item of DEPARTMENT_DOCK_ITEMS) {
      for (const ag of [item.defaultAgent, ...(item.specialists || [])]) {
        if (!ag?.id || seen.has(ag.id)) continue;
        seen.add(ag.id);
        fallback.push(ag);
      }
    }
    return fallback;
  }, [companyData?.agents]);
  const resolvedLeadAgent = useMemo(() => {
    for (const cand of deptMeta.candidateAgentIds || []) {
      const found = companyRoster.find(
        (a) => a.id?.toLowerCase() === cand.toLowerCase() && a.workflowId
      );
      if (found) return found;
    }
    for (const cand of deptMeta.candidateAgentIds || []) {
      const found = companyRoster.find(
        (a) => a.id?.toLowerCase() === cand.toLowerCase()
      );
      if (found) return found;
    }
    return deptMeta.defaultAgent;
  }, [companyRoster, deptMeta]);

  const activeDepartmentAgent = useMemo(() => {
    if (selectedAgentId) {
      const match =
        companyRoster.find((a) => a.id?.toLowerCase() === selectedAgentId.toLowerCase()) ||
        deptMeta.specialists?.find((s) => s.id?.toLowerCase() === selectedAgentId.toLowerCase());
      if (match && doesAgentBelongToDepartment(match, department, deptMeta)) {
        return match;
      }
    }
    return resolvedLeadAgent;
  }, [selectedAgentId, companyRoster, department, deptMeta, resolvedLeadAgent]);

  const activeInspectorAgent = useMemo(() => {
    if (!inspectorAgentId) return null;
    return (
      companyRoster.find(
        (a) => a.id?.toLowerCase() === inspectorAgentId.toLowerCase()
      ) ||
      deptMeta.specialists?.find(
        (s) => s.id?.toLowerCase() === inspectorAgentId.toLowerCase()
      ) ||
      activeDepartmentAgent
    );
  }, [inspectorAgentId, companyRoster, deptMeta, activeDepartmentAgent]);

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
    setSummaryExpanded(false);
  }, [projectName]);

  useEffect(() => {
    setReaderState(null);
    setSummaryExpanded(false);
    fetchDashboard(false);
  }, [fetchDashboard]);

  // Keep open Agent Settings drawer synchronized whenever the active agent changes from the left dropdown
  useEffect(() => {
    const nextTargetId = activeDepartmentAgent?.id;
    if (!nextTargetId) return;
    setInspectorAgentId((prev) => (prev ? nextTargetId : null));
  }, [activeDepartmentAgent?.id]);

  // Close drawers on Escape key
  useEffect(() => {
    if (!inspectorAgentId && !readerState) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (readerState) setReaderState(null);
        else if (inspectorAgentId) setInspectorAgentId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectorAgentId, readerState]);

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
      const prevDashboard = dashboard;
      setDashboard(optimistic);
      try {
        const headers = await getAgentaSessionHeaders();
        const res = await fetch(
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
        if (!res.ok) {
          setDashboard(prevDashboard);
        }
      } catch {
        setDashboard(prevDashboard);
      }
    },
    [dashboard, projectName, department]
  );

  const handleOpenDeliverable = useCallback(
    async (artifactPath, title, explicitAgentId = null) => {
      if (!artifactPath || !projectName) return;
      const normalizedPath =
        normalizeChatFilePath(artifactPath) || String(artifactPath).trim();
      if (!normalizedPath) return;

      setInspectorAgentId(null);
      setCopiedReader(false);
      const pathSegments = normalizedPath.split('/').filter(Boolean);
      const leafName = pathSegments[pathSegments.length - 1] || normalizedPath;
      const autoTitle =
        leafName.toLowerCase() === 'skill.md' && pathSegments.length >= 2
          ? `${pathSegments[pathSegments.length - 2]} · ${leafName}`
          : leafName;
      const displayTitle = cleanHumanText(title) || autoTitle;
      const isMarkdown = /\.(?:md|mdx|markdown)$/i.test(normalizedPath);

      if (isBinaryMediaPath(normalizedPath)) {
        setReaderState({
          path: normalizedPath,
          title: displayTitle,
          isMedia: true,
          isMarkdown: false,
          content: '',
          loading: false,
          error: null,
        });
        return;
      }

      setReaderState({
        path: normalizedPath,
        title: displayTitle,
        isMedia: false,
        isMarkdown,
        content: '',
        loading: true,
        error: null,
      });

      const targetAgentId =
        explicitAgentId ||
        activeDepartmentAgent?.id ||
        resolvedLeadAgent?.id ||
        'ops';

      try {
        const headers = await getAgentaSessionHeaders();
        const res = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(
            projectName
          )}/company/dashboard-artifact?dept=${encodeURIComponent(
            department
          )}&path=${encodeURIComponent(normalizedPath)}&agentId=${encodeURIComponent(
            targetAgentId
          )}`,
          { headers }
        );
        if (res.ok) {
          const data = await res.json();
          setReaderState((prev) =>
            prev
              ? {
                  ...prev,
                  loading: false,
                  content: data.content ?? '',
                }
              : null
          );
          return;
        }

        const mountId = `mount-cwd-${targetAgentId}`;
        const mountRes = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(
            projectName
          )}/company/mounts/${encodeURIComponent(
            mountId
          )}/files/download?path=${encodeURIComponent(normalizedPath)}`,
          { headers }
        );
        if (mountRes.ok) {
          const mountData = await mountRes.json();
          if (typeof mountData?.content === 'string') {
            setReaderState((prev) =>
              prev
                ? {
                    ...prev,
                    loading: false,
                    content: mountData.content,
                  }
                : null
            );
            return;
          }
        }

        const projectRelPath = normalizedPath
          .replace(/^agent-files\/project\//, '')
          .replace(/^agent-files\//, '');
        const projRes = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(
            projectName
          )}/file?path=${encodeURIComponent(projectRelPath)}`
        );
        if (projRes.ok) {
          const projData = await projRes.json();
          if (typeof projData?.content === 'string') {
            setReaderState((prev) =>
              prev
                ? {
                    ...prev,
                    loading: false,
                    content: projData.content,
                  }
                : null
            );
            return;
          }
        }

        const serverErrStatus = [res, mountRes, projRes]
          .map((r) => r.status)
          .find((code) => code !== 404);
        setReaderState((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                error: serverErrStatus
                  ? `Failed to read '${normalizedPath}' (HTTP ${serverErrStatus}). Check backend connection and retry.`
                  : `File '${normalizedPath}' does not exist on disk yet. Ask ${deptMeta.mentionHandle} in chat to generate it.`,
              }
            : null
        );
      } catch {
        setReaderState((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                error: 'Could not load deliverable from workspace files.',
              }
            : null
        );
      }
    },
    [
      projectName,
      department,
      deptMeta.mentionHandle,
      activeDepartmentAgent?.id,
      resolvedLeadAgent?.id,
    ]
  );

  useEffect(() => {
    if (!openFileRequest?.path) return;
    handleOpenDeliverable(
      openFileRequest.path,
      openFileRequest.title,
      openFileRequest.agentId
    );
  }, [
    openFileRequest?.path,
    openFileRequest?.timestamp,
    openFileRequest?.title,
    openFileRequest?.agentId,
    handleOpenDeliverable,
  ]);

  const companyDisplayName =
    companyData?.name ||
    (projectName
      ? projectName
          .split(/[-_]+/)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ')
      : 'Workspace');

  const summaryInfo = useMemo(
    () => distillSummary(dashboard?.summary || ''),
    [dashboard?.summary]
  );

  // Extract featured binary media items (videos / visuals) for Growth & Creative
  const { featuredMediaItems, featuredMediaPaths } = useMemo(() => {
    const found = [];
    const paths = new Set();
    if (department !== 'growth' || !Array.isArray(dashboard?.sections)) {
      return { featuredMediaItems: found, featuredMediaPaths: paths };
    }
    for (const sec of dashboard.sections) {
      if (sec.type !== 'artifact_list') continue;
      for (const item of sec.items || []) {
        if (item?.path && isBinaryMediaPath(item.path) && !paths.has(item.path)) {
          paths.add(item.path);
          found.push(item);
        }
      }
    }
    return { featuredMediaItems: found, featuredMediaPaths: paths };
  }, [department, dashboard?.sections]);

  // Detect if Sales already has a multi-row curated pipeline table in sales.json
  const hasCuratedSalesTable = useMemo(() => {
    if (department !== 'sales' || !Array.isArray(dashboard?.sections)) return false;
    return dashboard.sections.some(
      (sec) => sec.type === 'table' && Array.isArray(sec.rows) && sec.rows.length > 1
    );
  }, [department, dashboard?.sections]);

  // Order sections intentionally per department so high-signal data leads
  // Keep dashboards focused and calm: HQ uses the unified Company Board below (no duplicate DAG tables);
  // specialist departments show at most 3 clean non-empty sections with open work & deliverables first.
  const orderedSections = useMemo(() => {
    if (department === 'hq') return [];
    const raw = Array.isArray(dashboard?.sections) ? dashboard.sections : [];
    const nonEmpty = raw.filter((sec) => {
      if (sec.type === 'checklist') return Array.isArray(sec.items) && sec.items.length > 0;
      if (sec.type === 'table') return Array.isArray(sec.rows) && sec.rows.length > 0;
      if (sec.type === 'artifact_list') {
        return (sec.items || []).some((it) => !isMachineSidecarArtifact(it));
      }
      if (sec.type === 'markdown') return Boolean(String(sec.content || '').trim());
      return false;
    });
    const score = (sec) => {
      if (sec.type === 'artifact_list') return 0;
      if (sec.type === 'checklist') {
        const hasOpen = (sec.items || []).some((i) => i.status !== 'done');
        return hasOpen ? 1 : 3;
      }
      if (sec.type === 'table') return 2;
      return 4;
    };
    return [...nonEmpty].sort((a, b) => score(a) - score(b)).slice(0, 3);
  }, [dashboard?.sections, department]);

  const isInspectorOpen = Boolean(inspectorAgentId);
  const shortConfigAgentName =
    SHORT_AGENT_LABEL_BY_ID[String(activeDepartmentAgent?.id || '').toLowerCase()] ||
    activeDepartmentAgent?.name ||
    'Agent';
  const configLabel = `Configure ${activeDepartmentAgent?.name || 'agent'}`;

  return (
    <div className="dept-stage ag-bb-theme-dark">
      {/* Right-aligned compact icon controls (Refresh + Settings) */}
      <div className="dept-stage__top-bar">
        <div className="dept-stage__toolbar">
          <button
            type="button"
            className="dept-stage__icon-btn"
            onClick={() => fetchDashboard(true)}
            title="Refresh dashboard"
            aria-label="Refresh dashboard"
          >
            <DeptIconReload spinning={refreshing} />
          </button>
          <button
            type="button"
            className={`dept-stage__config-btn ${isInspectorOpen ? 'is-active' : ''}`}
            onClick={() => {
              setReaderState(null);
              setInspectorAgentId((prev) =>
                prev === activeDepartmentAgent.id ? null : activeDepartmentAgent.id
              );
            }}
            aria-pressed={isInspectorOpen}
            aria-label={configLabel}
            title={configLabel}
          >
            <DeptIconSettings />
            <span className="dept-stage__config-btn-label">{shortConfigAgentName}</span>
          </button>
        </div>
      </div>

      {/* Curved Stage Window */}
      <div className="dept-stage__window">
        <div className="dept-stage__scroll">
          {/* Unified Editorial Header + Distilled Brief */}
          <header className="dept-stage__header">
            <DepartmentSquircleIcon id={department} size={38} />
            <div className="dept-stage__titles">
              <h2 className="dept-stage__title">
                {cleanHumanText(dashboard?.title || deptMeta.label)}
              </h2>
              {summaryInfo.lead ? (
                <div className="dept-stage__brief">
                  <p className="dept-stage__lead">
                    {summaryExpanded && summaryInfo.extra
                      ? cleanHumanText(dashboard?.summary)
                      : summaryInfo.lead}
                  </p>
                  {summaryInfo.extra && (
                    <button
                      type="button"
                      className="dept-text-btn"
                      onClick={() => setSummaryExpanded((v) => !v)}
                    >
                      {summaryExpanded ? 'Less' : 'More'}
                    </button>
                  )}
                </div>
              ) : (
                <p className="dept-stage__lead">{deptMeta.leadRole}</p>
              )}
            </div>
          </header>

          {loading && !dashboard ? (
            <div className="dept-skeleton-stack" aria-busy="true">
              <div className="dept-skeleton-row" />
              <div className="dept-skeleton-block" />
            </div>
          ) : (
            <>
              {/* HQ stays ultra-clean: Deploy/URL is already in the top bar; no redundant 3-tile vitals strip */}
              {/* Finance Hero Spend & Budget Card (Top of Finance) */}
              {department === 'finance' && (
                <DepartmentOpsPanels
                  projectName={projectName}
                  department="finance"
                />
              )}

              {/* Department KPI Strip */}
              <DepartmentKpiStrip
                kpis={dashboard?.kpis}
                department={department}
              />

              {/* HQ Embedded Company Board — Elevated Above Historical Sections */}
              {department === 'hq' && (
                <div className="dept-hq-blackboard">
                  <BlackboardPanel
                    projectName={projectName}
                    companyAgents={companyRoster}
                    isReady={true}
                    theme="dark"
                    embedded={true}
                    isOpen={true}
                    onMetricsUpdate={onBlackboardMetricsUpdate}
                    onSendTaskToEngineering={(task) =>
                      onSendTaskToEngineering?.(projectName, task)
                    }
                    onOpenSpecialistChat={null}
                    onOpenDeliverable={handleOpenDeliverable}
                  />
                </div>
              )}

              {/* Growth Featured Launch Videos & Creative Assets */}
              {department === 'growth' && featuredMediaItems.length > 0 && (
                <FeaturedMediaStrip
                  items={featuredMediaItems}
                  onOpenDeliverable={handleOpenDeliverable}
                />
              )}

              {/* Full-Width Linear Sections (No Crushed 340px Half-Columns) */}
              {orderedSections.length > 0 && (
                <div className="dept-sections-stack">
                  {orderedSections.map((section) => {
                    if (section.type === 'checklist') {
                      return (
                        <ChecklistSectionCard
                          key={section.id}
                          section={section}
                          onToggleItem={handleToggleChecklistItem}
                          onOpenDeliverable={handleOpenDeliverable}
                        />
                      );
                    }
                    if (section.type === 'table') {
                      return (
                        <TableSectionCard key={section.id} section={section} />
                      );
                    }
                    if (section.type === 'markdown') {
                      return (
                        <MarkdownSectionCard
                          key={section.id}
                          section={section}
                          defaultCollapsed={department === 'hq'}
                          onOpenDeliverable={handleOpenDeliverable}
                        />
                      );
                    }
                    if (section.type === 'artifact_list') {
                      return (
                        <ArtifactListSectionCard
                          key={section.id}
                          section={section}
                          excludePaths={featuredMediaPaths}
                          onOpenDeliverable={handleOpenDeliverable}
                        />
                      );
                    }
                    return null;
                  })}
                </div>
              )}

              {department !== 'hq' &&
                department !== 'finance' &&
                orderedSections.length === 0 &&
                featuredMediaItems.length === 0 &&
                (!Array.isArray(dashboard?.kpis) ||
                  dashboard.kpis.filter((k) => !isNoiseDashboardKpi(k, department)).length === 0) && (
                  <section className="dept-card">
                    <p className="dept-stage__lead" style={{ margin: 0 }}>
                      Nothing here yet — message <strong>{deptMeta.mentionHandle}</strong> in chat on the left whenever you are ready.
                    </p>
                  </section>
                )}
              {/* Growth Paid Campaigns / Sales CRM Directory */}
              {(department === 'growth' || department === 'sales') && (
                <DepartmentOpsPanels
                  projectName={projectName}
                  department={department}
                  hasCuratedPipeline={hasCuratedSalesTable}
                />
              )}
            </>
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
              <Suspense fallback={null}>
                <AgentSpecPanel
                  agent={activeInspectorAgent}
                  companyName={companyDisplayName}
                  projectName={projectName}
                  allAgents={companyRoster}
                  inheritedModelId={selectedModel}
                  reasoningEffort={reasoningEffort}
                  onSelectReasoningEffort={onSelectReasoningEffort}
                  models={models}
                  providers={providers}
                  onRefreshModels={onRefreshModels}
                  onOpenModelSelector={onOpenModelSelector}
                  isDrawer={true}
                  onCloseDrawer={() => setInspectorAgentId(null)}
                  onSelectAgent={(id) => setInspectorAgentId(id)}
                  agentSpecSyncEvent={agentSpecSyncEvent}
                  onUserSpecMutated={onAgentSpecSynced}
                />
              </Suspense>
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
              className="dept-drawer-sheet dept-drawer-sheet--reader"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="dept-reader-header">
                <div className="dept-reader-header__titles">
                  <span className="dept-reader-title">{readerState.title}</span>
                  {readerState.path &&
                    readerState.path !== readerState.title &&
                    readerState.path.split('/').pop() !== readerState.title && (
                      <span className="dept-reader-filename">
                        {readerState.path}
                      </span>
                    )}
                </div>
                <div className="dept-reader-header__actions">
                  {!readerState.isMedia &&
                    !readerState.loading &&
                    !readerState.error &&
                    readerState.content && (
                      <button
                        type="button"
                        className="dept-stage__icon-btn"
                        onClick={() => {
                          navigator.clipboard
                            ?.writeText(readerState.content)
                            .then(() => {
                              setCopiedReader(true);
                              setTimeout(() => setCopiedReader(false), 1800);
                            })
                            .catch(() => {});
                        }}
                        title={copiedReader ? 'Copied' : 'Copy content'}
                        aria-label={copiedReader ? 'Copied' : 'Copy content'}
                      >
                        <DeptIconCopy copied={copiedReader} />
                      </button>
                    )}
                  <button
                    type="button"
                    className="dept-stage__icon-btn"
                    onClick={() => setReaderState(null)}
                    title="Close"
                    aria-label="Close"
                  >
                    <DeptIconClose />
                  </button>
                </div>
              </div>

              <div className="dept-reader-body">
                {readerState.isMedia ? (
                  <MediaArtifactPreview
                    projectName={projectName}
                    department={department}
                    paths={[readerState.path]}
                    title={readerState.title}
                  />
                ) : readerState.loading ? (
                  <div className="dept-reader-notice">Loading document…</div>
                ) : readerState.error ? (
                  <div className="dept-reader-notice">{readerState.error}</div>
                ) : readerState.isMarkdown ? (
                  <MarkdownRenderer
                    content={readerState.content}
                    onOpenFile={(p) => handleOpenDeliverable(p)}
                  />
                ) : (
                  <pre className="dept-reader-raw">{readerState.content}</pre>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
