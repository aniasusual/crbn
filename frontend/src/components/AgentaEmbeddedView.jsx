import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import './AgentaEmbeddedView.css';
import './company/chat/AgentaChat.css';
import { API_BASE_URL } from '../config';
import { getAgentaSessionHeaders } from '../lib/agenta-session';
import {
  agentaSessionsApi,
  generateId,
} from '../lib/agenta-chat-transport';
import {
  isAgentaSessionFresh,
  markAgentaSessionFresh,
  useAgentaConversation,
} from '../hooks/useAgentaConversation';
import AgentSpecPanel from './company/AgentSpecPanel';
import ReasoningEffortSelector from './ReasoningEffortSelector';
import {
  selectSubagentTools,
  resolveAgentBySlug,
} from './company/AgentaSubagentsSection';
import {
  upsertGatewayConnection,
  DEFAULT_INTEGRATION_PERMISSIONS,
} from './company/AgentaIntegrationsSection';
import BlackboardPanel from './BlackboardPanel';
import AgentaTurnRow from './company/chat/AgentaTurnRow';
import {
  AgentaApprovalDock,
  AgentaConnectionDock,
  AgentaElicitationDock,
  AgentaLocalModelNotice,
  AgentaModelSetupBanner,
  AgentaQueuedMessagesDock,
  AgentaSecretDock,
  AgentaSendRefusalBanner,
} from './company/chat/AgentaInteractionDocks';

/* ==========================================================================
   Baseline Company Roster (3-Tier Autonomous Organization)
   ========================================================================== */

