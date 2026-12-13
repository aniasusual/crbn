import React, { useRef, useState, useCallback, useId, useEffect } from 'react';
import { createPortal } from 'react-dom';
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
   Apple macOS Sonoma / Sequoia Multi-Layered Squircle App Icons (64x64)
   Continuous-Curvature Superellipse + Dimensional Lighting & Materials
   ========================================================================== */

const SQUIRCLE_PATH =
  'M 20 2 H 44 C 55.8 2 62 8.2 62 20 V 44 C 62 55.8 55.8 62 44 62 H 20 C 8.2 62 2 55.8 2 44 V 20 C 2 8.2 8.2 2 20 2 Z';

const COMPASS_TICKS = Array.from({ length: 24 }, (_, i) => {
  const deg = i * 15;
  const rad = (deg * Math.PI) / 180;
  const isCardinal = i % 6 === 0;
  const isMajor = i % 2 === 0;
  const rOuter = 21.6;
  const rInner = isCardinal ? 17.2 : isMajor ? 18.6 : 19.8;
  return {
    x1: (32 + rInner * Math.sin(rad)).toFixed(2),
    y1: (32 - rInner * Math.cos(rad)).toFixed(2),
    x2: (32 + rOuter * Math.sin(rad)).toFixed(2),
    y2: (32 - rOuter * Math.cos(rad)).toFixed(2),
    opacity: isCardinal ? 0.95 : isMajor ? 0.68 : 0.36,
    width: isCardinal ? 1.45 : 1,
  };
});

