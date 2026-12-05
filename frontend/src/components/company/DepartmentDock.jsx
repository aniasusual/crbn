import React, { useRef, useState, useCallback } from 'react';
import {
  motion,
  useMotionValue,
  useSpring,
  useTransform,
  AnimatePresence,
  useReducedMotion,
} from 'framer-motion';
import './DepartmentDock.css';

/* ==========================================================================
   Canonical Department Registry (1 Parent HQ + 6 Child Departments)
   ========================================================================== */

export const DEPARTMENT_DOCK_ITEMS = [
  {
    id: 'hq',
    label: 'Executive HQ',
    shortLabel: 'HQ',
    leadName: 'Chief of Staff',
    leadRole: 'Executive & Company Coordinator',
    mentionHandle: '@HQ',
    isParent: true,
    dividerAfter: true,
    candidateAgentIds: ['ops', 'cos'],
    defaultAgent: {
      id: 'ops',
      name: 'Chief of Staff',
      role: 'Executive & Company Coordinator',
      category: 'Operations',
      initials: 'COS',
      color: '#2563EB',
    },
    specialists: [
      { id: 'product', name: 'Product Lead', initials: 'PRD', role: 'Product & PRDs', templateKey: '' },
      { id: 'engineering', name: 'Engineering', initials: 'ENG', role: 'App & Codebase', isEngineering: true },
      { id: 'growth', name: 'Growth Lead', initials: 'GM', role: 'SEO, Intel & Ads', templateKey: 'seo-content-agent' },
      { id: 'sales', name: 'Sales Lead', initials: 'SO', role: 'Pipeline & Deals', templateKey: 'outbound-prospecting' },
      { id: 'support', name: 'Support Lead', initials: 'CS', role: 'Support & Triage', templateKey: 'support-reply-drafter' },
      { id: 'finance', name: 'Finance Lead', initials: 'FIN', role: 'Billing & Legal', templateKey: '' },
      { id: 'qa', name: 'QA & Security', initials: 'QA', role: 'Diffs, E2E & Security', templateKey: 'pr-reviewer' },
    ],
  },
  {
    id: 'engineering',
    label: 'Engineering',
    shortLabel: 'Engineering',
    leadName: 'Engineering Agent',
    leadRole: 'Live App Preview & Codebase',
    mentionHandle: '@Engineering',
    isEngineering: true,
    candidateAgentIds: ['engineering', 'lead-engineering', 'qa', 'changelog'],
    defaultAgent: {
      id: 'engineering',
      name: 'Engineering Agent',
      role: 'Full-Stack Coding & Live App Preview',
      category: 'Engineering',
      initials: 'ENG',
      color: '#0284C7',
      isEngineering: true,
    },
    specialists: [
      { id: 'qa', name: 'QA & Security', initials: 'QA', role: 'Diffs, E2E & Security' },
      { id: 'changelog', name: 'Release Manager', initials: 'RM', role: 'Release Notes & Docs' },
    ],
  },
  {
    id: 'product',
    label: 'Product & Design',
    shortLabel: 'Product',
    leadName: 'Product Lead',
    leadRole: 'PRDs, Roadmap & UI/UX Specs',
    mentionHandle: '@Product',
    candidateAgentIds: ['product', 'lead-product', 'ops'],
    defaultAgent: {
      id: 'product',
      name: 'Product, Research & PRD Lead',
      role: 'Product Strategy, Market Research & PRD Lead',
      category: 'Product',
      initials: 'PRD',
      color: '#9333EA',
    },
    specialists: [],
  },
  {
    id: 'growth',
    label: 'Growth & Launch',
    shortLabel: 'Growth',
    leadName: 'Growth Lead',
    leadRole: 'Campaigns, SEO & Social Launch',
    mentionHandle: '@Growth',
    candidateAgentIds: ['growth', 'lead-growth', 'copywriter', 'creative', 'ops'],
    defaultAgent: {
      id: 'growth',
      name: 'Growth, SEO & Ads Lead',
      role: 'Growth Strategy, SEO/GEO, Social Intel & Paid Ads Lead',
      category: 'Marketing',
      initials: 'GM',
      color: '#059669',
    },
    specialists: [
      { id: 'copywriter', name: 'Social & Copywriter', initials: 'CW', role: '8-Channel Posts & Email' },
      { id: 'creative', name: 'Creative Producer', initials: 'CR', role: 'Demo Videos & Ad Visuals' },
      { id: 'changelog', name: 'Release Manager', initials: 'RM', role: 'Release Notes & Docs' },
    ],
  },
  {
    id: 'sales',
    label: 'Sales & Pipeline',
    shortLabel: 'Sales',
    leadName: 'Sales Lead',
    leadRole: 'Prospecting, Outbound & Proposals',
    mentionHandle: '@Sales',
    candidateAgentIds: ['sales', 'lead-sales', 'ops'],
    defaultAgent: {
      id: 'sales',
      name: 'Sales, Prospecting & Proposals Lead',
      role: 'ICP Prospecting, Signal Outreach & Deal Desk Lead',
      category: 'Sales',
      initials: 'SO',
      color: '#EA580C',
    },
    specialists: [],
  },
  {
    id: 'support',
    label: 'Customer & Support',
    shortLabel: 'Support',
    leadName: 'Customer Lead',
    leadRole: 'Support Triage, Bug Packs & Retention',
    mentionHandle: '@Support',
    candidateAgentIds: ['support', 'lead-customer', 'ops'],
    defaultAgent: {
      id: 'support',
      name: 'Support & Bug Triage Lead',
      role: 'Technical Support & Deterministic Bug Triage Lead',
      category: 'Support',
      initials: 'CS',
      color: '#4F46E5',
    },
    specialists: [],
  },
  {
    id: 'finance',
    label: 'Finance & Ops',
    shortLabel: 'Finance',
    leadName: 'Finance & Ops Lead',
    leadRole: 'Unit Economics, Spend & Compliance',
    mentionHandle: '@Finance',
    candidateAgentIds: ['finance', 'lead-finance-ops', 'ops'],
    defaultAgent: {
      id: 'finance',
      name: 'Finance, Billing & Legal Ops Lead',
      role: 'Revenue Operations, Unit Economics & Legal Compliance Lead',
      category: 'Finance',
      initials: 'FIN',
      color: '#475569',
    },
    specialists: [],
  },
];