const DEFAULT_COMPANY_AGENTS = [
  // Tier 1 — Executive
  {
    id: 'ops',
    name: 'Chief of Staff',
    role: 'Executive & Company Coordinator',
    category: 'Operations',
    tier: 1,
    parentId: null,
    metric: 'OKRs & Cross-Department Velocity',
    initials: 'COS',
    color: '#2563EB',
    status: 'online',
    title: 'Tier 1 · Executive Orchestrator',
    description:
      'Tracks company milestones, aggregates updates across all departments, and compiles executive briefs.',
    capabilities: ['Workspace Files', 'Blackboard DAG', 'Executive Briefing'],
    starterPrompts: [
      'Summarize current company status and upcoming milestones',
      "Compile this week's executive brief from recent progress",
      'Coordinate next steps between marketing, sales, and engineering',
    ],
  },

  // Tier 2 — Department Leads (6)
  {
    id: 'lead-product',
    name: 'Product Lead',
    role: 'Product Strategy, Specs & Design Lead',
    category: 'Product',
    tier: 2,
    parentId: 'ops',
    metric: 'Activation & Cohort Retention',
    initials: 'PLD',
    color: '#9333EA',
    status: 'online',
    title: 'Tier 2 · Department Lead',
    description:
      'Owns product roadmap, user research synthesis, PRD quality, and UI/UX design verification.',
    capabilities: ['Roadmap DAG', 'PRD Sign-Off', 'UX Review'],
    starterPrompts: [
      'Prioritize our next product milestone based on user value',
      'Coordinate a PRD and UI review across Product specialists',
      'Define activation metrics for our core onboarding flow',
    ],
  },
  {
    id: 'lead-engineering',
    name: 'Engineering Lead',
    role: 'Architecture, Ship Velocity & Quality Lead',
    category: 'Engineering',
    tier: 2,
    parentId: 'ops',
    metric: 'Ship Velocity, Uptime & Defect Rate',
    initials: 'ELD',
    color: '#EA580C',
    status: 'online',
    title: 'Tier 2 · Department Lead',
    description:
      'Orchestrates coding sprints, code reviews, E2E QA verification, security audits, and release cuts.',
    capabilities: ['Architecture', 'Sprint Triage', 'Release Gate'],
    starterPrompts: [
      'Break down our next feature into engineering & QA tasks',
      'Audit current build health and open technical debt',
      'Prepare a release readiness check across Engineering',
    ],
  },
  {
    id: 'lead-growth',
    name: 'Growth Lead',
    role: 'Acquisition, Content & Launch Orchestrator',
    category: 'Marketing',
    tier: 2,
    parentId: 'ops',
    metric: 'Qualified Traffic & Signups',
    initials: 'GRL',
    color: '#059669',
    status: 'online',
    title: 'Tier 2 · Department Lead',
    description:
      'Leads organic SEO, social launch campaigns, lifecycle email sequences, and conversion optimization.',
    capabilities: ['Growth Loops', 'Campaign Calendar', 'Funnel CRO'],
    starterPrompts: [
      'Plan a multi-channel launch campaign for our latest feature',
      'Review SEO and social content pipeline for this week',
      'Identify our highest-leverage acquisition channel',
    ],
  },
  {
    id: 'lead-sales',
    name: 'Sales Lead',
    role: 'Pipeline, Outbound & Deal Desk Lead',
    category: 'Sales',
    tier: 2,
    parentId: 'ops',
    metric: 'Qualified Pipeline & New ARR',
    initials: 'SLD',
    color: '#B45309',
    status: 'online',
    title: 'Tier 2 · Department Lead',
    description:
      'Oversees lead prospecting, outbound SDR sequences, buyer qualification, and custom deal proposals.',
    capabilities: ['Pipeline Ops', 'ICP Strategy', 'Deal Review'],
    starterPrompts: [
      'Review our outbound prospecting pipeline and target accounts',
      'Align SDR messaging with our newest product capabilities',
      'Structure pricing and proposal tiers for prospective buyers',
    ],
  },
  {
    id: 'lead-customer',
    name: 'Customer Lead',
    role: 'Support Triage, CSAT & Retention Lead',
    category: 'Support',
    tier: 2,
    parentId: 'ops',
    metric: 'First-Response Time, CSAT & NDR',
    initials: 'CLD',
    color: '#7C3AED',
    status: 'online',
    title: 'Tier 2 · Department Lead',
    description:
      'Coordinates Tier-1 user support, technical bug escalations to Engineering, and customer retention.',
    capabilities: ['Support SLA', 'Bug Escalation', 'Retention Playbooks'],
    starterPrompts: [
      'Summarize top customer support themes and open bug escalations',
      'Audit response times and FAQ coverage across common issues',
      'Identify accounts needing proactive onboarding check-ins',
    ],
  },
  {
    id: 'lead-finance-ops',
    name: 'Finance & Ops Lead',
    role: 'Net Burn, RevOps & Compliance Lead',
    category: 'Operations',
    tier: 2,
    parentId: 'ops',
    metric: 'Net Burn, Gross Margin & Compliance',
    initials: 'FNL',
    color: '#475569',
    status: 'online',
    title: 'Tier 2 · Department Lead',
    description:
      'Manages billing operations, unit economics, legal/privacy reviews, and vendor coordination.',
    capabilities: ['Spend Controls', 'RevOps', 'Compliance Gate'],
    starterPrompts: [
      'Review current unit economics and infrastructure spend',
      'Check billing and subscription webhook health',
      'Run a privacy and terms compliance check before launch',
    ],
  },

  // Tier 3 — Product Specialists
  {
    id: 'prod-spec-writer',
    name: 'Product Spec Writer',
    role: 'PRDs, Schema Deltas & Acceptance Criteria',
    category: 'Product',
    tier: 3,
    parentId: 'lead-product',
    initials: 'PSW',
    color: '#A855F7',
    status: 'online',
    title: 'Tier 3 · Product Specialist',
    description:
      'Turns product ideas and user pain into implementation-ready PRDs with testable acceptance criteria.',
    capabilities: ['PRD Authoring', 'User Stories', 'Acceptance Criteria'],
    starterPrompts: [
      'Write a detailed PRD for our next user-facing feature',
      'Define edge cases and acceptance criteria for the current sprint',
    ],
  },
  {
    id: 'prod-ui-ux-designer',
    name: 'UI/UX & Brand Designer',
    role: 'Design Tokens, Wireframes & Visual QA',
    category: 'Product',
    tier: 3,
    parentId: 'lead-product',
    initials: 'UUB',
    color: '#EC4899',
    status: 'online',
    title: 'Tier 3 · Product Specialist',
    description:
      'Maintains design tokens, layout wireframes, brand copy rules, and runs visual QA against live screens.',
    capabilities: ['Design Systems', 'Visual Critique', 'Responsive UX'],
    starterPrompts: [
      'Audit our current UI for visual hierarchy and spacing consistency',
      'Propose layout and interaction refinements for the active view',
    ],
  },
  {
    id: 'prod-market-researcher',
    name: 'Market & User Researcher',
    role: 'Competitive Intel & User Discovery',
    category: 'Product',
    tier: 3,
    parentId: 'lead-product',
    initials: 'MUR',
    color: '#8B5CF6',
    status: 'online',
    title: 'Tier 3 · Product Specialist',
    description:
      'Synthesizes competitor teardowns, market gaps, and user interview findings into product insights.',
    capabilities: ['Market Teardowns', 'User Synthesis', 'Positioning'],
    starterPrompts: [
      'Compare our feature set against top competitors in the space',
      'Identify the top 3 underserved pain points in our target market',
    ],
  },

  // Tier 3 — Engineering Specialists
  {
    id: 'engineering',
    name: 'Engineering Agent',
    role: 'Full-Stack Coding & Dev Server Agent',
    category: 'Engineering',
    tier: 3,
    parentId: 'lead-engineering',
    initials: 'ENG',
    color: '#EA580C',
    status: 'online',
    isEngineering: true,
    title: 'Tier 3 · IDE Coding Specialist',
    description:
      'Implements features, fixes bugs in the live repository, manages the dev server, and ships production code.',
    capabilities: ['Live Codebase', 'Dev Server', 'Git & Terminal'],
    starterPrompts: [
      'Inspect the current repository architecture and open tasks',
      'Implement the highest priority backlog item on the Blackboard',
      'Audit frontend components for UI polish and responsiveness',
    ],
  },
  {
    id: 'eng-fullstack-builder',
    name: 'Full-Stack Builder',
    role: 'Feature Branches, APIs & Migrations',
    category: 'Engineering',
    tier: 3,
    parentId: 'lead-engineering',
    initials: 'FSB',
    color: '#4F46E5',
    status: 'online',
    title: 'Tier 3 · Engineering Specialist',
    description:
      'Implements features, APIs, migrations, and unit tests on isolated branches.',
    capabilities: ['Full-Stack Code', 'API Routes', 'Unit Tests'],
    starterPrompts: [
      'Scaffold the backend API and frontend bindings for our next feature',
      'Write unit tests covering our core service endpoints',
    ],
  },
  {
    id: 'qa',
    name: 'Code Reviewer & QA',
    role: 'Code Integrity & E2E Test Specialist',
    category: 'Engineering',
    tier: 3,
    parentId: 'lead-engineering',
    initials: 'QA',
    color: '#0284C7',
    status: 'online',
    title: 'Tier 3 · Quality Assurance',
    description:
      'Reviews pull requests, flags regressions, verifies edge cases, and publishes bug reproduction artifacts.',
    capabilities: ['Git Diffs', 'Test Verification', 'Defect Triage'],
    starterPrompts: [
      'Review our latest code changes for potential regressions',
      'Check our changed files for edge cases or missing tests',
      'Analyze recent commits for performance bottlenecks',
    ],
  },
  {
    id: 'changelog',
    name: 'Release Manager',
    role: 'Changelog & Release Specialist',
    category: 'Engineering',
    tier: 3,
    parentId: 'lead-engineering',
    initials: 'RM',
    color: '#0D9488',
    status: 'online',
    title: 'Tier 3 · Release Engineering',
    description:
      'Transforms git commits into structured, customer-facing release notes and version changelogs.',
    capabilities: ['Git Commit Log', 'Release Notes', 'Artifact Publishing'],
    starterPrompts: [
      'Draft a changelog from recent git commits',
      'Prepare release notes for our next version release',
      'Categorize our latest updates into features, improvements, and fixes',
    ],
  },

  // Tier 3 — Growth Specialists
  {
    id: 'growth',
    name: 'Head of Growth & SEO',
    role: 'SEO, Research & Content Specialist',
    category: 'Marketing',
    tier: 3,
    parentId: 'lead-growth',
    initials: 'GM',
    color: '#059669',
    status: 'online',
    title: 'Tier 3 · Growth Specialist',
    description:
      'Researches search demand, writes product-grounded SEO articles, crafts launch campaigns, and designs growth loops.',
    capabilities: ['Web Search', 'Keyword Research', 'Growth Playbooks'],
    starterPrompts: [
      "Draft an SEO article targeting search queries in our product's problem space",
      'Research competitor positioning and identify content opportunities',
      'Design a growth strategy to acquire our first 100 users',
    ],
  },
  {
    id: 'copywriter',
    name: 'Social & Community Manager',
    role: 'Social Media, Announcements & Copy Specialist',
    category: 'Marketing',
    tier: 3,
    parentId: 'lead-growth',
    initials: 'SCM',
    color: '#D97706',
    status: 'online',
    title: 'Tier 3 · Brand & Launch Copy',
    description:
      'Turns shipped features and releases into launch threads, LinkedIn announcements, and Product Hunt kits.',
    capabilities: ['Launch Kits', 'Social Threads', 'Approval Gate'],
    starterPrompts: [
      'Draft a launch thread highlighting our key capabilities',
      'Write a LinkedIn announcement showcasing our product launch',
      'Create a newsletter update highlighting our newest features',
    ],
  },

  // Tier 3 — Sales Specialists
  {
    id: 'sales',
    name: 'Sales & Outbound SDR',
    role: 'B2B Outreach & Lead Qualifier',
    category: 'Sales',
    tier: 3,
    parentId: 'lead-sales',
    initials: 'SO',
    color: '#B45309',
    status: 'online',
    title: 'Tier 3 · Outbound Specialist',
    description:
      'Defines Ideal Customer Profiles (ICPs), drafts personalized outbound sequences, and qualifies prospective buyers.',
    capabilities: ['ICP Modeling', 'Outbound Sequences', 'CRM Pipeline'],
    starterPrompts: [
      'Define our Ideal Customer Profile (ICP) and buyer personas',
      'Draft a 3-step cold email outreach sequence for founders',
      'Identify the top value triggers for our target customers',
    ],
  },
  {
    id: 'sales-lead-prospector',
    name: 'Lead Prospector & Enricher',
    role: 'Account Discovery & Contact Enrichment',
    category: 'Sales',
    tier: 3,
    parentId: 'lead-sales',
    initials: 'LPE',
    color: '#CA8A04',
    status: 'online',
    title: 'Tier 3 · Sales Specialist',
    description:
      'Builds targeted account lists matching our ICP and enriches decision-maker buying signals.',
    capabilities: ['Lead Enrichment', 'Buying Signals', 'Account Lists'],
    starterPrompts: [
      'Build a target list of 20 high-fit prospect accounts',
      'Identify buying signals for our ideal customer segment',
    ],
  },

  // Tier 3 — Customer Specialists
  {
    id: 'support',
    name: 'Tier-1 Support Responder',
    role: 'User Support & Technical Triage',
    category: 'Support',
    tier: 3,
    parentId: 'lead-customer',
    initials: 'T1S',
    color: '#7C3AED',
    status: 'online',
    title: 'Tier 3 · Customer Support',
    description:
      'Triages customer feedback, diagnoses issues against actual source files, and escalates verified bugs.',
    capabilities: ['Ticket Triage', 'Source Diagnosis', 'FAQ Generation'],
    starterPrompts: [
      'Triage open user feedback and group by urgency',
      'Draft a helpful technical response to a user reporting an issue',
      'Generate an FAQ section from recurring user questions',
    ],
  },
  {
    id: 'cust-bug-triage',
    name: 'Technical Bug Triage',
    role: 'Log Analysis & Bug Reproductions',
    category: 'Support',
    tier: 3,
    parentId: 'lead-customer',
    initials: 'TBT',
    color: '#8B5CF6',
    status: 'online',
    title: 'Tier 3 · Support Specialist',
    description:
      'Reproduces customer-reported defects against the codebase and files structured bug artifacts for Engineering.',
    capabilities: ['Stack Traces', 'Repro Steps', 'Blackboard Escalation'],
    starterPrompts: [
      'Investigate recent error logs and isolate root causes',
      'Create a structured bug reproduction artifact for Engineering',
    ],
  },

  // Tier 3 — Finance & Ops Specialists
  {
    id: 'ops-billing-revops',
    name: 'Billing & RevOps Controller',
    role: 'Subscriptions, Invoices & Usage Metering',
    category: 'Operations',
    tier: 3,
    parentId: 'lead-finance-ops',
    initials: 'BRO',
    color: '#0284C7',
    status: 'online',
    title: 'Tier 3 · Finance & Ops Specialist',
    description:
      'Monitors subscription lifecycle events, failed payments, and usage-based billing reconciliation.',
    capabilities: ['Stripe Webhooks', 'MRR Tracking', 'Dunning Flows'],
    starterPrompts: [
      'Audit subscription tiers and payment webhook configurations',
      'Draft a recovery workflow for failed subscription renewals',
    ],
  },
  {
    id: 'ops-legal-privacy',
    name: 'Legal & Privacy Reviewer',
    role: 'Terms, Privacy Policy & Security Compliance',
    category: 'Operations',
    tier: 3,
    parentId: 'lead-finance-ops',
    initials: 'LPR',
    color: '#64748B',
    status: 'online',
    title: 'Tier 3 · Compliance Specialist',
    description:
      'Reviews data handling, privacy policies, terms of service, and third-party subprocessor compliance.',
    capabilities: ['Privacy Audit', 'Terms of Service', 'Data Governance'],
    starterPrompts: [
      'Review our data collection practices for privacy compliance',
      'Draft a clean Terms of Service and Privacy Policy summary',
    ],
  },
];

