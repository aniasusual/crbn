import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { DepartmentSquircleIcon } from './DepartmentDock';
import './AgentHierarchyDropdown.css';

const CANONICAL_BASELINE_ROSTER = [
  {
    id: 'ops',
    name: 'Chief of Staff',
    displayLabel: 'Chief of Staff',
    roleHint: 'HQ',
    initials: 'COS',
    color: '#2563EB',
    department: 'hq',
    parentId: 'founder',
  },
  {
    id: 'product',
    name: 'Product, Research & PRD Lead',
    displayLabel: 'Product Lead',
    roleHint: 'PRDs & Specs',
    initials: 'PRD',
    color: '#9333EA',
    department: 'product',
    parentId: 'ops',
  },
  {
    id: 'engineering',
    name: 'Engineering Agent',
    displayLabel: 'Engineering',
    roleHint: 'App & Code',
    initials: 'ENG',
    color: '#0284C7',
    department: 'engineering',
    parentId: 'ops',
    isEngineering: true,
  },
  {
    id: 'qa',
    name: 'QA, E2E & Security Reviewer',
    displayLabel: 'QA & Security',
    roleHint: 'Audit & E2E',
    initials: 'QA',
    color: '#2563EB',
    department: 'engineering',
    parentId: 'ops',
  },
  {
    id: 'growth',
    name: 'Growth, SEO & Ads Lead',
    displayLabel: 'Growth Lead',
    roleHint: 'SEO & Launch',
    initials: 'GM',
    color: '#059669',
    department: 'growth',
    parentId: 'ops',
  },
  {
    id: 'creative',
    name: 'Demo Video & Ad Creative Producer',
    displayLabel: 'Creative Producer',
    roleHint: 'Video & Visuals',
    initials: 'CR',
    color: '#DB2777',
    department: 'growth',
    parentId: 'growth',
  },
  {
    id: 'copywriter',
    name: 'Social & Lifecycle Copywriter',
    displayLabel: 'Copywriter',
    roleHint: 'Social & Email',
    initials: 'CW',
    color: '#D97706',
    department: 'growth',
    parentId: 'growth',
  },
  {
    id: 'changelog',
    name: 'Release Manager',
    displayLabel: 'Release Manager',
    roleHint: 'Changelog',
    initials: 'RM',
    color: '#0F766E',
    department: 'growth',
    parentId: 'growth',
  },
  {
    id: 'sales',
    name: 'Sales, Prospecting & Proposals Lead',
    displayLabel: 'Sales Lead',
    roleHint: 'Pipeline',
    initials: 'SO',
    color: '#EA580C',
    department: 'sales',
    parentId: 'ops',
  },
  {
    id: 'support',
    name: 'Support & Bug Triage Lead',
    displayLabel: 'Support Lead',
    roleHint: 'Triage & Care',
    initials: 'CS',
    color: '#7C3AED',
    department: 'support',
    parentId: 'ops',
  },
  {
    id: 'finance',
    name: 'Finance, Billing & Legal Ops Lead',
    displayLabel: 'Finance & Ops',
    roleHint: 'Billing & Spend',
    initials: 'FIN',
    color: '#475569',
    department: 'finance',
    parentId: 'ops',
  },
];

const DEFAULT_SEED_NAMES_BY_ID = new Map(
  CANONICAL_BASELINE_ROSTER.map((item) => [item.id, item.name])
);

const LEAD_DEPT_BY_AGENT_ID = {
  ops: 'hq',
  engineering: 'engineering',
  product: 'product',
  growth: 'growth',
  sales: 'sales',
  support: 'support',
  finance: 'finance',
};

const CHILD_SORT_PRIORITY = {
  product: 1,
  engineering: 2,
  qa: 3,
  growth: 4,
  creative: 5,
  copywriter: 6,
  changelog: 7,
  sales: 8,
  support: 9,
  finance: 10,
};

function resolveCleanLabel(node) {
  const lower = String(node?.id || '').toLowerCase();
  const seedDefault = DEFAULT_SEED_NAMES_BY_ID.get(lower);
  const rawName = String(node?.name || '').trim();
  // If user renamed the agent to a custom name, honor it; otherwise use concise studio label
  if (rawName && seedDefault && rawName !== seedDefault) {
    return rawName;
  }
  return node?.displayLabel || rawName || node?.id || 'Agent';
}