export function getDepartmentMeta(deptId) {
  return (
    DEPARTMENT_DOCK_ITEMS.find((item) => item.id === deptId) ||
    DEPARTMENT_DOCK_ITEMS[1]
  );
}

/* ==========================================================================
   Crafted Apple OS App Glyphs
   ========================================================================== */

function DepartmentGlyph({ id }) {
  switch (id) {
    case 'hq':
      // Mission Control / Executive Compass Star
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="8.5" strokeOpacity="0.85" />
          <polygon
            points="12 6.2 14.1 10.1 17.8 12 14.1 13.9 12 17.8 9.9 13.9 6.2 12 9.9 10.1"
            fill="currentColor"
            stroke="none"
          />
        </svg>
      );
    case 'engineering':
      // Xcode / Studio Build Craft
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="8 7 3.5 12 8 17" />
          <polyline points="16 7 20.5 12 16 17" />
          <line x1="13.5" y1="5.5" x2="10.5" y2="18.5" />
        </svg>
      );
    case 'product':
      // Freeform / Spatial Layers & Precision
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="12 3.5 20.5 8.2 12 12.9 3.5 8.2 12 3.5" fill="currentColor" fillOpacity="0.28" />
          <polyline points="3.5 12.6 12 17.3 20.5 12.6" />
          <polyline points="3.5 16.8 12 21.2 20.5 16.8" />
        </svg>
      );
    case 'growth':
      // Stocks / Momentum Launch Curve
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.15" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="4 16.5 9.5 11.2 13.5 14.2 20 7" />
          <polyline points="15 7 20 7 20 12" />
        </svg>
      );
    case 'sales':
      // Precision Radar / Target Deal Ring
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="12" cy="12" r="4.5" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'support':
      // Messages / Customer Care Bubble
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round">
          <path
            d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5c-1.3 0-2.5-.32-3.6-.9L4 19.5l1.45-4.3A7.46 7.46 0 0 1 4.5 11.5 7.5 7.5 0 0 1 12 4h.5A7.5 7.5 0 0 1 20 11.5z"
            fill="currentColor"
            fillOpacity="0.22"
          />
        </svg>
      );
    case 'finance':
    default:
      // Ledger / Vault Guardrails
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3.5" y="5.5" width="17" height="13" rx="3" fill="currentColor" fillOpacity="0.18" />
          <line x1="3.5" y1="10" x2="20.5" y2="10" />
          <circle cx="16" cy="14.2" r="1.3" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}

export function DepartmentSquircleIcon({ id, size = 32, className = '' }) {
  return (
    <div
      className={`dept-squircle dept-squircle--${id} ${className}`}
      style={size ? { width: size, height: size, flexShrink: 0 } : undefined}
    >
      <div className="dept-squircle__glyph">
        <DepartmentGlyph id={id} />
      </div>
    </div>
  );
}

/* ==========================================================================
   Spring-Magnified Vertical Dock Item
   ========================================================================== */