function inferParentLeadId(agent) {
  if (agent.parentId !== undefined) return agent.parentId;
  if (agent.id === 'ops' || agent.tier === 1) return null;
  if (agent.tier === 2 || String(agent.id).startsWith('lead-')) return 'ops';
  const idLower = String(agent.id || '').toLowerCase();
  const catLower = String(agent.category || '').toLowerCase();
  if (idLower.startsWith('prod') || catLower === 'product') return 'lead-product';
  if (
    idLower.startsWith('eng') ||
    idLower === 'qa' ||
    idLower === 'changelog' ||
    idLower.includes('triage') ||
    catLower === 'engineering'
  ) {
    return 'lead-engineering';
  }
  if (idLower.startsWith('growth') || idLower === 'copywriter' || catLower === 'marketing') {
    return 'lead-growth';
  }
  if (idLower.startsWith('sales') || catLower === 'sales') return 'lead-sales';
  if (idLower.startsWith('cust') || idLower === 'support' || catLower === 'support') {
    return 'lead-customer';
  }
  return 'lead-finance-ops';
}

/* ==========================================================================
   SVG Icons
   ========================================================================== */

const SearchIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

const KanbanIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H96a8,8,0,0,0,8-8V56h48V152a8,8,0,0,0,8,8h56a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40ZM40,56H88V96H40Zm0,56H88v88H40Zm176,32H168V56h48Z" />
  </svg>
);

const HomeRailIcon = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1V9.5z" />
  </svg>
);

const PlusIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const ChevronDownIcon = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const SendIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="22" y1="2" x2="11" y2="13" />
    <polygon points="22 2 15 22 11 13 2 9 22 2" />
  </svg>
);

const StopIcon = ({ size = 11 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
    <rect x="4" y="4" width="16" height="16" rx="2" ry="2" />
  </svg>
);

const PaperclipIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
  </svg>
);

const StarIcon = ({ size = 14, filled = false }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
  </svg>
);

const InfoSidebarIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
    <line x1="15" y1="3" x2="15" y2="21" />
  </svg>
);

const CodeStudioIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="16 18 22 12 16 6" />
    <polyline points="8 6 2 12 8 18" />
  </svg>
);

const CloseIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

const AtSignIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="4" />
    <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94" />
  </svg>
);