function AppleDepartmentIcon({ id }) {
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');

  switch (id) {
    case 'hq':
      // macOS Safari-inspired Precision Executive Compass
      return (
        <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <clipPath id={`${uid}-clip`}>
              <path d={SQUIRCLE_PATH} />
            </clipPath>
            <linearGradient id={`${uid}-case`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="55%" stopColor="#EEF2F7" />
              <stop offset="100%" stopColor="#CFD8E5" />
            </linearGradient>
            <radialGradient id={`${uid}-dial`} cx="32" cy="18" r="34" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#38B6FF" />
              <stop offset="52%" stopColor="#1668EB" />
              <stop offset="100%" stopColor="#0A3994" />
            </radialGradient>
            <linearGradient id={`${uid}-rim`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="rgba(255,255,255,0.85)" />
              <stop offset="100%" stopColor="rgba(15,23,42,0.18)" />
            </linearGradient>
          </defs>
          <g clipPath={`url(#${uid}-clip)`}>
            <path d={SQUIRCLE_PATH} fill={`url(#${uid}-case)`} />
            <circle cx="32" cy="32.6" r="25" fill="rgba(15,23,42,0.14)" />
            <circle cx="32" cy="32" r="24.4" fill={`url(#${uid}-dial)`} />
            <circle cx="32" cy="32" r="23.8" stroke="rgba(4,18,58,0.32)" strokeWidth="1.2" />
            {COMPASS_TICKS.map((t, idx) => (
              <line
                key={idx}
                x1={t.x1}
                y1={t.y1}
                x2={t.x2}
                y2={t.y2}
                stroke="#FFFFFF"
                strokeOpacity={t.opacity}
                strokeWidth={t.width}
                strokeLinecap="round"
              />
            ))}
            {/* Cast needle shadow */}
            <g transform="translate(0, 2.2) rotate(45 32 32)">
              <polygon points="32,11.5 36.4,32 32,52.5 27.6,32" fill="rgba(3,14,46,0.38)" />
            </g>
            {/* 3D Split-Faceted Needle */}
            <g transform="rotate(45 32 32)">
              <polygon points="32,11 27.6,32 32,32" fill="#FF6B5E" />
              <polygon points="32,11 36.4,32 32,32" fill="#DC2626" />
              <polygon points="32,53 27.6,32 32,32" fill="#FFFFFF" />
              <polygon points="32,53 36.4,32 32,32" fill="#CBD5E1" />
            </g>
            <circle cx="32" cy="32" r="2.7" fill="#F8FAFC" />
            <circle cx="32" cy="32" r="1.1" fill="#64748B" />
          </g>
          <path d={SQUIRCLE_PATH} stroke={`url(#${uid}-rim)`} strokeWidth="1.1" />
        </svg>
      );

    case 'engineering':
      // macOS Terminal.app — Anodized Silver Bezel & Glossy Obsidian Screen
      return (
        <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <clipPath id={`${uid}-clip`}>
              <path d={SQUIRCLE_PATH} />
            </clipPath>
            <linearGradient id={`${uid}-bezel`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F8FAFC" />
              <stop offset="48%" stopColor="#D1D8E2" />
              <stop offset="100%" stopColor="#9AA4B2" />
            </linearGradient>
            <linearGradient id={`${uid}-screen`} x1="32" y1="7" x2="32" y2="57" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#2C313A" />
              <stop offset="45%" stopColor="#1B1F26" />
              <stop offset="100%" stopColor="#0F1216" />
            </linearGradient>
            <linearGradient id={`${uid}-prompt`} x1="16" y1="18" x2="16" y2="35" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="100%" stopColor="#D6DEE8" />
            </linearGradient>
            <linearGradient id={`${uid}-rim`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="rgba(255,255,255,0.9)" />
              <stop offset="100%" stopColor="rgba(15,23,42,0.28)" />
            </linearGradient>
          </defs>
          <g clipPath={`url(#${uid}-clip)`}>
            <path d={SQUIRCLE_PATH} fill={`url(#${uid}-bezel)`} />
            <rect x="6" y="6" width="52" height="52" rx="13.5" fill="#0B0D11" />
            <rect x="7" y="7" width="50" height="50" rx="12.5" fill={`url(#${uid}-screen)`} />
            <path
              d="M 7 19.5 C 7 11.5 11.5 7 19.5 7 H 48 L 24 57 H 19.5 C 11.5 57 7 52.5 7 44.5 Z"
              fill="rgba(255,255,255,0.048)"
            />
            {/* Prompt shadow */}
            <g transform="translate(0, 1.6)" opacity="0.45">
              <path d="M 16.5 19.5 L 26 26 L 16.5 32.5" stroke="#000000" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M 29.5 34 H 40.5" stroke="#000000" strokeWidth="4.2" strokeLinecap="round" />
            </g>
            {/* Prompt */}
            <path d="M 16.5 19.5 L 26 26 L 16.5 32.5" stroke={`url(#${uid}-prompt)`} strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M 29.5 34 H 40.5" stroke={`url(#${uid}-prompt)`} strokeWidth="4.2" strokeLinecap="round" />
          </g>
          <path d={SQUIRCLE_PATH} stroke={`url(#${uid}-rim)`} strokeWidth="1.1" />
        </svg>
      );

    case 'product':
      // macOS Design Studio — Porcelain Drafting Canvas & Layered macOS Window
      return (
        <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <clipPath id={`${uid}-clip`}>
              <path d={SQUIRCLE_PATH} />
            </clipPath>
            <linearGradient id={`${uid}-canvas`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="100%" stopColor="#E4E9F2" />
            </linearGradient>
            <linearGradient id={`${uid}-backcard`} x1="12" y1="13" x2="40" y2="41" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#A855F7" />
              <stop offset="100%" stopColor="#5B21B6" />
            </linearGradient>
            <linearGradient id={`${uid}-hero`} x1="19" y1="27" x2="48" y2="37" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#38BDF8" />
              <stop offset="100%" stopColor="#0284C7" />
            </linearGradient>
            <linearGradient id={`${uid}-rim`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="rgba(255,255,255,0.9)" />
              <stop offset="100%" stopColor="rgba(15,23,42,0.16)" />
            </linearGradient>
          </defs>
          <g clipPath={`url(#${uid}-clip)`}>
            <path d={SQUIRCLE_PATH} fill={`url(#${uid}-canvas)`} />
            {/* Subtle Studio Drafting Grid */}
            <line x1="18" y1="2" x2="18" y2="62" stroke="#94A3B8" strokeOpacity="0.18" strokeWidth="0.8" />
            <line x1="32" y1="2" x2="32" y2="62" stroke="#94A3B8" strokeOpacity="0.18" strokeWidth="0.8" />
            <line x1="46" y1="2" x2="46" y2="62" stroke="#94A3B8" strokeOpacity="0.18" strokeWidth="0.8" />
            <line x1="2" y1="18" x2="62" y2="18" stroke="#94A3B8" strokeOpacity="0.18" strokeWidth="0.8" />
            <line x1="2" y1="32" x2="62" y2="32" stroke="#94A3B8" strokeOpacity="0.18" strokeWidth="0.8" />
            <line x1="2" y1="46" x2="62" y2="46" stroke="#94A3B8" strokeOpacity="0.18" strokeWidth="0.8" />
            {/* Back Amethyst Layer */}
            <g transform="rotate(-8 28 28)">
              <rect x="11" y="13" width="31" height="25" rx="5.5" fill={`url(#${uid}-backcard)`} />
              <rect x="11.4" y="13.4" width="30.2" height="24.2" rx="5.1" stroke="rgba(255,255,255,0.35)" strokeWidth="0.8" />
            </g>
            {/* Front macOS Interface Window */}
            <g transform="rotate(3 35 35)">
              <rect x="16" y="21.5" width="36.5" height="29" rx="6" fill="rgba(15,23,42,0.18)" />
              <rect x="16" y="19" width="36.5" height="29" rx="6" fill="#FFFFFF" stroke="rgba(148,163,184,0.45)" strokeWidth="0.8" />
              <circle cx="21" cy="23" r="1.4" fill="#FF5F57" />
              <circle cx="25.2" cy="23" r="1.4" fill="#FEBC2E" />
              <circle cx="29.4" cy="23" r="1.4" fill="#28C840" />
              <rect x="19.5" y="27" width="29.5" height="9.2" rx="2.6" fill={`url(#${uid}-hero)`} />
              <rect x="19.5" y="38.6" width="13.5" height="5.8" rx="1.8" fill="#CBD5E1" />
              <rect x="35.5" y="38.6" width="13.5" height="5.8" rx="1.8" fill="#E2E8F0" />
            </g>
          </g>
          <path d={SQUIRCLE_PATH} stroke={`url(#${uid}-rim)`} strokeWidth="1.1" />
        </svg>
      );

    case 'growth':
      // macOS Stocks.app — Graphite Terminal, Luminous Surge Line & Area Glow
      return (
        <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <clipPath id={`${uid}-clip`}>
              <path d={SQUIRCLE_PATH} />
            </clipPath>
            <linearGradient id={`${uid}-bg`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#262C36" />
              <stop offset="55%" stopColor="#171C23" />
              <stop offset="100%" stopColor="#0E1116" />
            </linearGradient>
            <linearGradient id={`${uid}-area`} x1="32" y1="16" x2="32" y2="58" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="rgba(56,189,248,0.52)" />
              <stop offset="62%" stopColor="rgba(52,211,153,0.16)" />
              <stop offset="100%" stopColor="rgba(52,211,153,0)" />
            </linearGradient>
            <linearGradient id={`${uid}-line`} x1="6" y1="46" x2="57" y2="17" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#38BDF8" />
              <stop offset="100%" stopColor="#34D399" />
            </linearGradient>
            <linearGradient id={`${uid}-rim`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="rgba(255,255,255,0.32)" />
              <stop offset="100%" stopColor="rgba(0,0,0,0.45)" />
            </linearGradient>
          </defs>
          <g clipPath={`url(#${uid}-clip)`}>
            <path d={SQUIRCLE_PATH} fill={`url(#${uid}-bg)`} />
            <line x1="16" y1="4" x2="16" y2="60" stroke="rgba(255,255,255,0.065)" strokeWidth="1" />
            <line x1="27" y1="4" x2="27" y2="60" stroke="rgba(255,255,255,0.065)" strokeWidth="1" />
            <line x1="38" y1="4" x2="38" y2="60" stroke="rgba(255,255,255,0.065)" strokeWidth="1" />
            <line x1="49" y1="4" x2="49" y2="60" stroke="rgba(255,255,255,0.065)" strokeWidth="1" />
            <path
              d="M 5 46.5 L 16 39.5 L 25.5 43 L 36.5 28.5 L 45 32 L 56.5 17.5 L 56.5 62 L 5 62 Z"
              fill={`url(#${uid}-area)`}
            />
            <line x1="56.5" y1="17.5" x2="56.5" y2="60" stroke="#34D399" strokeOpacity="0.36" strokeWidth="1.1" />
            <path
              d="M 5 46.5 L 16 39.5 L 25.5 43 L 36.5 28.5 L 45 32 L 56.5 17.5"
              stroke={`url(#${uid}-line)`}
              strokeWidth="3.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="56.5" cy="17.5" r="4.6" fill="rgba(52,211,153,0.28)" />
            <circle cx="56.5" cy="17.5" r="2.3" fill="#FFFFFF" />
          </g>
          <path d={SQUIRCLE_PATH} stroke={`url(#${uid}-rim)`} strokeWidth="1.1" />
        </svg>
      );

    case 'sales':
      // macOS Big Sur Tactile Saddle-Cognac Leather Briefcase on Warm Ivory Tile
      return (
        <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <clipPath id={`${uid}-clip`}>
              <path d={SQUIRCLE_PATH} />
            </clipPath>
            <linearGradient id={`${uid}-tile`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFDF9" />
              <stop offset="100%" stopColor="#E6DFD1" />
            </linearGradient>
            <linearGradient id={`${uid}-body`} x1="32" y1="18" x2="32" y2="50" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#D97706" />
              <stop offset="100%" stopColor="#853A0E" />
            </linearGradient>
            <linearGradient id={`${uid}-flap`} x1="32" y1="17" x2="32" y2="34" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F59E0B" />
              <stop offset="100%" stopColor="#B45309" />
            </linearGradient>
            <linearGradient id={`${uid}-clasp`} x1="32" y1="29" x2="32" y2="38" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="55%" stopColor="#E2E8F0" />
              <stop offset="100%" stopColor="#94A3B8" />
            </linearGradient>
            <linearGradient id={`${uid}-rim`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="rgba(255,255,255,0.92)" />
              <stop offset="100%" stopColor="rgba(68,40,16,0.18)" />
            </linearGradient>
          </defs>
          <g clipPath={`url(#${uid}-clip)`}>
            <path d={SQUIRCLE_PATH} fill={`url(#${uid}-tile)`} />
            {/* Ambient floor shadow */}
            <ellipse cx="32" cy="51.2" rx="19.5" ry="2.8" fill="rgba(82,40,12,0.22)" />
            {/* Sculpted Leather Handle */}
            <path
              d="M 24.5 18.5 V 14.2 C 24.5 11.7 26.4 10 28.8 10 H 35.2 C 37.6 10 39.5 11.7 39.5 14.2 V 18.5"
              stroke="#78350F"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            {/* Briefcase Lower Compartment */}
            <rect x="10.5" y="17.5" width="43" height="32" rx="7" fill={`url(#${uid}-body)`} />
            {/* Flap cast shadow */}
            <path
              d="M 10.5 31 C 20 34.8 44 34.8 53.5 31 V 33.5 C 44 37.2 20 37.2 10.5 33.5 Z"
              fill="rgba(45,16,4,0.34)"
            />
            {/* Sculpted Top Leather Flap */}
            <path
              d="M 10.5 24.5 C 10.5 20.6 13.6 17.5 17.5 17.5 H 46.5 C 50.4 17.5 53.5 20.6 53.5 24.5 V 30.2 C 44 34 20 34 10.5 30.2 Z"
              fill={`url(#${uid}-flap)`}
            />
            <path
              d="M 11.2 24.5 C 11.2 21 14 18.2 17.5 18.2 H 46.5 C 50 18.2 52.8 21 52.8 24.5"
              stroke="rgba(255,243,224,0.45)"
              strokeWidth="0.9"
            />
            {/* 3D Brushed Chrome Clasp */}
            <rect x="28.5" y="29" width="7" height="8.5" rx="2" fill="rgba(45,16,4,0.3)" transform="translate(0, 1)" />
            <rect x="28.5" y="28.5" width="7" height="8.5" rx="2" fill={`url(#${uid}-clasp)`} />
            <rect x="30.6" y="31.5" width="2.8" height="3" rx="0.9" fill="#64748B" />
          </g>
          <path d={SQUIRCLE_PATH} stroke={`url(#${uid}-rim)`} strokeWidth="1.1" />
        </svg>
      );

    case 'support':
      // macOS Messages / Concierge — Deep Indigo Enamel & 3D Pillow-Shaded Bubbles
      return (
        <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <clipPath id={`${uid}-clip`}>
              <path d={SQUIRCLE_PATH} />
            </clipPath>
            <linearGradient id={`${uid}-bg`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#7280FF" />
              <stop offset="52%" stopColor="#4A54E6" />
              <stop offset="100%" stopColor="#2B329C" />
            </linearGradient>
            <linearGradient id={`${uid}-bubble`} x1="27" y1="18" x2="27" y2="47" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="68%" stopColor="#EEF3FF" />
              <stop offset="100%" stopColor="#CAD6F5" />
            </linearGradient>
            <linearGradient id={`${uid}-rim`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="rgba(255,255,255,0.48)" />
              <stop offset="100%" stopColor="rgba(12,15,58,0.34)" />
            </linearGradient>
          </defs>
          <g clipPath={`url(#${uid}-clip)`}>
            <path d={SQUIRCLE_PATH} fill={`url(#${uid}-bg)`} />
            {/* Back Frosted Companion Bubble */}
            <path
              d="M 27 14 H 44 C 49.2 14 53.5 18 53.5 23 C 53.5 26 52 28.7 49.5 30.4 L 51.2 35 L 45.8 32.5 C 45.2 32.6 44.6 32.7 44 32.7 H 27 C 21.8 32.7 17.5 28.6 17.5 23.3 C 17.5 18.1 21.8 14 27 14 Z"
              fill="rgba(255,255,255,0.28)"
              stroke="rgba(255,255,255,0.36)"
              strokeWidth="0.8"
            />
            {/* Front 3D Porcelain Bubble Shadow */}
            <path
              d="M 27.5 20.5 C 18.4 20.5 11 26.6 11 34.2 C 11 37.9 12.8 41.2 15.7 43.7 L 13.2 49.5 L 20.5 46.7 C 22.7 47.4 25.1 47.9 27.5 47.9 C 36.6 47.9 44 41.8 44 34.2 C 44 26.6 36.6 20.5 27.5 20.5 Z"
              fill="rgba(14,18,72,0.34)"
              transform="translate(0, 2.4)"
            />
            {/* Front 3D Porcelain Bubble */}
            <path
              d="M 27.5 20.5 C 18.4 20.5 11 26.6 11 34.2 C 11 37.9 12.8 41.2 15.7 43.7 L 13.2 49.5 L 20.5 46.7 C 22.7 47.4 25.1 47.9 27.5 47.9 C 36.6 47.9 44 41.8 44 34.2 C 44 26.6 36.6 20.5 27.5 20.5 Z"
              fill={`url(#${uid}-bubble)`}
            />
            <circle cx="21.5" cy="34.2" r="2" fill="#4A54E6" fillOpacity="0.78" />
            <circle cx="27.5" cy="34.2" r="2" fill="#4A54E6" fillOpacity="0.78" />
            <circle cx="33.5" cy="34.2" r="2" fill="#4A54E6" fillOpacity="0.78" />
          </g>
          <path d={SQUIRCLE_PATH} stroke={`url(#${uid}-rim)`} strokeWidth="1.1" />
        </svg>
      );

    case 'finance':
    default:
      // macOS Wallet.app — Stacked Cards in Sculpted Thumb-Notch Pocket
      return (
        <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <defs>
            <clipPath id={`${uid}-clip`}>
              <path d={SQUIRCLE_PATH} />
            </clipPath>
            <linearGradient id={`${uid}-chassis`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#2D3139" />
              <stop offset="100%" stopColor="#16181D" />
            </linearGradient>
            <linearGradient id={`${uid}-pocket`} x1="32" y1="28" x2="32" y2="54" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F5F2EB" />
              <stop offset="100%" stopColor="#D3CDC0" />
            </linearGradient>
            <linearGradient id={`${uid}-rim`} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="rgba(255,255,255,0.34)" />
              <stop offset="100%" stopColor="rgba(0,0,0,0.45)" />
            </linearGradient>
          </defs>
          <g clipPath={`url(#${uid}-clip)`}>
            <path d={SQUIRCLE_PATH} fill={`url(#${uid}-chassis)`} />
            {/* Wallet Back Liner */}
            <rect x="8.5" y="10" width="47" height="44" rx="9.5" fill="#CFC9BC" />
            <rect x="10.5" y="11.5" width="43" height="26" rx="7" fill="#23262D" />
            {/* Stacked Anodized Cards */}
            <rect x="12.5" y="13" width="39" height="18" rx="4.5" fill="#2563EB" />
            <rect x="12.5" y="18" width="39" height="18" rx="4.5" fill="#16A34A" />
            <rect x="12.5" y="23" width="39" height="18" rx="4.5" fill="#EA580C" />
            <line x1="16" y1="26.5" x2="26" y2="26.5" stroke="rgba(255,255,255,0.55)" strokeWidth="1.6" strokeLinecap="round" />
            {/* Pocket Lip Cast Shadow */}
            <path
              d="M 8.5 27.8 H 22.5 C 25.5 27.8 27.2 32.8 32 32.8 C 36.8 32.8 38.5 27.8 41.5 27.8 H 55.5 V 32 H 8.5 Z"
              fill="rgba(0,0,0,0.28)"
            />
            {/* Sculpted Thumb-Notched Front Wallet Pocket */}
            <path
              d="M 8.5 29 H 22.5 C 25.5 29 27.2 34 32 34 C 36.8 34 38.5 29 41.5 29 H 55.5 V 44.5 C 55.5 49.7 51.2 54 46 54 H 18 C 12.8 54 8.5 49.7 8.5 44.5 Z"
              fill={`url(#${uid}-pocket)`}
            />
            <path
              d="M 9.2 29.4 H 22.5 C 25.5 29.4 27.2 34.4 32 34.4 C 36.8 34.4 38.5 29.4 41.5 29.4 H 54.8"
              stroke="rgba(255,255,255,0.75)"
              strokeWidth="0.9"
            />
          </g>
          <path d={SQUIRCLE_PATH} stroke={`url(#${uid}-rim)`} strokeWidth="1.1" />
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
      <AppleDepartmentIcon id={id} />
    </div>
  );
}

/* ==========================================================================
   Spring-Magnified macOS Sonoma Dock Item
   ========================================================================== */

const LOCKED_DEPT_DESCRIPTIONS = {
  hq: 'Coordinates all 6 departments and executes goals from your codebase.',
  product: 'Market research, conversion audits, and implementation-ready specs.',
  growth: 'Buyer discovery, real-UI demo videos, and multi-channel launch kits.',
  sales: 'ICP lead discovery, account enrichment, and personalized outreach.',
  support: 'Code-verified customer triage and reproducible bug escalations.',
  finance: 'Unit economics, daily spend guardrails, billing, and compliance.',
};

const LockBadgeIcon = () => (
  <svg
    viewBox="0 0 16 16"
    width="8.5"
    height="8.5"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.6" />
    <path d="M5.25 7.25V5a2.75 2.75 0 0 1 5.5 0v2.25" />
  </svg>
);

function DepartmentDockButton({
  item,
  isActive,
  isLocked = false,
  isPopupOpen = false,
  status = {},
  mouseY,
  iconSize,
  maxScale,
  magneticDistance,
  reducedMotion,
  onSelect,
  onOpenLockedPopup,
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

  const springCfg = { damping: 23, stiffness: 330, mass: 0.45 };
  const smoothScale = useSpring(rawScale, springCfg);
  const size = useTransform(smoothScale, (s) => s * iconSize);
  const rawLiftX = useTransform(smoothScale, (s) => (s - 1) * 5);
  const smoothLiftX = useSpring(rawLiftX, springCfg);

  const badgeCount = isLocked ? 0 : Number(status.badge || 0);
  const isRunning = !isLocked && Boolean(status.isRunning);
  const hasUnread = !isLocked && Boolean(status.hasUnread) && !isActive && badgeCount === 0 && !isRunning;

  return (
    <motion.button
      ref={buttonRef}
      type="button"
      className={`dept-dock-item ${isActive ? 'dept-dock-item--active' : ''} ${
        isLocked ? 'dept-dock-item--locked' : ''
      }`}
      aria-label={isLocked ? `${item.label} (Locked)` : item.label}
      aria-current={isActive ? 'page' : undefined}
      aria-expanded={isLocked ? isPopupOpen : undefined}
      onClick={() => {
        setFocused(false);
        setHovered(false);
        if (isLocked) {
          const rect = buttonRef.current?.getBoundingClientRect();
          onOpenLockedPopup?.(item, rect || null);
          return;
        }
        onSelect?.(item.id);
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

      {isLocked && (
        <span className="dept-dock-item__lock-badge" aria-hidden="true">
          <LockBadgeIcon />
        </span>
      )}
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
        {(hovered || focused) && !isPopupOpen && (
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
                {isLocked
                  ? 'Locked · Click to preview & unlock'
                  : item.id === 'engineering'
                  ? 'Engineering Chat & Live Preview'
                  : item.id === 'hq'
                  ? 'Chief of Staff & Company Board'
                  : item.leadRole}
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
   Vertical Apple OS Department Dock
   ========================================================================== */

export default function DepartmentDock({
  activeDepartment = 'engineering',
  onSelectDepartment,
  departmentStates = {},
  isCompanyLocked = false,
  isAgentRunning = false,
  onOpenCompanyOnboarding = null,
  iconSize = 38,
  maxScale = 1.24,
  magneticDistance = 110,
}) {
  const mouseY = useMotionValue(Infinity);
  const reducedMotion = useReducedMotion() ?? false;
  const [lockedPopup, setLockedPopup] = useState(null);
  const popupRef = useRef(null);

  useEffect(() => {
    if (!isCompanyLocked) {
      setLockedPopup(null);
    }
  }, [isCompanyLocked]);

  useEffect(() => {
    if (!lockedPopup) return undefined;
    const onPointerDown = (e) => {
      if (popupRef.current && !popupRef.current.contains(e.target)) {
        setLockedPopup(null);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setLockedPopup(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [lockedPopup]);

  const handleOpenLockedPopup = useCallback((item, rect) => {
    setLockedPopup((prev) => {
      if (prev?.item?.id === item.id) return null;
      const popHeight = 196;
      const rawTop = rect ? rect.top + rect.height / 2 - popHeight / 2 : 140;
      const clampedTop = Math.max(
        12,
        Math.min(rawTop, (typeof window !== 'undefined' ? window.innerHeight : 800) - popHeight - 12)
      );
      const left = rect ? rect.right + 14 : 76;
      return { item, top: clampedTop, left };
    });
  }, []);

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
    <>
      <nav className="dept-dock-rail" aria-label="Company Departments">
        <div
          className="dept-dock"
          onMouseMove={reducedMotion ? undefined : handleMouseMove}
          onMouseLeave={handleMouseLeave}
        >
          {DEPARTMENT_DOCK_ITEMS.map((item) => {
            const itemLocked = Boolean(isCompanyLocked && !item.isEngineering);
            return (
              <React.Fragment key={item.id}>
                <DepartmentDockButton
                  item={item}
                  isActive={!itemLocked && activeDepartment === item.id}
                  isLocked={itemLocked}
                  isPopupOpen={lockedPopup?.item?.id === item.id}
                  status={departmentStates[item.id]}
                  mouseY={mouseY}
                  iconSize={iconSize}
                  maxScale={maxScale}
                  magneticDistance={magneticDistance}
                  reducedMotion={reducedMotion}
                  onSelect={onSelectDepartment}
                  onOpenLockedPopup={handleOpenLockedPopup}
                />
                {item.dividerAfter && (
                  <div className="dept-dock__divider" role="separator" aria-hidden="true" />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </nav>

      {lockedPopup && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popupRef}
              className="dept-lock-pop"
              style={{ top: `${lockedPopup.top}px`, left: `${lockedPopup.left}px` }}
              role="dialog"
              aria-label={`${lockedPopup.item.label} preview`}
            >
              <div className="dept-lock-pop__head">
                <DepartmentSquircleIcon id={lockedPopup.item.id} size={30} />
                <div className="dept-lock-pop__titles">
                  <div className="dept-lock-pop__title-row">
                    <span className="dept-lock-pop__title">{lockedPopup.item.label}</span>
                    <span className="dept-lock-pop__pill">
                      <LockBadgeIcon />
                      <span>Locked</span>
                    </span>
                  </div>
                  <span className="dept-lock-pop__lead">{lockedPopup.item.leadName}</span>
                </div>
              </div>
              <p className="dept-lock-pop__desc">
                {LOCKED_DEPT_DESCRIPTIONS[lockedPopup.item.id] || lockedPopup.item.leadRole}
              </p>
              <div className="dept-lock-pop__footer">
                <button
                  type="button"
                  className="dept-lock-pop__cta"
                  disabled={Boolean(isAgentRunning)}
                  title={
                    isAgentRunning
                      ? 'Wait for the current build step to finish'
                      : 'Unlock Executive HQ & all 6 departments'
                  }
                  onClick={() => {
                    const deptId = lockedPopup.item.id;
                    setLockedPopup(null);
                    onOpenCompanyOnboarding?.(deptId);
                  }}
                >
                  Build Your Company
                </button>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