export function buildAgentHierarchyRows(liveAgents = []) {
  const byId = new Map();
  for (const base of CANONICAL_BASELINE_ROSTER) {
    byId.set(base.id, { ...base });
  }
  if (Array.isArray(liveAgents)) {
    for (const raw of liveAgents) {
      if (!raw?.id) continue;
      const id = String(raw.id).trim();
      const lower = id.toLowerCase();
      const prev = byId.get(lower);
      if (prev) {
        byId.set(lower, {
          ...prev,
          ...raw,
          id: prev.id,
          displayLabel: prev.displayLabel,
          roleHint: prev.roleHint,
          parentId: raw.parentId || prev.parentId,
          department:
            lower === 'changelog'
              ? 'growth'
              : lower === 'qa'
              ? 'engineering'
              : raw.department || prev.department,
        });
      } else {
        byId.set(lower, {
          id,
          name: raw.name || id,
          displayLabel: raw.name || id,
          roleHint: raw.category || 'Custom',
          initials:
            raw.initials ||
            String(raw.name || id)
              .slice(0, 2)
              .toUpperCase(),
          color: raw.color || '#6366F1',
          department: raw.department || 'hq',
          parentId: raw.parentId || 'ops',
          isCustom: true,
        });
      }
    }
  }

  const allNodes = Array.from(byId.values());
  const childrenByParent = new Map();

  for (const node of allNodes) {
    const idLower = String(node.id).toLowerCase();
    if (idLower === 'ops') continue;
    let pLower = String(node.parentId || 'ops').toLowerCase();
    if (pLower === 'founder' || pLower === idLower || !byId.has(pLower)) {
      pLower = 'ops';
    }
    if (!childrenByParent.has(pLower)) {
      childrenByParent.set(pLower, []);
    }
    childrenByParent.get(pLower).push(node);
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => {
      const pa = CHILD_SORT_PRIORITY[String(a.id).toLowerCase()] ?? 99;
      const pb = CHILD_SORT_PRIORITY[String(b.id).toLowerCase()] ?? 99;
      if (pa !== pb) return pa - pb;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }

  const rows = [];
  const visited = new Set();

  const resolveNavigationTarget = (node) => {
    const idLower = String(node.id).toLowerCase();
    if (LEAD_DEPT_BY_AGENT_ID[idLower]) {
      return { targetDept: LEAD_DEPT_BY_AGENT_ID[idLower], targetAgentId: node.id };
    }
    if (idLower === 'qa') {
      return { targetDept: 'hq', targetAgentId: 'qa' };
    }
    const pLower = String(node.parentId || '').toLowerCase();
    if (
      pLower &&
      LEAD_DEPT_BY_AGENT_ID[pLower] &&
      LEAD_DEPT_BY_AGENT_ID[pLower] !== 'hq' &&
      LEAD_DEPT_BY_AGENT_ID[pLower] !== 'engineering'
    ) {
      return { targetDept: LEAD_DEPT_BY_AGENT_ID[pLower], targetAgentId: node.id };
    }
    const fallbackDept =
      node.department && node.department !== 'engineering' ? node.department : 'hq';
    return { targetDept: node.isEngineering ? 'engineering' : fallbackDept, targetAgentId: node.id };
  };

  const walk = (node, depth, ancestorContinuesMask, isLastSibling) => {
    const idLower = String(node.id).toLowerCase();
    if (visited.has(idLower)) return;
    visited.add(idLower);

    const nav = resolveNavigationTarget(node);
    const isLead = Boolean(LEAD_DEPT_BY_AGENT_ID[idLower]);
    rows.push({
      ...node,
      cleanLabel: resolveCleanLabel(node),
      isLead,
      depth,
      ancestorContinuesMask,
      isLastSibling,
      targetDept: nav.targetDept,
      targetAgentId: nav.targetAgentId,
    });

    const kids = childrenByParent.get(idLower) || [];
    kids.forEach((child, idx) => {
      const childIsLast = idx === kids.length - 1;
      const nextMask =
        depth === 0 ? [] : [...ancestorContinuesMask, !isLastSibling];
      walk(child, depth + 1, nextMask, childIsLast);
    });
  };

  const root = byId.get('ops') || CANONICAL_BASELINE_ROSTER[0];
  walk(root, 0, [], true);

  return rows;
}

export default function AgentHierarchyDropdown({
  activeAgentId = 'ops',
  companyAgents = [],
  busy = false,
  online = true,
  isCompanyLocked = false,
  onRequestUnlock = null,
  onNavigate = null,
}) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0 });
  const triggerRef = useRef(null);
  const popoverRef = useRef(null);
  const activeRowRef = useRef(null);

  const treeRows = useMemo(
    () => buildAgentHierarchyRows(companyAgents),
    [companyAgents]
  );

  const activeLower = String(activeAgentId || 'ops').toLowerCase();
  const activeNode = useMemo(
    () =>
      treeRows.find((r) => String(r.id).toLowerCase() === activeLower) ||
      treeRows[0],
    [treeRows, activeLower]
  );

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const menuWidth = 276;
    let left = rect.left;
    if (left + menuWidth > window.innerWidth - 12) {
      left = Math.max(12, window.innerWidth - menuWidth - 12);
    }
    setCoords({
      top: rect.bottom + 6,
      left: Math.max(10, left),
    });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    updatePosition();
    const onPointerDown = (e) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (open && activeRowRef.current) {
      activeRowRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [open]);

  const activeDeptId = activeNode?.targetDept || activeNode?.department || 'hq';

  return (
    <div className="co-agent-tree">
      <button
        ref={triggerRef}
        type="button"
        className={`co-agent-tree__trigger ${open ? 'is-open' : ''}`}
        onClick={() => {
          if (!open) updatePosition();
          setOpen((v) => !v);
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`${activeNode?.name || 'Chief of Staff'} — switch agent`}
      >
        <DepartmentSquircleIcon
          id={activeDeptId}
          size={18}
          className="co-agent-tree__trigger-emblem"
        />
        <span className="co-agent-tree__trigger-name">
          {activeNode?.cleanLabel || activeNode?.name || 'Chief of Staff'}
        </span>
        {(busy || !online) && (
          <span
            className={`co-agent-tree__status-dot ${
              busy ? 'is-busy' : 'is-offline'
            }`}
            aria-hidden="true"
          />
        )}
        <svg
          className={`co-agent-tree__chevron ${open ? 'is-open' : ''}`}
          width="9.5"
          height="9.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            className="co-agent-tree__popover"
            style={{ top: `${coords.top}px`, left: `${coords.left}px` }}
            role="listbox"
            aria-label="Workspace agents"
          >
            <div className="co-agent-tree__list">
              {treeRows.map((row, idx) => {
                const rowLower = String(row.id).toLowerCase();
                const isRowLocked = Boolean(isCompanyLocked && rowLower !== 'engineering');
                const isActive = !isRowLocked && rowLower === activeLower;
                const isRoot = rowLower === 'ops';
                const isNestedSpecialist = !row.isLead;
                const nextRow = treeRows[idx + 1];
                const isEndOfSpecialistGroup = !nextRow || nextRow.isLead;
                return (
                  <div key={row.id} className="co-agent-tree__item-wrap">
                    <button
                      ref={isActive ? activeRowRef : null}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`co-agent-tree__row ${
                        isActive ? 'is-active' : ''
                      } ${isNestedSpecialist ? 'is-specialist' : 'is-lead'} ${
                        isRowLocked ? 'is-locked' : ''
                      }`}
                      onClick={() => {
                        setOpen(false);
                        if (isRowLocked) {
                          onRequestUnlock?.(row.targetDept || 'hq');
                          return;
                        }
                        onNavigate?.(row.targetDept, row.targetAgentId, row);
                      }}
                    >
                      {row.isLead ? (
                        <DepartmentSquircleIcon
                          id={row.targetDept || row.department || 'hq'}
                          size={20}
                          className="co-agent-tree__row-emblem"
                        />
                      ) : (
                        <span className="co-agent-tree__sub-indent" aria-hidden="true">
                          <span
                            className={`co-agent-tree__sub-branch ${
                              isEndOfSpecialistGroup ? 'is-last' : ''
                            }`}
                          />
                          <span className="co-agent-tree__badge">{row.initials}</span>
                        </span>
                      )}

                      <span className="co-agent-tree__label">
                        {row.cleanLabel || row.name}
                      </span>

                      {isRowLocked ? (
                        <span className="co-agent-tree__lock" aria-label="Locked" title="Build your company to unlock">
                          <svg
                            viewBox="0 0 16 16"
                            width="11.5"
                            height="11.5"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.9"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.5" />
                            <path d="M5.25 7.25V5a2.75 2.75 0 0 1 5.5 0v2.25" />
                          </svg>
                        </span>
                      ) : isActive ? (
                        <span className="co-agent-tree__check" aria-hidden="true">
                          <svg
                            viewBox="0 0 24 24"
                            width="12.5"
                            height="12.5"
                            stroke="currentColor"
                            strokeWidth="2.5"
                            fill="none"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        </span>
                      ) : row.roleHint ? (
                        <span className="co-agent-tree__hint">{row.roleHint}</span>
                      ) : null}
                    </button>

                    {isRoot && (
                      <div
                        className="co-agent-tree__divider"
                        role="separator"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