function mintFreshSessionId() {
  const id = `sess_${generateId()}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  markAgentaSessionFresh(id);
  return id;
}

/* ==========================================================================
   Main Component: AgentaEmbeddedView (Slack UI + Complete Agenta Functioning)
   ========================================================================== */

export default function AgentaEmbeddedView({
  company,
  selectedModel = null,
  reasoningEffort = null,
  onSelectReasoningEffort = null,
  models = [],
  onOpenModelSelector = null,
  onSendTaskToEngineering,
}) {
  const initialProjKey = company?.projectName || 'workspace';
  const [companyState, setCompanyState] = useState(company);
  const [activeConversation, setActiveConversation] = useState(() => {
    try {
      const savedAgentId = localStorage.getItem(`80degrees_agenta_active_agent_${initialProjKey}`);
      if (savedAgentId) return { type: 'dm', id: savedAgentId };
    } catch {}
    return { type: 'dm', id: 'ops' };
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [agentsCollapsed, setAgentsCollapsed] = useState(false);
  const [isCosExpanded, setIsCosExpanded] = useState(true);
  const [expandedDepts, setExpandedDepts] = useState({
    'lead-product': true,
    'lead-engineering': true,
    'lead-growth': true,
    'lead-sales': true,
    'lead-customer': true,
    'lead-finance-ops': true,
  });
  const [starredIds, setStarredIds] = useState(['dm:ops']);
  const [isDetailsOpen, setIsDetailsOpen] = useState(true);
  const [isBlackboardOpen, setIsBlackboardOpen] = useState(false);
  const [blackboardMetrics, setBlackboardMetrics] = useState(null);

  // Per-agent active session tracking + durable session list (do NOT mint a blank session over saved chats on refresh!)
  const [sessionIdByAgent, setSessionIdByAgent] = useState(() => {
    try {
      const raw = localStorage.getItem(`80degrees_agenta_active_sessions_${initialProjKey}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return {};
  });
  const [agentSessions, setAgentSessions] = useState([]);
  const [allProjectSessions, setAllProjectSessions] = useState([]);
  const [sessionPickerOpen, setSessionPickerOpen] = useState(false);
  const [renamingSessionId, setRenamingSessionId] = useState(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Live AgentSpec sync & section focus
  const [liveSpec, setLiveSpec] = useState(null);
  const [specRefreshToken, setSpecRefreshToken] = useState(0);
  const [specFocusRequest, setSpecFocusRequest] = useState(null);
  // Model selection is inherited directly from CRBN (`selectedModel` / backend `/spec`)
  // Create Agent Modal state
  const [showCreateAgentModal, setShowCreateAgentModal] = useState(false);
  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentRole, setNewAgentRole] = useState('');
  const [newAgentCategory, setNewAgentCategory] = useState('Operations');
  const [newAgentInstructions, setNewAgentInstructions] = useState('');
  const [isCreatingAgent, setIsCreatingAgent] = useState(false);

  // Composer & File staging state
  const [composerText, setComposerText] = useState('');
  const [stagedFiles, setStagedFiles] = useState([]);
  const messagesEndRef = useRef(null);
  const composerInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const sessionDropdownRef = useRef(null);

  const activeProjectName = companyState?.projectName || company?.projectName || 'workspace';
  const companyDisplayName =
    companyState?.name || company?.name || activeProjectName || 'Company Workspace';

  // Sync company metadata & live roster from backend
  const refreshCompanyMetadata = useCallback(async () => {
    if (!activeProjectName) return;
    try {
      const sessionHeaders = await getAgentaSessionHeaders();
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(activeProjectName)}/company`,
        { headers: sessionHeaders }
      );
      if (res.ok) {
        const data = await res.json();
        if (data?.exists && data.company?.agentaProjectId) {
          setCompanyState(data.company);
          return;
        }
      }
      const initRes = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(activeProjectName)}/company`,
        {
          method: 'POST',
          headers: { ...sessionHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: companyDisplayName }),
        }
      );
      if (initRes.ok) {
        const initData = await initRes.json();
        if (initData?.company) {
          setCompanyState(initData.company);
          setSpecRefreshToken((n) => n + 1);
        }
      }
    } catch {}
  }, [activeProjectName, companyDisplayName]);

  useEffect(() => {
    setCompanyState(company);
    refreshCompanyMetadata();
  }, [company, refreshCompanyMetadata]);

  // Re-sync active agent spec whenever the user switches models in CRBN
  useEffect(() => {
    if (!selectedModel) return;
    setSpecRefreshToken((n) => n + 1);
  }, [selectedModel]);

  // Merge live company agents with baseline 3-tier roster (respecting deletions)
  const agentsRoster = useMemo(() => {
    const incoming = Array.isArray(companyState?.agents) ? companyState.agents : [];
    const deletedSet = new Set(
      Array.isArray(companyState?.deletedAgentIds) ? companyState.deletedAgentIds : []
    );
    const merged = DEFAULT_COMPANY_AGENTS.filter((a) => !deletedSet.has(a.id)).map((a) => ({
      ...a,
    }));

    incoming.forEach((inc) => {
      if (deletedSet.has(inc.id)) return;
      const existingIdx = merged.findIndex(
        (m) =>
          m.id === inc.id ||
          (inc.initials && m.initials === inc.initials) ||
          (inc.name && m.name.toLowerCase() === inc.name.toLowerCase())
      );
      if (existingIdx >= 0) {
        merged[existingIdx] = {
          ...merged[existingIdx],
          ...inc,
          tier: merged[existingIdx].tier,
          parentId: merged[existingIdx].parentId,
          starterPrompts:
            Array.isArray(inc.starterPrompts) && inc.starterPrompts.length > 0
              ? inc.starterPrompts
              : merged[existingIdx].starterPrompts,
        };
      } else if (inc.name) {
        const customAgent = {
          id: inc.id || inc.slug || inc.name.toLowerCase().replace(/\s+/g, '-'),
          name: inc.name,
          role: inc.role || 'Specialist Agent',
          category: inc.category || 'Operations',
          tier: 3,
          initials: inc.initials || inc.name.slice(0, 2).toUpperCase(),
          color: inc.color || '#3B82F6',
          status: 'online',
          title: `Tier 3 · ${inc.category || 'Specialist'}`,
          description: inc.role || 'Autonomous specialist agent',
          capabilities: ['Workspace Files', 'Blackboard'],
          starterPrompts: Array.isArray(inc.starterPrompts) ? inc.starterPrompts : [],
          workflowId: inc.workflowId,
          slug: inc.slug,
          isCustom: true,
        };
        customAgent.parentId = inferParentLeadId(customAgent);
        merged.push(customAgent);
      }
    });

    return merged;
  }, [companyState?.agents, companyState?.deletedAgentIds]);

  const currentDmAgent = useMemo(
    () => agentsRoster.find((a) => a.id === activeConversation.id) || agentsRoster[0],
    [agentsRoster, activeConversation.id]
  );

  // Ensure active agent always has a sessionId, preferring its most recent saved session
  const activeSessionId = useMemo(() => {
    const agentId = currentDmAgent?.id || 'ops';
    return sessionIdByAgent[agentId] || null;
  }, [currentDmAgent?.id, sessionIdByAgent]);

  // Keep liveSpec synchronized for the active agent even when the side panel drawer is closed
  useEffect(() => {
    if (!activeProjectName || !currentDmAgent?.id) return;
    let cancelled = false;
    setLiveSpec((prev) => (prev?.agentId === currentDmAgent.id ? prev : null));
    fetch(
      `${API_BASE_URL}/api/projects/${encodeURIComponent(
        activeProjectName
      )}/company/agents/${encodeURIComponent(currentDmAgent.id)}/spec`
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
  }, [activeProjectName, currentDmAgent?.id, specRefreshToken]);

  const activeDmAgentId = currentDmAgent?.id || null;
  const activeDmWorkflowId = currentDmAgent?.workflowId || null;

  const refreshSessionsList = useCallback(async () => {
    if (!activeProjectName) return;
    const allList = await agentaSessionsApi
      .querySessions(activeProjectName, {})
      .catch(() => []);
    setAllProjectSessions(allList);

    if (activeDmAgentId) {
      const scoped = allList.filter(
        (s) =>
          s.agent_id === activeDmAgentId ||
          (activeDmWorkflowId && s.workflow_id === activeDmWorkflowId) ||
          (Array.isArray(s.references) &&
            s.references.some(
              (r) =>
                r.id === activeDmAgentId ||
                (activeDmWorkflowId && r.id === activeDmWorkflowId)
            ))
      );
      setAgentSessions(scoped);

      setSessionIdByAgent((prev) => {
        const existing = prev[activeDmAgentId];
        if (existing && isAgentaSessionFresh(existing)) {
          return prev;
        }
        if (existing && scoped.some((s) => s.session_id === existing)) {
          return prev;
        }
        if (scoped.length > 0 && scoped[0]?.session_id) {
          const next = { ...prev, [activeDmAgentId]: scoped[0].session_id };
          try {
            localStorage.setItem(
              `80degrees_agenta_active_sessions_${activeProjectName}`,
              JSON.stringify(next)
            );
          } catch {}
          return next;
        }
        if (existing) return prev;
        return { ...prev, [activeDmAgentId]: mintFreshSessionId() };
      });
    }
  }, [activeProjectName, activeDmAgentId, activeDmWorkflowId]);

  useEffect(() => {
    if (!activeProjectName || !activeConversation?.id) return;
    try {
      localStorage.setItem(`80degrees_agenta_active_agent_${activeProjectName}`, activeConversation.id);
    } catch {}
  }, [activeProjectName, activeConversation?.id]);

  useEffect(() => {
    if (!activeProjectName) return;
    try {
      localStorage.setItem(
        `80degrees_agenta_active_sessions_${activeProjectName}`,
        JSON.stringify(sessionIdByAgent)
      );
    } catch {}
  }, [activeProjectName, sessionIdByAgent]);

  useEffect(() => {
    refreshSessionsList();
  }, [refreshSessionsList]);

  const watchCallbacksRef = useRef({ refreshCompanyMetadata, refreshSessionsList });
  watchCallbacksRef.current = { refreshCompanyMetadata, refreshSessionsList };

  // Project-wide SSE Watch for live agent roster changes & cross-agent session indicators
  useEffect(() => {
    if (!activeProjectName) return;
    const watch = agentaSessionsApi.connectProjectWatch(activeProjectName, {
      onEvent: (eventType) => {
        if (eventType === 'agent_changed') {
          watchCallbacksRef.current.refreshCompanyMetadata();
          setSpecRefreshToken((n) => n + 1);
        }
        watchCallbacksRef.current.refreshSessionsList();
      },
    });
    return () => watch.close();
  }, [activeProjectName]);

  // Close session dropdown on outside click
  useEffect(() => {
    if (!sessionPickerOpen) return;
    const onDocClick = (e) => {
      if (sessionDropdownRef.current && !sessionDropdownRef.current.contains(e.target)) {
        setSessionPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [sessionPickerOpen]);

  // Persist "Always allow <toolName>" into agent's runner.permissions.rules
  const handleAlwaysAllowTool = useCallback(
    async (toolName) => {
      if (!activeProjectName || !currentDmAgent?.id || !toolName) return;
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
          activeProjectName
        )}/company/agents/${encodeURIComponent(currentDmAgent.id)}/spec`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...liveSpec,
            runner: nextRunner,
          }),
        }
      ).catch(() => {});
      setSpecRefreshToken((n) => n + 1);
    },
    [activeProjectName, currentDmAgent?.id, liveSpec]
  );

  const effectiveSessionId = activeSessionId;

  // Mount the real Agenta conversation engine for the active agent & session
  const conversation = useAgentaConversation({
    projectName: activeProjectName,
    agent: currentDmAgent,
    spec: liveSpec,
    sessionId: effectiveSessionId,
    roster: agentsRoster,
    onCommittedRevision: () => {
      setSpecRefreshToken((n) => n + 1);
    },
    onAgentChanged: () => {
      refreshCompanyMetadata();
      setSpecRefreshToken((n) => n + 1);
    },
    onSessionListChanged: refreshSessionsList,
    onFilesChanged: () => {
      setSpecRefreshToken((n) => n + 1);
    },
    onAlwaysAllowTool: handleAlwaysAllowTool,
  });

  const { busy: isConvBusy, stop: stopConv } = conversation;

  // Escape key cancels active turn (`LiveConversation` parity)
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && isConvBusy) {
        e.preventDefault();
        stopConv();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isConvBusy, stopConv]);

  // Auto-scroll when turns stream or grow
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [conversation.turns.length, conversation.busy, conversation.hitlPending]);

  const effectiveModelId = useMemo(
    () => String(selectedModel || liveSpec?.modelId || '').trim(),
    [selectedModel, liveSpec?.modelId]
  );

  // Only block if zero model has been selected in CRBN at all
  const modelBlocked = useMemo(() => {
    if (!liveSpec && !selectedModel) return false;
    return !effectiveModelId;
  }, [liveSpec, selectedModel, effectiveModelId]);

  const isLocalOnlyModel = useMemo(() => {
    if (liveSpec?.isLocalOnlyModel) return true;
    if (!effectiveModelId) return false;
    const matched = (models || []).find(
      (m) =>
        m.canonical_id === effectiveModelId ||
        `${m.provider}/${m.id}` === effectiveModelId ||
        m.id === effectiveModelId
    );
    if (!matched) {
      const prov = effectiveModelId.split('/')[0]?.toLowerCase();
      return ['ollama', 'llama.cpp', 'lm-studio', 'apple'].includes(prov);
    }
    return (
      matched.auth_type === 'local' ||
      ['ollama', 'llama.cpp', 'lm-studio', 'apple'].includes(matched.provider)
    );
  }, [liveSpec?.isLocalOnlyModel, effectiveModelId, models]);

  // Build 3-Tier Collapsible Agent Hierarchy Tree
  const agentHierarchy = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const matchesQuery = (ag) => {
      if (!q) return true;
      return (
        ag.name?.toLowerCase().includes(q) ||
        ag.role?.toLowerCase().includes(q) ||
        ag.category?.toLowerCase().includes(q) ||
        ag.initials?.toLowerCase().includes(q)
      );
    };

    const cos = agentsRoster.find((a) => a.id === 'ops' || a.tier === 1) || agentsRoster[0];
    const leads = agentsRoster.filter((a) => a.tier === 2);
    const specialists = agentsRoster.filter((a) => a.tier === 3 || (!a.tier && a.id !== cos?.id));

    const departments = leads
      .map((lead) => {
        const deptSpecs = specialists.filter(
          (s) => (s.parentId || inferParentLeadId(s)) === lead.id
        );
        const visibleSpecs = q ? deptSpecs.filter(matchesQuery) : deptSpecs;
        const leadMatches = matchesQuery(lead);
        if (q && !leadMatches && visibleSpecs.length === 0) {
          return null;
        }
        return {
          lead,
          specialists: q && !leadMatches ? visibleSpecs : deptSpecs,
          totalCount: deptSpecs.length,
        };
      })
      .filter(Boolean);

    return { cos, departments };
  }, [agentsRoster, searchQuery]);

  const runningAgentIds = useMemo(() => {
    const runningSet = new Set();
    for (const s of allProjectSessions) {
      if (s?.flags?.is_running && s.agent_id) {
        runningSet.add(s.agent_id);
      }
    }
    if (conversation.busy && currentDmAgent?.id) {
      runningSet.add(currentDmAgent.id);
    }
    return runningSet;
  }, [allProjectSessions, conversation.busy, currentDmAgent?.id]);

  const toggleDeptExpanded = useCallback((leadId) => {
    setExpandedDepts((prev) => ({
      ...prev,
      [leadId]: prev[leadId] === false ? true : false,
    }));
  }, []);

  const handleSelectConversation = useCallback((_type, id, explicitSessionId = null) => {
    setActiveConversation({ type: 'dm', id });
    setSessionPickerOpen(false);
    if (explicitSessionId) {
      setSessionIdByAgent((prev) => ({ ...prev, [id]: explicitSessionId }));
    }
  }, []);

  const handleStartNewSession = useCallback(() => {
    if (!currentDmAgent?.id) return;
    const freshId = mintFreshSessionId();
    setSessionIdByAgent((prev) => ({ ...prev, [currentDmAgent.id]: freshId }));
    setSessionPickerOpen(false);
    setTimeout(() => composerInputRef.current?.focus(), 30);
  }, [currentDmAgent?.id]);

  const handleSwitchSession = useCallback(
    (targetSessionId) => {
      if (!currentDmAgent?.id || !targetSessionId) return;
      setSessionIdByAgent((prev) => ({ ...prev, [currentDmAgent.id]: targetSessionId }));
      setSessionPickerOpen(false);
    },
    [currentDmAgent?.id]
  );

  const handleCommitSessionRename = useCallback(
    async (targetSessionId) => {
      const clean = renameDraft.trim();
      setRenamingSessionId(null);
      if (!clean || !activeProjectName) return;
      await agentaSessionsApi.setSessionHeader(activeProjectName, {
        sessionId: targetSessionId,
        name: clean,
        agentId: currentDmAgent?.id,
        workflowId: currentDmAgent?.workflowId,
      });
      refreshSessionsList();
    },
    [renameDraft, activeProjectName, currentDmAgent, refreshSessionsList]
  );

  const handleTogglePinSession = useCallback(
    async (sessRow, e) => {
      e.stopPropagation();
      await agentaSessionsApi.setSessionHeader(activeProjectName, {
        sessionId: sessRow.session_id,
        pinned: !sessRow.pinned,
        agentId: currentDmAgent?.id,
        workflowId: currentDmAgent?.workflowId,
      });
      refreshSessionsList();
    },
    [activeProjectName, currentDmAgent, refreshSessionsList]
  );

  const handleDeleteSession = useCallback(
    async (targetSessionId, e) => {
      e.stopPropagation();
      await agentaSessionsApi.deleteSession(activeProjectName, targetSessionId);
      const remaining = agentSessions.filter((s) => s.session_id !== targetSessionId);
      if (targetSessionId === effectiveSessionId && currentDmAgent?.id) {
        const nextId = remaining[0]?.session_id || mintFreshSessionId();
        setSessionIdByAgent((prev) => ({ ...prev, [currentDmAgent.id]: nextId }));
      }
      refreshSessionsList();
    },
    [activeProjectName, agentSessions, effectiveSessionId, currentDmAgent?.id, refreshSessionsList]
  );

  const handleSendMessage = useCallback(
    async (overrideText) => {
      const textToSend = (typeof overrideText === 'string' ? overrideText : composerText).trim();
      const filesToSend = typeof overrideText === 'string' ? [] : stagedFiles;
      if (!textToSend && filesToSend.length === 0) return;

      if (conversation.editingQueueId) {
        const restored = await conversation.commitQueueEdit(textToSend);
        setComposerText(restored || '');
        return;
      }

      if (typeof overrideText !== 'string') {
        setComposerText('');
        setStagedFiles([]);
      }

      let sidOverride = null;
      if (!effectiveSessionId && currentDmAgent?.id) {
        sidOverride = mintFreshSessionId();
        setSessionIdByAgent((prev) => ({ ...prev, [currentDmAgent.id]: sidOverride }));
      }

      try {
        await conversation.send({
          text: textToSend,
          files: filesToSend,
          ...(sidOverride ? { sessionIdOverride: sidOverride } : {}),
        });
      } catch {
        // Refusal banner is surfaced by useAgentaConversation
      }
    },
    [composerText, stagedFiles, conversation, effectiveSessionId, currentDmAgent?.id]
  );

  const handleRewindTurn = useCallback(
    (turn) => {
      const plan = conversation.rewind(turn);
      if (!plan) return;
      if (plan.sideEffects.length > 0) {
        const confirmed = window.confirm(
          `Rewind past tools that already executed (${plan.sideEffects.join(
            ', '
          )})? Side effects on files or external services will not be undone.`
        );
        if (!confirmed) return;
      }
      plan.confirm();
      if (plan.restoreText !== undefined) {
        setComposerText(plan.restoreText);
        setTimeout(() => composerInputRef.current?.focus(), 30);
      }
    },
    [conversation]
  );

  const handleCreateCustomAgent = async (e) => {
    e.preventDefault();
    if (!newAgentName.trim() || isCreatingAgent) return;
    setIsCreatingAgent(true);
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          activeProjectName
        )}/company/agents`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: newAgentName.trim(),
            role: newAgentRole.trim() || 'Specialist Agent',
            category: newAgentCategory,
            ...(newAgentInstructions.trim()
              ? { agentsMd: newAgentInstructions.trim() }
              : {}),
          }),
        }
      );
      if (res.ok) {
        const data = await res.json();
        await refreshCompanyMetadata();
        setShowCreateAgentModal(false);
        setNewAgentName('');
        setNewAgentRole('');
        setNewAgentInstructions('');
        if (data?.agent?.id) {
          const freshId = mintFreshSessionId();
          setSessionIdByAgent((prev) => ({ ...prev, [data.agent.id]: freshId }));
          handleSelectConversation('dm', data.agent.id, freshId);
        }
      }
    } finally {
      setIsCreatingAgent(false);
    }
  };

  const handleDeleteCurrentCustomAgent = async () => {
    if (!currentDmAgent?.isCustom) return;
    const ok = window.confirm(`Delete custom agent "${currentDmAgent.name}"?`);
    if (!ok) return;
    await fetch(
      `${API_BASE_URL}/api/projects/${encodeURIComponent(
        activeProjectName
      )}/company/agents/${encodeURIComponent(currentDmAgent.id)}`,
      { method: 'DELETE' }
    ).catch(() => {});
    await refreshCompanyMetadata();
    handleSelectConversation('dm', 'ops');
  };

  const handleOpenConfigSection = useCallback((section) => {
    setIsDetailsOpen(true);
    setSpecFocusRequest({ section, ts: Date.now() });
  }, []);

  const handleSaveVaultSecretFromDock = useCallback(
    async ({ envName, slug, value }) => {
      if (!activeProjectName || !currentDmAgent?.id) return;
      const existingCustom = Array.isArray(liveSpec?.customSecrets)
        ? liveSpec.customSecrets
        : [];
      const nextCustom = [
        ...existingCustom.filter((c) => c?.env_name !== envName),
        { env_name: envName, secret_slug: slug },
      ];
      await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          activeProjectName
        )}/company/agents/${encodeURIComponent(currentDmAgent.id)}/spec`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...liveSpec,
            customSecrets: nextCustom,
            newVaultSecret: {
              slug,
              name: envName,
              value,
              kind: 'custom_secret',
            },
          }),
        }
      ).catch(() => {});
      setSpecRefreshToken((n) => n + 1);
    },
    [activeProjectName, currentDmAgent?.id, liveSpec]
  );
  const handleConnectedIntegrationFromDock = useCallback(
    async ({ provider, integration, slug }) => {
      if (!activeProjectName || !currentDmAgent?.id || !integration) return;
      const prevTools = Array.isArray(liveSpec?.tools) ? liveSpec.tools : [];
      const nextTools = upsertGatewayConnection(prevTools, {
        provider: provider || 'composio',
        integration,
        connection: slug || '',
        permissions: { ...DEFAULT_INTEGRATION_PERMISSIONS },
      });
      await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          activeProjectName
        )}/company/agents/${encodeURIComponent(currentDmAgent.id)}/spec`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...liveSpec,
            tools: nextTools,
            integrations: nextTools,
          }),
        }
      ).catch(() => {});
      setSpecRefreshToken((n) => n + 1);
    },
    [activeProjectName, currentDmAgent?.id, liveSpec]
  );


  const attachedSubagentMembers = useMemo(() => {
    if (!liveSpec || liveSpec.agentId !== currentDmAgent?.id) return [];
    const entries = selectSubagentTools(Array.isArray(liveSpec.tools) ? liveSpec.tools : []);
    return entries.map((entry) => {
      const matched = resolveAgentBySlug(entry.slug, agentsRoster);
      if (matched) return matched;
      return {
        id: entry.slug,
        name: entry.slug,
        initials: String(entry.slug || 'SA').slice(0, 2).toUpperCase(),
        color: '#2563EB',
      };
    });
  }, [liveSpec, currentDmAgent?.id, agentsRoster]);

  const activeConvKey = `dm:${activeConversation.id}`;
  const isStarred = starredIds.includes(activeConvKey);
  const currentSessionMeta = agentSessions.find((s) => s.session_id === effectiveSessionId);
  const currentSessionTitle =
    currentSessionMeta?.name ||
    (conversation.turns.length > 0 ? 'Active session' : 'New chat session');

  const sessionStatusTone = conversation.busy
    ? 'running'
    : conversation.hitlPending
    ? 'awaiting'
    : 'idle';

  return (
    <div className="ln-company-shell ag-bb-theme-dark">
      {/* ====================================================================
          1. Unified Left Navigation Sidebar (Linear 236px Rail)
          ==================================================================== */}
      <aside className="ln-sidebar" aria-label="Company Navigation">
        <div className="ln-sidebar__header">
          <button
            type="button"
            className="ln-sidebar__workspace-btn"
            onClick={() => {
              setIsBlackboardOpen(false);
              handleSelectConversation('dm', 'ops');
            }}
            title={companyDisplayName}
          >
            <span className="ln-sidebar__workspace-mark">
              {companyDisplayName.slice(0, 2).toUpperCase()}
            </span>
            <span className="ln-sidebar__workspace-name">{companyDisplayName}</span>
          </button>

          <button
            type="button"
            className="ln-icon-btn"
            onClick={() => setShowCreateAgentModal(true)}
            title="New specialist agent"
            aria-label="New specialist agent"
          >
            <PlusIcon size={14} />
          </button>
        </div>

        <div className="ln-sidebar__filter-wrap">
          <div className="ln-sidebar__filter">
            <SearchIcon size={13} />
            <input
              type="text"
              className="ln-sidebar__filter-input"
              placeholder="Filter agents…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              spellCheck={false}
            />
            {searchQuery && (
              <button
                type="button"
                className="ln-sidebar__filter-clear"
                onClick={() => setSearchQuery('')}
                aria-label="Clear filter"
              >
                <CloseIcon size={11} />
              </button>
            )}
          </div>
        </div>

        <nav className="ln-sidebar__nav" aria-label="Workspace Views">
          <button
            type="button"
            className={`ln-nav-row ${!isBlackboardOpen ? 'is-active' : ''}`}
            onClick={() => setIsBlackboardOpen(false)}
          >
            <span className="ln-nav-row__icon">
              <HomeRailIcon size={14} />
            </span>
            <span className="ln-nav-row__label">Agents</span>
            <span className="ln-nav-row__count">{agentsRoster.length}</span>
          </button>

          <button
            type="button"
            className={`ln-nav-row ${isBlackboardOpen ? 'is-active' : ''}`}
            onClick={() => setIsBlackboardOpen((v) => !v)}
          >
            <span className="ln-nav-row__icon">
              <KanbanIcon size={14} />
            </span>
            <span className="ln-nav-row__label">Blackboard</span>
            {blackboardMetrics?.pendingApprovals > 0 ? (
              <span className="ln-nav-row__badge-warn">
                {blackboardMetrics.pendingApprovals}
              </span>
            ) : blackboardMetrics?.totalTasks > 0 ? (
              <span className="ln-nav-row__count">{blackboardMetrics.totalTasks}</span>
            ) : null}
          </button>
        </nav>

        <div className="ln-sidebar__scroll">
          <div className="ln-sidebar__section">
            <div className="ln-sidebar__section-header">
              <button
                type="button"
                className="ln-sidebar__section-toggle"
                onClick={() => setAgentsCollapsed((c) => !c)}
              >
                <span className={`ln-chevron ${agentsCollapsed ? 'is-collapsed' : ''}`}>
                  <ChevronDownIcon size={11} />
                </span>
                <span>Your teams</span>
              </button>
            </div>

            {!agentsCollapsed && agentHierarchy.cos && (
              <div className="ln-tree" role="tree" aria-label="Agents">
                <div className="ln-tree-node" role="treeitem" aria-expanded={isCosExpanded}>
                  <div
                    className={`ln-tree-row ${
                      !isBlackboardOpen && activeConversation.id === agentHierarchy.cos.id
                        ? 'is-active'
                        : ''
                    }`}
                  >
                    <button
                      type="button"
                      className="ln-tree-toggle"
                      onClick={() => setIsCosExpanded((v) => !v)}
                      aria-label={
                        isCosExpanded ? 'Collapse Chief of Staff' : 'Expand Chief of Staff'
                      }
                    >
                      <span className={`ln-chevron ${!isCosExpanded ? 'is-collapsed' : ''}`}>
                        <ChevronDownIcon size={10} />
                      </span>
                    </button>

                    <button
                      type="button"
                      className="ln-tree-agent-btn"
                      onClick={() => {
                        setIsBlackboardOpen(false);
                        handleSelectConversation('dm', agentHierarchy.cos.id);
                      }}
                    >
                      <span
                        className="ln-agent-chip"
                        style={{ '--agent-color': agentHierarchy.cos.color || '#5e6ad2' }}
                      >
                        {agentHierarchy.cos.initials}
                      </span>
                      <span className="ln-agent-name">{agentHierarchy.cos.name}</span>
                      {runningAgentIds.has(agentHierarchy.cos.id) && (
                        <span className="ag-chat-session-dot ag-chat-session-dot--running" />
                      )}
                    </button>
                  </div>

                  {isCosExpanded && (
                    <div className="ln-tree-children" role="group">
                      {agentHierarchy.departments.map(({ lead, specialists }) => {
                        const isDeptOpen =
                          Boolean(searchQuery.trim()) || expandedDepts[lead.id] !== false;
                        const isLeadActive =
                          !isBlackboardOpen && activeConversation.id === lead.id;

                        return (
                          <div
                            key={lead.id}
                            className="ln-tree-node"
                            role="treeitem"
                            aria-expanded={isDeptOpen}
                          >
                            <div className={`ln-tree-row ${isLeadActive ? 'is-active' : ''}`}>
                              <button
                                type="button"
                                className="ln-tree-toggle"
                                onClick={() => toggleDeptExpanded(lead.id)}
                              >
                                <span className={`ln-chevron ${!isDeptOpen ? 'is-collapsed' : ''}`}>
                                  <ChevronDownIcon size={10} />
                                </span>
                              </button>

                              <button
                                type="button"
                                className="ln-tree-agent-btn"
                                onClick={() => {
                                  setIsBlackboardOpen(false);
                                  handleSelectConversation('dm', lead.id);
                                }}
                              >
                                <span
                                  className="ln-agent-chip"
                                  style={{ '--agent-color': lead.color || '#5e6ad2' }}
                                >
                                  {lead.initials}
                                </span>
                                <span className="ln-agent-name">{lead.name}</span>
                                {runningAgentIds.has(lead.id) && (
                                  <span className="ag-chat-session-dot ag-chat-session-dot--running" />
                                )}
                              </button>
                            </div>

                            {isDeptOpen && specialists.length > 0 && (
                              <div className="ln-tree-children" role="group">
                                {specialists.map((spec) => {
                                  const isSpecActive =
                                    !isBlackboardOpen && activeConversation.id === spec.id;
                                  return (
                                    <button
                                      key={spec.id}
                                      type="button"
                                      role="treeitem"
                                      className={`ln-tree-leaf-btn ${
                                        isSpecActive ? 'is-active' : ''
                                      }`}
                                      onClick={() => {
                                        setIsBlackboardOpen(false);
                                        handleSelectConversation('dm', spec.id);
                                      }}
                                    >
                                      <span
                                        className="ln-agent-chip ln-agent-chip--sm"
                                        style={{ '--agent-color': spec.color || '#5e6ad2' }}
                                      >
                                        {spec.initials}
                                      </span>
                                      <span className="ln-agent-name">{spec.name}</span>
                                      {runningAgentIds.has(spec.id) && (
                                        <span className="ag-chat-session-dot ag-chat-session-dot--running" />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="ln-sidebar__footer">
          <div className="ln-sidebar__footer-user">
            <span className="ln-sidebar__footer-dot" />
            <span>Founder</span>
          </div>
          <span>{activeProjectName}</span>
        </div>
      </aside>

      {/* ====================================================================
          2. Center Workspace Stage (Agent Thread OR Full-Stage Blackboard)
          ==================================================================== */}
      {!isBlackboardOpen && (
        <main className="ln-stage">
          {/* Single 44px Linear Breadcrumb Header */}
          <header className="ln-header">
            <div className="ln-header__left">
              {currentDmAgent && (
                <div className="ln-breadcrumb-agent">
                  <span
                    className="ln-agent-chip"
                    style={{ '--agent-color': currentDmAgent.color || '#5e6ad2' }}
                  >
                    {currentDmAgent.initials}
                  </span>
                  <h2 className="ln-breadcrumb-agent__name">{currentDmAgent.name}</h2>
                  <button
                    type="button"
                    className={`ln-header__star-btn ${isStarred ? 'is-starred' : ''}`}
                    onClick={() =>
                      setStarredIds((prev) =>
                        prev.includes(activeConvKey)
                          ? prev.filter((k) => k !== activeConvKey)
                          : [...prev, activeConvKey]
                      )
                    }
                    title={isStarred ? 'Remove from favorites' : 'Add to favorites'}
                  >
                    <StarIcon size={13} filled={isStarred} />
                  </button>
                </div>
              )}

              <span className="ln-breadcrumb-sep">/</span>

              {/* Durable Session Switcher Breadcrumb */}
              <div className="ln-breadcrumb-session-wrap" ref={sessionDropdownRef}>
                <button
                  type="button"
                  className="ag-chat-session-picker-btn"
                  onClick={() => setSessionPickerOpen((v) => !v)}
                  title="Switch or manage threads"
                >
                  <span
                    className={`ag-chat-session-dot ag-chat-session-dot--${sessionStatusTone}`}
                  />
                  <span className="ag-chat-session-picker-btn__title">
                    {currentSessionTitle}
                  </span>
                  {agentSessions.length > 0 && (
                    <span className="ag-chat-session-picker-btn__count">
                      {agentSessions.length}
                    </span>
                  )}
                  <ChevronDownIcon size={11} />
                </button>

                {renamingSessionId === effectiveSessionId ? (
                  <form
                    style={{ display: 'inline-flex', gap: '4px' }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleCommitSessionRename(effectiveSessionId);
                    }}
                  >
                    <input
                      type="text"
                      className="ag-dock-input"
                      style={{ height: '24px', width: '170px', padding: '0 8px' }}
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      autoFocus
                      onBlur={() => handleCommitSessionRename(effectiveSessionId)}
                    />
                  </form>
                ) : (
                  currentSessionMeta && (
                    <button
                      type="button"
                      className="ag-turn-footer__btn"
                      onClick={() => {
                        setRenameDraft(currentSessionMeta.name || '');
                        setRenamingSessionId(effectiveSessionId);
                      }}
                    >
                      Rename
                    </button>
                  )
                )}

                {currentDmAgent?.isCustom && (
                  <button
                    type="button"
                    className="ag-turn-footer__btn"
                    onClick={handleDeleteCurrentCustomAgent}
                    title="Delete custom agent"
                  >
                    Delete agent
                  </button>
                )}

                {sessionPickerOpen && (
                  <div className="ag-chat-session-dropdown">
                    <div className="ag-chat-session-dropdown__header">
                      <span>Threads</span>
                      <span>{agentSessions.length} saved</span>
                    </div>

                    {agentSessions.length === 0 ? (
                      <div className="ag-chat-session-dropdown__empty">
                        No saved threads yet. Send a message below to start one.
                      </div>
                    ) : (
                      agentSessions.map((sess) => {
                        const active = sess.session_id === effectiveSessionId;
                        const dotTone = sess.flags?.is_running ? 'running' : 'idle';
                        return (
                          <div
                            key={sess.session_id}
                            className={`ag-chat-session-item ${active ? 'is-active' : ''}`}
                          >
                            <button
                              type="button"
                              className="ag-chat-session-item__main"
                              onClick={() => handleSwitchSession(sess.session_id)}
                            >
                              <span
                                className={`ag-chat-session-dot ag-chat-session-dot--${dotTone}`}
                              />
                              <div className="ag-chat-session-item__texts">
                                <span className="ag-chat-session-item__name">
                                  {sess.name || `Thread ${sess.session_id.slice(0, 8)}`}
                                </span>
                                {sess.preview && (
                                  <span className="ag-chat-session-item__sub">
                                    {sess.preview}
                                  </span>
                                )}
                              </div>
                            </button>

                            <div className="ag-chat-session-item__actions">
                              <button
                                type="button"
                                className="ag-chat-icon-action"
                                onClick={(e) => handleTogglePinSession(sess, e)}
                                title={sess.pinned ? 'Unpin thread' : 'Pin thread'}
                              >
                                <StarIcon size={11} filled={Boolean(sess.pinned)} />
                              </button>
                              <button
                                type="button"
                                className="ag-chat-icon-action ag-chat-icon-action--danger"
                                onClick={(e) => handleDeleteSession(sess.session_id, e)}
                                title="Delete thread"
                              >
                                <CloseIcon size={11} />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="ln-header__right">
              <button
                type="button"
                className="ln-toolbar-btn"
                onClick={handleStartNewSession}
              >
                <PlusIcon size={12} />
                <span>New thread</span>
              </button>

              {attachedSubagentMembers.length > 0 && (
                <button
                  type="button"
                  className="ln-subagent-cluster"
                  onClick={() => handleOpenConfigSection('subagents')}
                  title={`Subagents (${attachedSubagentMembers.length}) — click to configure`}
                >
                  <div className="ln-subagent-cluster__dots">
                    {attachedSubagentMembers.slice(0, 4).map((m) => (
                      <span key={m.id} className="ln-subagent-cluster__chip">
                        {m.initials}
                      </span>
                    ))}
                  </div>
                  <span>{attachedSubagentMembers.length}</span>
                </button>
              )}

              <button
                type="button"
                className={`ln-icon-btn ${isDetailsOpen ? 'is-active' : ''}`}
                onClick={() => setIsDetailsOpen((v) => !v)}
                title="Toggle agent properties"
                aria-label="Toggle agent properties"
              >
                <InfoSidebarIcon size={15} />
              </button>
            </div>
          </header>

          {/* Centered Linear Conversation Stream */}
          <div className="ln-timeline">
            <div className="ln-thread-rail">
              {conversation.isEmpty && !conversation.isHydrating && currentDmAgent && (
                <div className="ln-hero">
                  <span
                    className="ln-agent-chip ln-agent-chip--md"
                    style={{ '--agent-color': currentDmAgent.color || '#5e6ad2' }}
                  >
                    {currentDmAgent.initials}
                  </span>
                  <h3 className="ln-hero__title">{currentDmAgent.name}</h3>
                  <p className="ln-hero__desc">
                    {currentDmAgent.description || currentDmAgent.role}
                  </p>
                  {Array.isArray(currentDmAgent.starterPrompts) &&
                    currentDmAgent.starterPrompts.length > 0 && (
                      <div className="ln-hero__prompts">
                        {currentDmAgent.starterPrompts.map((prompt, idx) => (
                          <button
                            key={idx}
                            type="button"
                            className="ln-hero__prompt-btn"
                            onClick={() => handleSendMessage(prompt)}
                          >
                            <span>{prompt}</span>
                          </button>
                        ))}
                      </div>
                    )}
                </div>
              )}

              {conversation.isHydrating ? (
                <div className="ln-loading-state" aria-label="Loading thread">
                  <div className="ln-skeleton-line" style={{ width: '38%' }} />
                  <div className="ln-skeleton-line" style={{ width: '76%' }} />
                  <div className="ln-skeleton-line" style={{ width: '58%' }} />
                </div>
              ) : (
                <div className="ln-turns">
                  {conversation.turns.map((turn) => (
                    <AgentaTurnRow
                      key={turn.id}
                      turn={turn}
                      agent={currentDmAgent}
                      waitingOnUser={conversation.hitlPending}
                      onRewind={conversation.busy ? null : handleRewindTurn}
                      onOpenFile={() => setIsDetailsOpen(true)}
                      onOpenMcpSetup={() => handleOpenConfigSection('mcp')}
                      onOpenModelSetup={() => handleOpenConfigSection('model')}
                    />
                  ))}
                  <div ref={messagesEndRef} />
                </div>
              )}
            </div>
          </div>

          {/* Stacked HITL Interaction Docks & Queued Messages */}
          <div className="ag-docks-stack">
            <AgentaQueuedMessagesDock
              queued={conversation.queuedInputs}
              editingId={conversation.editingQueueId}
              onSendNow={conversation.sendQueuedNow}
              onEdit={(item) => {
                const text = conversation.beginQueueEdit(item, composerText);
                setComposerText(text);
                setTimeout(() => composerInputRef.current?.focus(), 20);
              }}
              onCancelEdit={() => {
                const restored = conversation.cancelQueueEdit();
                setComposerText(restored || '');
              }}
              onRemove={conversation.removeQueuedInput}
            />

            <AgentaApprovalDock
              approvals={conversation.pendingApprovals}
              roster={agentsRoster}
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
              projectName={activeProjectName}
              connections={conversation.pendingConnections}
              onSettle={conversation.respondClientTool}
              onConnectedIntegration={handleConnectedIntegrationFromDock}
              onOpenIntegrationsDrawer={() => handleOpenConfigSection('integrations')}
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
              onOpenModelSetup={() => {
                if (typeof onOpenModelSelector === 'function') {
                  onOpenModelSelector();
                } else {
                  handleOpenConfigSection('model');
                }
              }}
              onRetryFailedText={(failedText) => {
                conversation.clearRefusalBanner();
                setComposerText(failedText);
                setTimeout(() => composerInputRef.current?.focus(), 20);
              }}
              onDismissRefusal={conversation.clearRefusalBanner}
            />

            <AgentaSendRefusalBanner
              refusalBanner={conversation.refusalBanner}
              onRetryFailedText={(failedText) => {
                conversation.clearRefusalBanner();
                setComposerText(failedText);
                setTimeout(() => composerInputRef.current?.focus(), 20);
              }}
              onDismissRefusal={conversation.clearRefusalBanner}
            />
          </div>

          {/* Linear Prompt Composer */}
          <div className="ln-composer-rail">
            <div
              className="ln-composer"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const dropped = Array.from(e.dataTransfer?.files || []);
                if (dropped.length > 0) {
                  setStagedFiles((prev) => [...prev, ...dropped]);
                }
              }}
            >
              {stagedFiles.length > 0 && (
                <div className="ag-composer-staged">
                  {stagedFiles.map((file, idx) => (
                    <span key={`${file.name}-${idx}`} className="ag-composer-staged-chip">
                      <PaperclipIcon size={11} />
                      <span>{file.name}</span>
                      <button
                        type="button"
                        className="ag-composer-staged-chip__remove"
                        onClick={() =>
                          setStagedFiles((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label={`Remove ${file.name}`}
                      >
                        <CloseIcon size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <textarea
                ref={composerInputRef}
                className="ln-composer__input"
                rows={2}
                placeholder={
                  conversation.editingQueueId
                    ? 'Edit queued message — press Return to save'
                    : conversation.hitlPending
                    ? `Reply to redirect ${currentDmAgent?.name || 'Agent'}…`
                    : conversation.busy
                    ? `Queue follow-up for ${currentDmAgent?.name || 'Agent'}…`
                    : `Ask ${currentDmAgent?.name || 'Agent'}…`
                }
                value={composerText}
                onChange={(e) => setComposerText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSendMessage();
                  }
                }}
              />

              <div className="ln-composer__bar">
                <div className="ln-composer__bar-left">
                  <button
                    type="button"
                    className="ln-composer__tool-btn"
                    onClick={() => fileInputRef.current?.click()}
                    title="Attach files"
                    aria-label="Attach files"
                  >
                    <PaperclipIcon size={13} />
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
                    className="ln-composer__tool-btn"
                    onClick={() =>
                      setComposerText(
                        (v) => `${v}@${currentDmAgent?.name || 'Chief of Staff'} `
                      )
                    }
                    title="Mention agent"
                    aria-label="Mention agent"
                  >
                    <AtSignIcon size={13} />
                  </button>
                  <button
                    type="button"
                    className="ln-composer__tool-btn"
                    onClick={() => setComposerText((v) => `${v}\`code\` `)}
                    title="Inline code"
                    aria-label="Inline code"
                  >
                    <CodeStudioIcon size={13} />
                  </button>

                  <span className="ln-composer__context">
                    {effectiveModelId
                      ? effectiveModelId.split('/').pop()
                      : activeProjectName}
                  </span>

                  <ReasoningEffortSelector
                    models={models}
                    selectedModel={effectiveModelId}
                    selectedEffort={reasoningEffort || liveSpec?.reasoningEffort}
                    onSelectEffort={onSelectReasoningEffort}
                  />
                  {typeof onSendTaskToEngineering === 'function' && composerText.trim() && (
                    <button
                      type="button"
                      className="ln-composer__studio-btn"
                      onClick={() => {
                        const text = composerText.trim();
                        setComposerText('');
                        onSendTaskToEngineering(activeProjectName, {
                          title: text.slice(0, 72),
                          description: text,
                        });
                      }}
                    >
                      <CodeStudioIcon size={11} />
                      <span>Send to Studio</span>
                    </button>
                  )}
                </div>

                <div className="ln-composer__bar-right">
                  {conversation.busy && !conversation.hitlPending && (
                    <button
                      type="button"
                      className="ag-dock-btn ag-dock-btn--danger"
                      onClick={conversation.stop}
                      disabled={conversation.stopping}
                      title="Stop running turn (Esc)"
                    >
                      <StopIcon size={10} />
                      <span>{conversation.stopping ? 'Stopping…' : 'Stop'}</span>
                    </button>
                  )}

                  <span className="ln-composer__hint">
                    {conversation.busy ? 'Return to queue' : 'Return'}
                  </span>

                  <button
                    type="button"
                    className="ln-composer__send-btn"
                    disabled={!composerText.trim() && stagedFiles.length === 0}
                    onClick={() => handleSendMessage()}
                    aria-label="Send message"
                  >
                    <span>
                      {conversation.editingQueueId
                        ? 'Save'
                        : conversation.busy
                        ? 'Queue'
                        : 'Send'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </main>
      )}

      {/* Full-Stage Shared Blackboard View (stays mounted when closed to poll badge metrics) */}
      <BlackboardPanel
        projectName={activeProjectName}
        companyAgents={agentsRoster}
        isReady={true}
        theme="dark"
        isOpen={isBlackboardOpen}
        onClose={() => setIsBlackboardOpen(false)}
        onMetricsUpdate={setBlackboardMetrics}
        onSendTaskToEngineering={(task) =>
          onSendTaskToEngineering?.(activeProjectName, task)
        }
        onOpenSpecialistChat={(specAgent, task) => {
          const matched =
            agentsRoster.find(
              (a) =>
                a.id === specAgent.id ||
                (specAgent.workflowId && a.workflowId === specAgent.workflowId)
            ) || agentsRoster[0];
          if (!matched) return;
          setIsBlackboardOpen(false);
          handleSelectConversation('dm', matched.id, specAgent.sessionId || null);
          if (task?.title) {
            const prompt = `Execute Blackboard Task "${task.title}"${
              task.description ? `:\n${task.description}` : ''
            }`;
            setComposerText(prompt);
            setTimeout(() => composerInputRef.current?.focus(), 40);
          }
        }}
      />

      {/* ====================================================================
          3. Right Properties Inspector (Linear Issue Properties Sidebar)
          ==================================================================== */}
      {isDetailsOpen && !isBlackboardOpen && (
        <AgentSpecPanel
          agent={currentDmAgent}
          companyName={companyDisplayName}
          projectName={activeProjectName}
          allAgents={agentsRoster}
          inheritedModelId={effectiveModelId}
          reasoningEffort={reasoningEffort || liveSpec?.reasoningEffort}
          onSelectReasoningEffort={onSelectReasoningEffort}
          models={models}
          onOpenModelSelector={onOpenModelSelector}
          isDrawer={true}
          onCloseDrawer={() => setIsDetailsOpen(false)}
          onSelectAgent={(id) => handleSelectConversation('dm', id)}
          refreshRevisionToken={specRefreshToken}
          externalSpec={liveSpec}
          onSpecChange={setLiveSpec}
          focusRequest={specFocusRequest}
          onPrefillChat={(text) => {
            setComposerText(text);
            setTimeout(() => composerInputRef.current?.focus(), 40);
          }}
          onSimulateRunInChat={(text) => {
            handleSendMessage(text);
          }}
        />
      )}

      {/* Create Specialist Agent Modal */}
      {showCreateAgentModal && (
        <div
          className="ag-spec-modal-backdrop"
          onClick={() => setShowCreateAgentModal(false)}
        >
          <div className="ag-spec-modal" onClick={(e) => e.stopPropagation()}>
            <div className="ag-spec-modal__header">
              <span className="ag-spec-modal__title">New specialist agent</span>
              <button
                type="button"
                className="ag-spec-modal__close"
                onClick={() => setShowCreateAgentModal(false)}
                aria-label="Close modal"
              >
                <CloseIcon size={14} />
              </button>
            </div>
            <form
              className="ag-spec-modal__body"
              style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
              onSubmit={handleCreateCustomAgent}
            >
              <div>
                <label style={{ display: 'block', fontSize: '12px', marginBottom: '5px', color: '#9ca0aa' }}>
                  Name
                </label>
                <input
                  type="text"
                  className="ag-dock-input"
                  placeholder="Security & Dependency Auditor"
                  value={newAgentName}
                  onChange={(e) => setNewAgentName(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', marginBottom: '5px', color: '#9ca0aa' }}>
                  Role
                </label>
                <input
                  type="text"
                  className="ag-dock-input"
                  placeholder="Audits pull requests, dependencies, and auth boundaries"
                  value={newAgentRole}
                  onChange={(e) => setNewAgentRole(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', marginBottom: '5px', color: '#9ca0aa' }}>
                  Team
                </label>
                <select
                  className="ag-dock-input"
                  value={newAgentCategory}
                  onChange={(e) => setNewAgentCategory(e.target.value)}
                >
                  <option value="Operations">Operations</option>
                  <option value="Product">Product</option>
                  <option value="Engineering">Engineering</option>
                  <option value="Marketing">Marketing</option>
                  <option value="Sales">Sales</option>
                  <option value="Support">Support</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', marginBottom: '5px', color: '#9ca0aa' }}>
                  Instructions (AGENTS.md, optional)
                </label>
                <textarea
                  className="ag-dock-input"
                  rows={4}
                  placeholder="Markdown instructions for this agent…"
                  value={newAgentInstructions}
                  onChange={(e) => setNewAgentInstructions(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
                <button
                  type="button"
                  className="ag-dock-btn"
                  onClick={() => setShowCreateAgentModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="ag-dock-btn ag-dock-btn--primary"
                  disabled={isCreatingAgent || !newAgentName.trim()}
                >
                  {isCreatingAgent ? 'Creating…' : 'Create agent'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