function DepartmentDockButton({
  item,
  isActive,
  status = {},
  mouseY,
  iconSize,
  maxScale,
  magneticDistance,
  reducedMotion,
  onSelect,
}) {
  const buttonRef = useRef(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);

  const distance = useTransform(mouseY, (val) => {
    if (!buttonRef.current) return magneticDistance + 1;
    const rect = buttonRef.current.getBoundingClientRect();
    return val - (rect.top + rect.height / 2);
  });

  const rawScale = useTransform(
    distance,
    [-magneticDistance, 0, magneticDistance],
    [1, maxScale, 1],
    { clamp: true }
  );

  const springCfg = { damping: 22, stiffness: 320, mass: 0.45 };
  const smoothScale = useSpring(rawScale, springCfg);
  const size = useTransform(smoothScale, (s) => s * iconSize);
  const rawLiftX = useTransform(smoothScale, (s) => (s - 1) * 7);
  const smoothLiftX = useSpring(rawLiftX, springCfg);

  const badgeCount = Number(status.badge || 0);
  const isRunning = Boolean(status.isRunning);
  const hasUnread = Boolean(status.hasUnread) && !isActive && badgeCount === 0 && !isRunning;

  return (
    <motion.button
      ref={buttonRef}
      type="button"
      className={`dept-dock-item ${isActive ? 'dept-dock-item--active' : ''}`}
      aria-label={item.label}
      aria-current={isActive ? 'page' : undefined}
      onClick={() => {
        setFocused(false);
        setHovered(false);
        onSelect(item.id);
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={(e) => {
        if (e.target.matches?.(':focus-visible')) setFocused(true);
      }}
      onBlur={() => setFocused(false)}
      style={{
        width: reducedMotion ? iconSize : size,
        height: reducedMotion ? iconSize : size,
        x: reducedMotion ? 0 : smoothLiftX,
      }}
      whileTap={reducedMotion ? undefined : { scale: 0.92 }}
    >
      {isActive && <span className="dept-dock-item__active-dot" />}

      <DepartmentSquircleIcon id={item.id} size={null} />

      {isRunning && (
        <span
          className="dept-dock-item__running-ring"
          title={`${item.leadName} is working`}
        />
      )}

      {badgeCount > 0 && (
        <span className="dept-dock-item__badge">
          {badgeCount > 99 ? '99+' : badgeCount}
        </span>
      )}

      {hasUnread && <span className="dept-dock-item__unread-dot" />}

      <AnimatePresence initial={false}>
        {(hovered || focused) && (
          <div className="dept-dock-tooltip-wrap">
            <motion.div
              role="tooltip"
              initial={reducedMotion ? false : { opacity: 0, x: -4, scale: 0.96 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: -3, scale: 0.96 }}
              transition={{ duration: 0.12, ease: 'easeOut' }}
              className="dept-dock-tooltip"
            >
              <span className="dept-dock-tooltip__title">{item.label}</span>
              <span className="dept-dock-tooltip__sub">
                {item.id === 'engineering'
                  ? 'Live App Preview & Code'
                  : `${item.leadName} (${item.mentionHandle})`}
              </span>
              <span className="dept-dock-tooltip__arrow" />
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </motion.button>
  );
}

/* ==========================================================================
   Main Vertical Apple OS Department Dock
   ========================================================================== */

export default function DepartmentDock({
  activeDepartment = 'engineering',
  onSelectDepartment,
  departmentStates = {},
  iconSize = 38,
  maxScale = 1.26,
  magneticDistance = 115,
}) {
  const mouseY = useMotionValue(Infinity);
  const reducedMotion = useReducedMotion() ?? false;

  const handleMouseMove = useCallback(
    (e) => {
      mouseY.set(e.clientY);
    },
    [mouseY]
  );

  const handleMouseLeave = useCallback(() => {
    mouseY.set(Infinity);
  }, [mouseY]);

  return (
    <nav className="dept-dock-rail" aria-label="Company Departments">
      <div
        className="dept-dock"
        onMouseMove={reducedMotion ? undefined : handleMouseMove}
        onMouseLeave={handleMouseLeave}
      >
        {DEPARTMENT_DOCK_ITEMS.map((item) => (
          <React.Fragment key={item.id}>
            <DepartmentDockButton
              item={item}
              isActive={activeDepartment === item.id}
              status={departmentStates[item.id]}
              mouseY={mouseY}
              iconSize={iconSize}
              maxScale={maxScale}
              magneticDistance={magneticDistance}
              reducedMotion={reducedMotion}
              onSelect={onSelectDepartment}
            />
            {item.dividerAfter && (
              <div className="dept-dock__divider" role="separator" aria-hidden="true" />
            )}
          </React.Fragment>
        ))}
      </div>
    </nav>
  );
}
