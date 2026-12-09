import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { API_BASE_URL } from '../../config';
import './AgentSpecPanel.css';
import { bareModelId } from './AgentaModelPicker';
import ReasoningEffortSelector, { findModelInCatalog } from '../ReasoningEffortSelector';
import ModelSelector from '../ModelSelector';
import { InstructionsFileRow, InstructionsDrawer } from './AgentaInstructionsSection';
import {
  ToolManagementList,
  AgentIntegrationDrawer,
  IntegrationPermissionDrawer,
  DEFAULT_INTEGRATION_PERMISSIONS,
  buildIntegrationRows,
  upsertGatewayConnection,
  removeIntegrationRow,
  mergeToolPermission,
} from './AgentaIntegrationsSection';
import {
  SubagentList,
  AddSubagentDrawer,
  SubagentDetailDrawer,
  ensureSubagentReferencesInTools,
  selectSubagentTools,
  addSubagentReferenceToTools,
  removeSubagentReferenceBySlug,
  updateSubagentReferenceAtIndex,
  resolveAgentBySlug,
} from './AgentaSubagentsSection';
import { McpServersSectionBody } from './AgentaMcpSection';
import { AgentaSkillsSection } from './AgentaSkillsSection';
import {
  AgentaPermissionsSection,
  DEFAULT_PERMISSION_POLICY,
  isPermissionPolicy,
  formatRunnerPermissionSummary,
} from './AgentaPermissionsSection';
import {
  AgentaAdvancedDrawer,
  formatAdvancedSummary,
} from './AgentaAdvancedSection';
import { AgentaAutomationsSection } from './AgentaAutomationsSection';
import AgentaFilesSection from './AgentaFilesSection';

/* ==========================================================================
   Phosphor-matched 16px Icons from Agenta's AgentTemplateControl.tsx
   ========================================================================== */

const CpuIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M232,104a8,8,0,0,0-8-8H208V56a16,16,0,0,0-16-16H160V24a8,8,0,0,0-16,0V40H112V24a8,8,0,0,0-16,0V40H64A16,16,0,0,0,48,56V96H32a8,8,0,0,0,0,16H48v32H32a8,8,0,0,0,0,16H48v40a16,16,0,0,0,16,16H96v16a8,8,0,0,0,16,0V216h32v16a8,8,0,0,0,16,0V216h32a16,16,0,0,0,16-16V160h16a8,8,0,0,0,0-16H208V112h16A8,8,0,0,0,232,104ZM192,200H64V56H192V200Zm-32-96v48a8,8,0,0,1-8,8H104a8,8,0,0,1-8-8V104a8,8,0,0,1,8-8h48A8,8,0,0,1,160,104Zm-16,8H112v32h32V112Z" />
  </svg>
);

const FileTextIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216Zm-32-80a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,136Zm0,32a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,168Z" />
  </svg>
);

const WrenchIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M226.76,69a8,8,0,0,0-12.84-2.88l-40.3,37.19-17.23-3.7-3.7-17.23,37.19-40.3A8,8,0,0,0,187,29.24,72,72,0,0,0,88,96,72.34,72.34,0,0,0,94,124.94L33.79,177c-.15.12-.29.26-.43.39a32,32,0,0,0,45.26,45.26c.13-.14.27-.28.39-.43L131.06,162A72,72,0,0,0,232,96,71.56,71.56,0,0,0,226.76,69ZM160,152a56.14,56.14,0,0,1-27.07-7,8,8,0,0,0-9.92,1.77L67.11,211.51a16,16,0,0,1-22.62-22.62L109.18,133a8,8,0,0,0,1.77-9.92,56,56,0,0,1,58.25-81.31l-31.2,33.8a8,8,0,0,0-1.94,7.12l6,27.9a8,8,0,0,0,6.14,6.14l27.9,6a8,8,0,0,0,7.12-1.94l33.8-31.2A56.06,56.06,0,0,1,160,152Z" />
  </svg>
);

const RobotIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M200,48H136V16a8,8,0,0,0-16,0V48H56A32,32,0,0,0,24,80V192a32,32,0,0,0,32,32H200a32,32,0,0,0,32-32V80A32,32,0,0,0,200,48Zm16,144a16,16,0,0,1-16,16H56a16,16,0,0,1-16-16V80A16,16,0,0,1,56,64H200a16,16,0,0,1,16,16ZM108,116a12,12,0,1,1-12-12A12,12,0,0,1,108,116Zm64,0a12,12,0,1,1-12-12A12,12,0,0,1,172,116Zm-4,44H88a8,8,0,0,0,0,16h80a8,8,0,0,0,0-16Z" />
  </svg>
);

const PlugsIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M237.66,18.34a8,8,0,0,0-11.32,0L192,52.69,179.31,40a8,8,0,0,0-11.31,11.31l2,2-30.63,30.63a32,32,0,0,0,0,45.25l31.44,31.44a32,32,0,0,0,45.25,0L246.69,130l2,2A8,8,0,0,0,260,120.69L247.31,108l34.35-34.34A8,8,0,0,0,237.66,18.34ZM204.69,149.31a16,16,0,0,1-22.63,0L150.63,117.9a16,16,0,0,1,0-22.63L181.25,64.63l54.06,54.06ZM141.66,146.34a8,8,0,0,1,0,11.32L120,179.31l14.69,14.69a8,8,0,0,1-11.31,11.31l-2-2L90.75,233.94a32,32,0,0,1-45.25,0L14.06,202.5a32,32,0,0,1,0-45.25L44.69,126.63l-2-2A8,8,0,0,1,54,113.31L68.69,128l21.65-21.66a8,8,0,0,1,11.32,11.32L80,139.31l28.69,28.69,21.65-21.66A8,8,0,0,1,141.66,146.34ZM97.37,191.31,56.69,150.63,25.37,181.94a16,16,0,0,0,0,22.63L56.81,236a16,16,0,0,0,22.63,0Z" />
  </svg>
);

const GraduationCapIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M251.76,88.94l-120-64a8,8,0,0,0-7.52,0l-120,64a8,8,0,0,0,0,14.12L32,117.87v48.42a15.91,15.91,0,0,0,4.06,10.65C49.16,191.53,78.51,216,128,216a130,130,0,0,0,48-8.76V240a8,8,0,0,0,16,0V199.51a115.63,115.63,0,0,0,27.94-22.57A15.91,15.91,0,0,0,224,166.29V117.87l27.76-14.81a8,8,0,0,0,0-14.12ZM128,200c-43.27,0-68.72-21.14-80-33.71V126.4l76.24,40.66a8,8,0,0,0,7.52,0L176,143.47v46.34C163.4,195.69,147.52,200,128,200Zm80-33.75a97.83,97.83,0,0,1-16,14.25V134.93l16-8.53ZM188,118.94l-.22-.13-56-29.87a8,8,0,0,0-7.52,14.12L171,128l-43,22.93L25,96,128,41.07,231,96Z" />
  </svg>
);

const ShieldCheckIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M208,40H48A16,16,0,0,0,32,56v58.78c0,89.61,75.82,119.34,91,124.39a15.53,15.53,0,0,0,10,0c15.2-5.05,91-34.78,91-124.39V56A16,16,0,0,0,208,40Zm0,74.79c0,78.42-66.35,104.62-80,109.18-13.53-4.51-80-30.69-80-109.18V56H208ZM82.34,141.66a8,8,0,0,1,11.32-11.32L112,148.69l50.34-50.35a8,8,0,0,1,11.32,11.32l-56,56a8,8,0,0,1-11.32,0Z" />
  </svg>
);

const SlidersHorizontalIcon = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M40,88H73a32,32,0,0,0,62,0h81a8,8,0,0,0,0-16H135a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16Zm64-24A16,16,0,1,1,88,80,16,16,0,0,1,104,64ZM216,168H199a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16h97a32,32,0,0,0,62,0h17a8,8,0,0,0,0-16Zm-48,24a16,16,0,1,1,16-16A16,16,0,0,1,168,192Z" />
  </svg>
);

const PlusSmallIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const CaretDownIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const CaretRightIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

const SidebarToggleIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
    <line x1="15" y1="3" x2="15" y2="21" />
  </svg>
);

function buildDefaultAgentsMd(agent, companyName, projectName) {
  const companyLabel = companyName || projectName || 'Crbn';
  return `# ${agent?.name || 'Agent'} — ${companyLabel}

You are **${agent?.name || 'Agent'}** (${agent?.role || 'Autonomous Specialist'}) for **${companyLabel}**.

## Role & Mission
${agent?.description || agent?.role || 'Execute assigned domain tasks with high precision.'}

## Execution Rules
- **Ground Truth First**: Inspect \`company/PRODUCT_TRUTH.json\`, \`company/COMPANY.md\`, and live workspace files / read-only \`git log\` before drafting outputs.
- **Concrete Deliverables**: Produce implementation-ready artifacts, code diffs, or playbooks directly in the workspace folder.
- **Department Coordination**: Only invoke Subagents or external tools that are attached in your active configuration; otherwise coordinate via \`.tools/bin/blackboard\`.

## Starter Workflows
${(agent?.starterPrompts || []).map((p) => `- ${p}`).join('\n')}`;
}

/* ==========================================================================
   Main Component: AgentSpecPanel
   ========================================================================== */


const DEFAULT_WORKSPACE_TOOLS_CATALOG = [
  {
    id: 'blackboard',
    label: 'Blackboard & Events',
    description: 'Kanban tasks, checkouts, deliverables, Red-Gate approvals, daily spend, readiness, and event bus',
    alwaysOn: true,
  },
  {
    id: 'crbn_research',
    label: 'Market & Competitor Research',
    description: '21-channel competitor teardowns, [E#] evidence, Reddit/HN/YouTube/ProductHunt, ad library, and SERP',
  },
  {
    id: 'crbn_leads',
    label: 'Sales Pipeline & Lead Enrichment',
    description: 'Deduplicated ICP lead discovery, website contact/stack enrichment, and Sales Pipeline table CRUD',
  },
  {
    id: 'crbn_demo',
    label: 'Live App Demo & Inspector',
    description: 'Inspect live DOM routes, capture Retina screenshots, and record 16:9 / 9:16 demo videos',
  },
  {
    id: 'crbn_media',
    label: 'Media & Video Studio',
    description: 'Branded social cards, 4:5 PNG/PDF carousels, Gemini TTS/music/visuals, and story videos',
  },
  {
    id: 'crbn_engineering',
    label: 'Engineering Handoff',
    description: 'Dispatch scoped coding and bug-fix tasks to the local Engineering Agent',
  },
];

const ROLE_DEFAULT_WORKSPACE_TOOLS = {
  ops: ['blackboard', 'crbn_engineering', 'crbn_research'],
  product: ['blackboard', 'crbn_engineering', 'crbn_research'],
  growth: [
    'blackboard',
    'crbn_engineering',
    'crbn_demo',
    'crbn_media',
    'crbn_research',
    'crbn_leads',
  ],
  sales: ['blackboard', 'crbn_research', 'crbn_leads'],
  support: ['blackboard', 'crbn_engineering', 'crbn_research', 'crbn_demo'],
  finance: ['blackboard'],
  qa: ['blackboard', 'crbn_engineering', 'crbn_demo'],
  copywriter: ['blackboard', 'crbn_research'],
  creative: ['blackboard', 'crbn_demo', 'crbn_media'],
  changelog: ['blackboard'],
};
function resolveFallbackWorkspaceTools(agentId) {
  const key = String(agentId || 'ops').trim().toLowerCase();
  return ROLE_DEFAULT_WORKSPACE_TOOLS[key] || ['blackboard'];
}

function TerminalBoxIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
      <path d="M216,40H40A16,16,0,0,0,24,56V200a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40Zm0,160H40V56H216V200ZM80,128,117.66,90.34a8,8,0,0,0-11.32-11.31l-43.31,43.31a8,8,0,0,0,0,11.32l43.31,43.31a8,8,0,0,0,11.32-11.31ZM192,160a8,8,0,0,1-8,8H136a8,8,0,0,1,0-16h48A8,8,0,0,1,192,160Z" />
    </svg>
  );
}
export default function AgentSpecPanel({
  agent,
  companyName,
  projectName,
  allAgents = [],
  inheritedModelId = '',
  reasoningEffort = null,
  onSelectReasoningEffort: _onSelectReasoningEffort = null,
  models = [],
  providers = [],
  onRefreshModels = null,
  onOpenModelSelector: _onOpenModelSelector = null,
  isDrawer = false,
  onCloseDrawer,
  onSelectAgent,
  onPrefillChat,
  onSimulateRunInChat,
  refreshRevisionToken = 0,
  externalSpec = null,
  onSpecChange = null,
  agentSpecSyncEvent = null,
  onUserSpecMutated = null,
  focusRequest = null,
}) {
  const agentId = agent?.id || 'ops';
  const storageKey = `80degrees_agent_spec_v1_${projectName || 'default'}_${agentId}`;

  const agentRef = useRef(agent);
  agentRef.current = agent;
  const companyNameRef = useRef(companyName);
  companyNameRef.current = companyName;
  const externalSpecRef = useRef(externalSpec);
  externalSpecRef.current = externalSpec;
  const onSpecChangeRef = useRef(onSpecChange);
  onSpecChangeRef.current = onSpecChange;
  const onUserSpecMutatedRef = useRef(onUserSpecMutated);
  onUserSpecMutatedRef.current = onUserSpecMutated;
  const saveSeqRef = useRef(0);
  const [saveStatus, setSaveStatus] = useState('idle');
  const [isModelPickerOpen, setIsModelPickerOpen] = useState(false);
  const [specState, setSpecState] = useState(() =>
    externalSpec && externalSpec.agentId === agentId ? externalSpec : null
  );

  // Sync from authoritative backend / Agenta workflow revision (never let stale localStorage override server)
  useEffect(() => {
    const curAgent = agentRef.current;
    const curCompanyName = companyNameRef.current;
    const fallbackSpec = {
      agentId,
      modelId: '',
      agentsMd: buildDefaultAgentsMd(curAgent, curCompanyName, projectName),
      hasConfiguredTools: false,
      tools: [],
      integrations: [],
      subagents: null,
      mcpServers: [],
      skills: [],
      workspaceTools: resolveFallbackWorkspaceTools(agentId),
      workspaceToolsCatalog: DEFAULT_WORKSPACE_TOOLS_CATALOG,
      permissionPolicy: 'allow',
      customSecrets: [],
      automations: [],
      files: [],
    };
    setSpecState((prev) => {
      if (prev && prev.agentId === agentId) return prev;
      if (externalSpecRef.current && externalSpecRef.current.agentId === agentId) {
        return { ...fallbackSpec, ...externalSpecRef.current };
      }
      return fallbackSpec;
    });
    try {
      localStorage.removeItem(storageKey);
    } catch {}

    if (!projectName || !agentId) return;
    let cancelled = false;
    const fetchSeqAtStart = saveSeqRef.current;
    fetch(
      `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/agents/${encodeURIComponent(agentId)}/spec`
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.spec || saveSeqRef.current !== fetchSeqAtStart) return;
        const remote = data.spec;
        setSpecState((prev) => {
          const current = prev || fallbackSpec;
          const mergedFiles = Array.isArray(remote.files) ? remote.files : current.files || [];
          const remoteHasTools = Boolean(remote.hasConfiguredTools);
          const resolvedSubagents = Array.isArray(remote.subagents)
            ? remote.subagents
            : remoteHasTools
            ? []
            : Array.isArray(current.subagents)
            ? current.subagents
            : [];
          const next = {
            ...current,
            agentId: remote.agentId || agentId,
            workflowVariantId: remote.workflowVariantId ?? current.workflowVariantId ?? null,
            workflowRevisionId: remote.workflowRevisionId ?? current.workflowRevisionId ?? null,
            modelId: remote.modelId || current.modelId,
            hasCustomModel: Boolean(remote.hasCustomModel),
            defaultModelId: remote.defaultModelId ?? current.defaultModelId ?? null,
            reasoningEffort: remote.reasoningEffort ?? current.reasoningEffort ?? null,
            provider: remote.provider ?? current.provider ?? null,
            mode: remote.mode || current.mode || 'agenta',
            slug: remote.slug ?? current.slug ?? null,
            namespace: remote.namespace ?? current.namespace ?? null,
            harness: remote.harness || current.harness || 'pi_core',
            llm: remote.llm || current.llm || null,
            agentsMd: remote.agentsMd ?? current.agentsMd,
            hasConfiguredTools: remoteHasTools || Boolean(current.hasConfiguredTools),
            tools: Array.isArray(remote.tools) ? remote.tools : current.tools || [],
            integrations: Array.isArray(remote.integrations)
              ? remote.integrations
              : current.integrations || [],
            subagents: resolvedSubagents,
            mcpServers: Array.isArray(remote.mcpServers)
              ? remote.mcpServers
              : current.mcpServers || [],
            skills: Array.isArray(remote.skills) ? remote.skills : current.skills || [],
            workspaceTools: Array.isArray(remote.workspaceTools)
              ? remote.workspaceTools
              : current.workspaceTools || resolveFallbackWorkspaceTools(agentId),
            workspaceToolsCatalog: Array.isArray(remote.workspaceToolsCatalog)
              ? remote.workspaceToolsCatalog
              : current.workspaceToolsCatalog || DEFAULT_WORKSPACE_TOOLS_CATALOG,
            permissionPolicy: remote.permissionPolicy || current.permissionPolicy,
            sandboxKind: remote.sandboxKind || current.sandboxKind || 'inprocess',
            customSecrets: Array.isArray(remote.customSecrets)
              ? remote.customSecrets
              : current.customSecrets || [],
            vaultSecrets: Array.isArray(remote.vaultSecrets)
              ? remote.vaultSecrets
              : current.vaultSecrets || [],
            buildKit: remote.buildKit ?? current.buildKit ?? null,
            automations: Array.isArray(remote.automations)
              ? remote.automations
              : current.automations || [],
            files: mergedFiles,
          };
          return next;
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [storageKey, agentId, projectName, refreshRevisionToken]);

  useEffect(() => {
    if (specState && typeof onSpecChangeRef.current === 'function') {
      onSpecChangeRef.current(specState);
    }
  }, [specState]);

  useEffect(() => {
    if (
      !agentSpecSyncEvent ||
      agentSpecSyncEvent.source === 'panel' ||
      !agentSpecSyncEvent.agentId ||
      String(agentSpecSyncEvent.agentId).toLowerCase() !== String(agentId).toLowerCase() ||
      !agentSpecSyncEvent.spec
    ) {
      return;
    }
    setSpecState((prev) => ({
      ...(prev || {}),
      ...agentSpecSyncEvent.spec,
      agentId,
    }));
  }, [agentSpecSyncEvent, agentId]);

  const updateSpec = useCallback(
    (updater) => {
      const mySeq = ++saveSeqRef.current;
      setSaveStatus('saving');
      setSpecState((prev) => {
        const base = prev || {
          modelId: '',
          agentsMd: buildDefaultAgentsMd(agent, companyName, projectName),
          hasConfiguredTools: true,
          tools: [],
          integrations: [],
          subagents: [],
          mcpServers: [],
          skills: [],
          permissionPolicy: 'allow',
          sandboxKind: 'local',
          customSecrets: [],
          automations: [],
          files: [],
        };
        const patched = typeof updater === 'function' ? updater(base) : { ...base, ...updater };
        const next = {
          ...patched,
          agentId: agent?.id || patched.agentId || 'ops',
          hasConfiguredTools:
            Array.isArray(patched.tools) || Boolean(patched.hasConfiguredTools),
        };
        // Authoritative state lives on backend `/spec`; do not write shadow copies to localStorage
        if (typeof onUserSpecMutatedRef.current === 'function') {
          onUserSpecMutatedRef.current(next.agentId, next);
        }

        if (projectName && agent?.id) {
          fetch(
            `${API_BASE_URL}/api/projects/${encodeURIComponent(
              projectName
            )}/company/agents/${encodeURIComponent(agent.id)}/spec`,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                modelId: next.modelId,
                provider: next.provider,
                mode: next.mode,
                slug: next.slug,
                namespace: next.namespace,
                harness: next.harness,
                llm: next.llm,
                reasoningEffort: next.reasoningEffort,
                agentsMd: next.agentsMd,
                tools: next.tools,
                integrations: next.integrations,
                subagents: next.subagents,
                mcpServers: next.mcpServers,
                skills: next.skills,
                permissionPolicy: next.permissionPolicy,
                runner: next.runner,
                sandboxKind: next.sandboxKind,
                customSecrets: next.customSecrets,
                buildKit: next.buildKit,
                ...(next.newVaultSecret ? { newVaultSecret: next.newVaultSecret } : {}),
                automations: next.automations,
              }),
            }
          )
            .then(async (res) => {
              const payload = res.ok ? await res.json().catch(() => null) : null;
              if (saveSeqRef.current === mySeq) {
                setSaveStatus(res.ok ? 'saved' : 'error');
                if (payload?.spec) {
                  setSpecState((cur) => ({
                    ...(cur || {}),
                    ...payload.spec,
                    agentId: agent?.id || payload.spec.agentId || 'ops',
                  }));
                  if (typeof onUserSpecMutatedRef.current === 'function') {
                    onUserSpecMutatedRef.current(
                      agent?.id || payload.spec.agentId || 'ops',
                      payload.spec
                    );
                  }
                }
              }
            })
            .catch(() => {
              if (saveSeqRef.current === mySeq) {
                setSaveStatus('error');
              }
            });
        }
        return next;
      });
    },
    [agent, companyName, projectName]
  );

  // Accordion open state (matches Agenta defaultOpen rules)
  const [openSections, setOpenSections] = useState({
    model: true,
    instructions: true,
    workspaceTools: true,
    integrations: true,
    subagents: true,
    mcp: true,
    skills: true,
    permissions: true,
    advanced: false,
  });

  // Inline add popovers / drawers state
  const [editingInstruction, setEditingInstruction] = useState(null);
  const [instructionDraft, setInstructionDraft] = useState('');
  const [instructionOriginal, setInstructionOriginal] = useState('');
  const openInstruction = useCallback((filename, content) => {
    setInstructionDraft(content);
    setInstructionOriginal(content);
    setEditingInstruction({ filename });
  }, []);
  const instructionDirty = instructionDraft !== instructionOriginal;
  const [integrationDrawerOpen, setIntegrationDrawerOpen] = useState(false);
  const [permissionTarget, setPermissionTarget] = useState(null);
  const [workspaceConnections, setWorkspaceConnections] = useState([]);
  const [showAddSubagent, setShowAddSubagent] = useState(false);
  const [editingSubagent, setEditingSubagent] = useState(null);
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [mcpEndpoints, setMcpEndpoints] = useState([]);
  const [mcpSecrets, setMcpSecrets] = useState([]);
  const [showAddSkill, setShowAddSkill] = useState(false);
  const [showAdvancedDrawer, setShowAdvancedDrawer] = useState(false);

  useEffect(() => {
    if (!focusRequest?.section) return;
    if (focusRequest.section === 'model') {
      setOpenSections((prev) => ({ ...prev, model: true }));
    } else if (focusRequest.section === 'mcp') {
      setOpenSections((prev) => ({ ...prev, mcp: true }));
      setShowAddMcp(true);
    } else if (focusRequest.section === 'integrations') {
      setOpenSections((prev) => ({ ...prev, integrations: true }));
      setIntegrationDrawerOpen(true);
    } else if (focusRequest.section === 'subagents') {
      setOpenSections((prev) => ({ ...prev, subagents: true }));
    }
  }, [focusRequest]);
  const refreshConnections = useCallback(() => {
    if (!projectName) return;
    fetch(
      `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/tools/connections/query`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.connections)) {
          setWorkspaceConnections(data.connections);
        }
      })
      .catch(() => {});
  }, [projectName]);

  const refreshMcp = useCallback(async () => {
    if (!projectName) return;
    const base = `${API_BASE_URL}/api/projects/${encodeURIComponent(
      projectName
    )}/company/mcp`;
    try {
      const [epRes, secRes] = await Promise.all([
        fetch(`${base}/endpoints/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }).catch(() => null),
        fetch(`${base}/secrets`).catch(() => null),
      ]);
      if (epRes && epRes.ok) {
        const epData = await epRes.json().catch(() => null);
        if (Array.isArray(epData?.endpoints)) {
          setMcpEndpoints(epData.endpoints);
        }
      }
      if (secRes && secRes.ok) {
        const secData = await secRes.json().catch(() => null);
        if (Array.isArray(secData?.secrets)) {
          setMcpSecrets(secData.secrets);
        }
      }
    } catch {}
  }, [projectName]);

  useEffect(() => {
    refreshMcp();
  }, [refreshMcp]);

  useEffect(() => {
    refreshConnections();
  }, [refreshConnections]);

  const toggleSection = (key) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const currentSpec = specState || {
    modelId: '',
    agentsMd: buildDefaultAgentsMd(agent, companyName, projectName),
    integrations: [],
    subagents: [],
    mcpServers: [],
    skills: [],
    workspaceTools: resolveFallbackWorkspaceTools(agentId),
    workspaceToolsCatalog: DEFAULT_WORKSPACE_TOOLS_CATALOG,
    permissionPolicy: 'allow',
    customSecrets: [],
    automations: [],
    files: [],
  };
  const currentRunnerPermission = isPermissionPolicy(currentSpec.permissionPolicy)
    ? currentSpec.permissionPolicy
    : isPermissionPolicy(currentSpec.runner?.permissions?.default)
    ? currentSpec.runner.permissions.default
    : DEFAULT_PERMISSION_POLICY;
  const runnerPermissionSummary = formatRunnerPermissionSummary(currentRunnerPermission);
  const defaultAgentsMd = useMemo(
    () => buildDefaultAgentsMd(agent, companyName, projectName),
    [agent, companyName, projectName]
  );
  const agentsMdContent = currentSpec.agentsMd ?? defaultAgentsMd;
  const isInstructionsEdited =
    typeof currentSpec.agentsMd === 'string' &&
    currentSpec.agentsMd.trim() !== defaultAgentsMd.trim();

  const rawToolsList = useMemo(() => {
    if (Array.isArray(currentSpec.tools)) {
      return currentSpec.tools;
    }
    if (Array.isArray(currentSpec.integrations) && currentSpec.integrations.length > 0) {
      return currentSpec.integrations;
    }
    return [];
  }, [currentSpec.tools, currentSpec.integrations]);

  const toolsList = useMemo(
    () =>
      currentSpec.hasConfiguredTools
        ? rawToolsList
        : ensureSubagentReferencesInTools(
            rawToolsList,
            currentSpec.subagents,
            allAgents
          ),
    [rawToolsList, currentSpec.hasConfiguredTools, currentSpec.subagents, allAgents]
  );

  const integrationRows = useMemo(
    () => buildIntegrationRows(toolsList),
    [toolsList]
  );

  const handleAddIntegration = useCallback(
    (target, connectionSlug) => {
      const existingRow = integrationRows.find(
        (r) => r.provider === target.provider && r.integration === target.integration
      );
      const nextTools = upsertGatewayConnection(toolsList, {
        provider: target.provider,
        integration: target.integration,
        connection: connectionSlug,
        permissions:
          existingRow?.entry?.permissions || { ...DEFAULT_INTEGRATION_PERMISSIONS },
      });
      updateSpec({ tools: nextTools, integrations: nextTools });
    },
    [integrationRows, toolsList, updateSpec]
  );

  const handleAddPersonalIntegration = useCallback(
    (target) => {
      const existingRow = integrationRows.find(
        (r) => r.provider === target.provider && r.integration === target.integration
      );
      const nextTools = upsertGatewayConnection(toolsList, {
        provider: target.provider,
        integration: target.integration,
        connection: '',
        accountSource: 'user',
        permissions:
          existingRow?.entry?.permissions || { ...DEFAULT_INTEGRATION_PERMISSIONS },
      });
      updateSpec({ tools: nextTools, integrations: nextTools });
    },
    [integrationRows, toolsList, updateSpec]
  );

  const handleRemoveIntegration = useCallback(
    (row) => {
      const nextTools = removeIntegrationRow(toolsList, {
        provider: row.provider,
        integration: row.integration,
      });
      updateSpec({ tools: nextTools, integrations: nextTools });
    },
    [toolsList, updateSpec]
  );

  const activePermissionRow = useMemo(() => {
    if (!permissionTarget) return null;
    return (
      integrationRows.find(
        (r) =>
          r.provider === permissionTarget.provider &&
          r.integration === permissionTarget.integration
      ) || null
    );
  }, [permissionTarget, integrationRows]);
  const subagentEntries = useMemo(
    () => selectSubagentTools(toolsList),
    [toolsList]
  );

  const savedSubagentSlugs = useMemo(
    () => subagentEntries.map((e) => e.slug).filter(Boolean),
    [subagentEntries]
  );

  const syncSubagentTools = useCallback(
    (nextTools) => {
      const nextEntries = selectSubagentTools(nextTools);
      const nextSubagentIds = nextEntries
        .map((e) => {
          const matched = resolveAgentBySlug(e.slug, allAgents);
          return matched ? matched.id : e.slug;
        })
        .filter(Boolean);
      updateSpec({
        tools: nextTools,
        subagents: nextSubagentIds,
      });
    },
    [allAgents, updateSpec]
  );

  const handleAddSubagentOption = useCallback(
    (option) => {
      const nextTools = addSubagentReferenceToTools(toolsList, {
        slug: option.id,
        description: option.description,
      });
      syncSubagentTools(nextTools);
    },
    [toolsList, syncSubagentTools]
  );

  const handleRemoveSubagentSlug = useCallback(
    (slug, agentId) => {
      let nextTools = removeSubagentReferenceBySlug(toolsList, slug);
      if (agentId && agentId !== slug) {
        nextTools = removeSubagentReferenceBySlug(nextTools, agentId);
      }
      syncSubagentTools(nextTools);
      setEditingSubagent((prev) =>
        prev && (prev.item?.slug === slug || prev.resolvedAgent?.id === agentId)
          ? null
          : prev
      );
    },
    [toolsList, syncSubagentTools]
  );

  const handleRemoveSubagentAtIndex = useCallback(
    (index, slug) => {
      const nextTools = toolsList.filter((_, idx) => idx !== index);
      syncSubagentTools(nextTools);
      setEditingSubagent((prev) =>
        prev && (prev.index === index || prev.item?.slug === slug) ? null : prev
      );
    },
    [toolsList, syncSubagentTools]
  );
  return (
    <div className={`ag-spec-panel ${isDrawer ? 'ag-spec-panel--drawer' : 'ag-spec-panel--stage'}`}>
      {/* ====================================================================
          80degrees Native Side Panel Header
          ==================================================================== */}
      <div className="ag-spec-top-header">
        <div className="ag-spec-top-header__identity">
          <span
            className="ag-spec-top-header__avatar"
            style={{ '--agent-color': agent?.color || '#5e6ad2' }}
          >
            {agent?.initials || 'AG'}
          </span>
          <div className="ag-spec-top-header__titles">
            <span className="ag-spec-top-header__name">
              {agent?.name || 'Properties'}
            </span>
            <span className="ag-spec-top-header__sub">
              {saveStatus === 'saving'
                ? 'Saving…'
                : saveStatus === 'saved'
                ? 'Saved'
                : saveStatus === 'error'
                ? 'Save failed'
                : 'Properties'}
            </span>
          </div>
        </div>
        {isDrawer && typeof onCloseDrawer === 'function' && (
          <button
            type="button"
            className="ag-spec-region-bar__icon-btn"
            onClick={onCloseDrawer}
            title="Close Configuration"
            aria-label="Close Configuration"
          >
            <SidebarToggleIcon size={15} />
          </button>
        )}
      </div>

      <div className="ag-spec-scroll">
        <div className="ag-spec-sections">
          {/* 1. Model Section (Per-Agent Model Selection with Initial Workspace Default Inheritance) */}
          {(() => {
            const effectiveId = String(
              currentSpec.modelId || currentSpec.defaultModelId || inheritedModelId || ''
            ).trim();
            const matchedModel = findModelInCatalog(models, effectiveId);
            const displayLabel =
              matchedModel?.name ||
              bareModelId(effectiveId, currentSpec.provider) ||
              'No model selected';
            const providerLabel =
              matchedModel?.provider_label ||
              (effectiveId.includes('/') ? effectiveId.split('/')[0] : null);

            return (
              <div className={`ag-spec-section ${openSections.model ? 'is-open' : ''}`}>
                <button
                  type="button"
                  className="ag-spec-section__header"
                  onClick={() => toggleSection('model')}
                >
                  <span className="ag-spec-section__left">
                    <span className="ag-spec-section__icon">
                      <CpuIcon size={16} />
                    </span>
                    <span className="ag-spec-section__title">Model</span>
                  </span>
                  <span className="ag-spec-section__right">
                    <span className="ag-spec-section__summary">{displayLabel}</span>
                    <span
                      className={`ag-spec-section__caret ${openSections.model ? 'is-open' : ''}`}
                    >
                      <CaretDownIcon size={13} />
                    </span>
                  </span>
                </button>

                {openSections.model && (
                  <div className="ag-spec-section__body">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        padding: '8px 10px',
                        borderRadius: '6px',
                        background: 'var(--app-surface)',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: '12.5px',
                            fontWeight: 500,
                            color: 'var(--ink)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {displayLabel}
                        </div>
                        <div
                          style={{
                            fontSize: '11px',
                            color: 'var(--ink-3)',
                            marginTop: '2px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {effectiveId
                            ? `${providerLabel ? `${providerLabel} · ` : ''}${
                                currentSpec.hasCustomModel
                                  ? `Custom for ${agent?.name || 'this agent'}`
                                  : 'Default workspace model'
                              }`
                            : 'Select a model for this agent'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                        <ReasoningEffortSelector
                          modelObj={matchedModel}
                          models={models}
                          selectedModel={effectiveId}
                          selectedEffort={currentSpec.reasoningEffort || reasoningEffort}
                          onSelectEffort={(eff) => updateSpec({ reasoningEffort: eff || '' })}
                        />
                        {currentSpec.hasCustomModel &&
                          currentSpec.defaultModelId &&
                          currentSpec.modelId !== currentSpec.defaultModelId && (
                            <button
                              type="button"
                              className="ag-dock-btn"
                              onClick={() =>
                                updateSpec({ modelId: '', hasCustomModel: false, llm: null })
                              }
                              title="Revert this agent to the default workspace model"
                            >
                              Default
                            </button>
                          )}
                        <button
                          type="button"
                          className="ag-dock-btn"
                          onClick={() => setIsModelPickerOpen(true)}
                        >
                          {effectiveId ? 'Change' : 'Select'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* 2. Instructions Section */}
          <div className={`ag-spec-section ${openSections.instructions ? 'is-open' : ''}`}>
            <button
              type="button"
              className="ag-spec-section__header"
              onClick={() => toggleSection('instructions')}
            >
              <span className="ag-spec-section__left">
                <span className="ag-spec-section__icon">
                  <FileTextIcon size={16} />
                </span>
                <span className="ag-spec-section__title">Instructions</span>
              </span>
              <span className="ag-spec-section__right">
                <span
                  className={`ag-spec-section__caret ${openSections.instructions ? 'is-open' : ''}`}
                >
                  <CaretDownIcon size={13} />
                </span>
              </span>
            </button>

            {openSections.instructions && (
              <div className="ag-spec-section__body">
                <InstructionsFileRow
                  filename="AGENTS.md"
                  content={agentsMdContent}
                  onOpen={() => openInstruction('AGENTS.md', agentsMdContent)}
                  isEdited={isInstructionsEdited}
                  onRevert={() => updateSpec({ agentsMd: defaultAgentsMd })}
                />
              </div>
            )}
          </div>

          {/* 2.5 Workspace Tools Section (Built-in 80degrees Capabilities) */}
          {(() => {
            const catalog =
              Array.isArray(currentSpec.workspaceToolsCatalog) &&
              currentSpec.workspaceToolsCatalog.length > 0
                ? currentSpec.workspaceToolsCatalog
                : DEFAULT_WORKSPACE_TOOLS_CATALOG;
            const enabledList = Array.isArray(currentSpec.workspaceTools)
              ? currentSpec.workspaceTools
              : resolveFallbackWorkspaceTools(agentId);
            const enabledSet = new Set(['blackboard', ...enabledList]);
            const enabledCount = catalog.filter((entry) => enabledSet.has(entry.id)).length;
            const handleToggleWorkspaceTool = (toolId, alwaysOn) => {
              if (alwaysOn || toolId === 'blackboard') return;
              const nextSet = new Set(enabledSet);
              if (nextSet.has(toolId)) {
                nextSet.delete(toolId);
              } else {
                nextSet.add(toolId);
              }
              nextSet.add('blackboard');
              const orderedNext = catalog
                .map((item) => item.id)
                .filter((id) => nextSet.has(id));
              updateSpec({ workspaceTools: orderedNext });
            };
            return (
              <div
                className={`ag-spec-section ${openSections.workspaceTools ? 'is-open' : ''}`}
                data-testid="agent-spec-workspace-tools-section"
              >
                <div className="ag-spec-section__header-row">
                  <button
                    type="button"
                    className="ag-spec-section__header-main"
                    onClick={() => toggleSection('workspaceTools')}
                  >
                    <span className="ag-spec-section__left">
                      <span className="ag-spec-section__icon">
                        <TerminalBoxIcon size={16} />
                      </span>
                      <span className="ag-spec-section__title">Workspace tools</span>
                    </span>
                  </button>
                  <div className="ag-spec-section__right">
                    <span className="ag-spec-section__summary">
                      {enabledCount} of {catalog.length} enabled
                    </span>
                    <button
                      type="button"
                      className="ag-spec-section__caret-btn"
                      onClick={() => toggleSection('workspaceTools')}
                      aria-label="Toggle Workspace tools"
                    >
                      <span
                        className={`ag-spec-section__caret ${
                          openSections.workspaceTools ? 'is-open' : ''
                        }`}
                      >
                        <CaretDownIcon size={13} />
                      </span>
                    </button>
                  </div>
                </div>

                {openSections.workspaceTools && (
                  <div className="ag-spec-section__body">
                    <div className="ag-ws-tools-list">
                      {catalog.map((item) => {
                        const isOn = Boolean(item.alwaysOn) || enabledSet.has(item.id);
                        const isLocked = Boolean(item.alwaysOn) || item.id === 'blackboard';
                        return (
                          <div
                            key={item.id}
                            className={`ag-ws-tool-row ${isOn ? 'is-enabled' : ''}`}
                            data-tool-id={item.id}
                          >
                            <div className="ag-ws-tool-row__info">
                              <div className="ag-ws-tool-row__title-line">
                                <span className="ag-ws-tool-row__label">{item.label}</span>
                                <code className="ag-ws-tool-row__slug">{item.id}</code>
                              </div>
                              <span className="ag-ws-tool-row__desc">{item.description}</span>
                            </div>
                            {isLocked ? (
                              <span
                                className="ag-ws-tool-row__always-on"
                                title="Required for task coordination, deliverables, and Red-Gate approvals"
                              >
                                Core
                              </span>
                            ) : (
                              <button
                                type="button"
                                role="switch"
                                aria-checked={isOn}
                                aria-label={`Toggle ${item.label}`}
                                className={`ag-ws-tool-switch ${isOn ? 'is-on' : ''}`}
                                onClick={() => handleToggleWorkspaceTool(item.id, isLocked)}
                              >
                                <span className="ag-ws-tool-switch__thumb" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* 3. Integrations Section */}
          <div className={`ag-spec-section ${openSections.integrations ? 'is-open' : ''}`}>
            <div className="ag-spec-section__header-row">
              <button
                type="button"
                className="ag-spec-section__header-main"
                onClick={() => toggleSection('integrations')}
              >
                <span className="ag-spec-section__left">
                  <span className="ag-spec-section__icon">
                    <WrenchIcon size={16} />
                  </span>
                  <span className="ag-spec-section__title">Integrations</span>
                </span>
              </button>
              <div className="ag-spec-section__right">
                {integrationRows.length > 0 && (
                  <span className="ag-spec-section__summary">
                    {integrationRows.length}{' '}
                    {integrationRows.length === 1 ? 'integration' : 'integrations'}
                  </span>
                )}
                <button
                  type="button"
                  className="ag-spec-section__add-btn"
                  onClick={() => {
                    setOpenSections((p) => ({ ...p, integrations: true }));
                    setIntegrationDrawerOpen(true);
                  }}
                  title="Add integration"
                  aria-label="Add integration"
                >
                  <PlusSmallIcon size={14} />
                </button>
                <button
                  type="button"
                  className="ag-spec-section__caret-btn"
                  onClick={() => toggleSection('integrations')}
                  aria-label="Toggle Integrations"
                >
                  <span
                    className={`ag-spec-section__caret ${
                      openSections.integrations ? 'is-open' : ''
                    }`}
                  >
                    <CaretDownIcon size={13} />
                  </span>
                </button>
              </div>
            </div>

            {openSections.integrations && (
              <div className="ag-spec-section__body">
                <ToolManagementList
                  projectName={projectName}
                  integrationRows={integrationRows}
                  connections={workspaceConnections}
                  onOpenIntegration={(row) =>
                    setPermissionTarget({
                      provider: row.provider,
                      integration: row.integration,
                    })
                  }
                  onRemoveIntegration={handleRemoveIntegration}
                />
              </div>
            )}
          </div>

          {/* 4. Subagents Section */}
          <div className={`ag-spec-section ${openSections.subagents ? 'is-open' : ''}`}>
            <div className="ag-spec-section__header-row">
              <button
                type="button"
                className="ag-spec-section__header-main"
                onClick={() => toggleSection('subagents')}
              >
                <span className="ag-spec-section__left">
                  <span className="ag-spec-section__icon">
                    <RobotIcon size={16} />
                  </span>
                  <span className="ag-spec-section__title">Subagents</span>
                </span>
              </button>
              <div className="ag-spec-section__right">
                {subagentEntries.length > 0 && (
                  <span className="ag-spec-section__summary">
                    {subagentEntries.length}{' '}
                    {subagentEntries.length === 1 ? 'subagent' : 'subagents'}
                  </span>
                )}
                <button
                  type="button"
                  className="ag-spec-section__add-btn"
                  onClick={() => {
                    setOpenSections((p) => ({ ...p, subagents: true }));
                    setShowAddSubagent(true);
                  }}
                  title="Add subagent"
                  aria-label="Add subagent"
                >
                  <PlusSmallIcon size={14} />
                </button>
                <button
                  type="button"
                  className="ag-spec-section__caret-btn"
                  onClick={() => toggleSection('subagents')}
                  aria-label="Toggle Subagents"
                >
                  <span
                    className={`ag-spec-section__caret ${openSections.subagents ? 'is-open' : ''}`}
                  >
                    <CaretDownIcon size={13} />
                  </span>
                </button>
              </div>
            </div>

            {openSections.subagents && (
              <div className="ag-spec-section__body">
                <SubagentList
                  entries={subagentEntries}
                  allAgents={allAgents}
                  onOpenEdit={(index, item, resolvedAgent) =>
                    setEditingSubagent({ index, item, resolvedAgent })
                  }
                  onRemove={handleRemoveSubagentAtIndex}
                />
              </div>
            )}
          </div>

          {/* 5. MCP servers Section */}
          <div className={`ag-spec-section ${openSections.mcp ? 'is-open' : ''}`}>
            <div className="ag-spec-section__header-row">
              <button
                type="button"
                className="ag-spec-section__header-main"
                onClick={() => toggleSection('mcp')}
              >
                <span className="ag-spec-section__left">
                  <span className="ag-spec-section__icon">
                    <PlugsIcon size={16} />
                  </span>
                  <span className="ag-spec-section__title">MCP servers</span>
                </span>
              </button>
              <div className="ag-spec-section__right">
                {Array.isArray(currentSpec.mcpServers) &&
                  currentSpec.mcpServers.length > 0 && (
                    <span className="ag-spec-section__summary">
                      {currentSpec.mcpServers.length}{' '}
                      {currentSpec.mcpServers.length === 1 ? 'server' : 'servers'}
                    </span>
                  )}
                <button
                  type="button"
                  className="ag-spec-section__add-btn"
                  onClick={() => {
                    setOpenSections((p) => ({ ...p, mcp: true }));
                    setShowAddMcp(true);
                  }}
                  title="Add MCP server"
                  aria-label="Add MCP server"
                >
                  <PlusSmallIcon size={14} />
                </button>
                <button
                  type="button"
                  className="ag-spec-section__caret-btn"
                  onClick={() => toggleSection('mcp')}
                  aria-label="Toggle MCP servers"
                >
                  <span className={`ag-spec-section__caret ${openSections.mcp ? 'is-open' : ''}`}>
                    <CaretDownIcon size={13} />
                  </span>
                </button>
              </div>
            </div>

            {openSections.mcp && (
              <div className="ag-spec-section__body">
                <McpServersSectionBody
                  projectName={projectName}
                  items={Array.isArray(currentSpec.mcpServers) ? currentSpec.mcpServers : []}
                  endpoints={mcpEndpoints}
                  secrets={mcpSecrets}
                  agentPolicy={currentSpec.permissionPolicy || 'allow'}
                  addOpen={showAddMcp}
                  onAddClose={() => setShowAddMcp(false)}
                  onAddOpen={() => setShowAddMcp(true)}
                  onChangeItems={(nextItems) => updateSpec({ mcpServers: nextItems })}
                  onRefreshMcp={refreshMcp}
                />
              </div>
            )}
          </div>

          {/* 6. Skills Section */}
          <div className={`ag-spec-section ${openSections.skills ? 'is-open' : ''}`}>
            <div className="ag-spec-section__header-row">
              <button
                type="button"
                className="ag-spec-section__header-main"
                onClick={() => toggleSection('skills')}
              >
                <span className="ag-spec-section__left">
                  <span className="ag-spec-section__icon">
                    <GraduationCapIcon size={16} />
                  </span>
                  <span className="ag-spec-section__title">Skills</span>
                </span>
              </button>
              <div className="ag-spec-section__right">
                {Array.isArray(currentSpec.skills) && currentSpec.skills.length > 0 && (
                  <span className="ag-spec-section__summary">
                    {currentSpec.skills.length}{' '}
                    {currentSpec.skills.length === 1 ? 'skill' : 'skills'}
                  </span>
                )}
                <button
                  type="button"
                  className="ag-spec-section__add-btn"
                  onClick={() => {
                    setOpenSections((p) => ({ ...p, skills: true }));
                    setShowAddSkill(true);
                  }}
                  title="Add skill"
                  aria-label="Add skill"
                >
                  <PlusSmallIcon size={14} />
                </button>
                <button
                  type="button"
                  className="ag-spec-section__caret-btn"
                  onClick={() => toggleSection('skills')}
                  aria-label="Toggle Skills"
                >
                  <span
                    className={`ag-spec-section__caret ${openSections.skills ? 'is-open' : ''}`}
                  >
                    <CaretDownIcon size={13} />
                  </span>
                </button>
              </div>
            </div>

            {openSections.skills && (
              <div className="ag-spec-section__body">
                <AgentaSkillsSection
                  projectName={projectName}
                  agent={agent}
                  allAgents={allAgents}
                  skills={Array.isArray(currentSpec.skills) ? currentSpec.skills : []}
                  onChangeSkills={(nextSkills) => updateSpec({ skills: nextSkills })}
                  headerAddOpen={showAddSkill}
                  onHeaderAddClose={() => setShowAddSkill(false)}
                />
              </div>
            )}
          </div>

          {/* 7. Permissions Section */}
          <div className={`ag-spec-section ${openSections.permissions ? 'is-open' : ''}`}>
            <button
              type="button"
              className="ag-spec-section__header"
              onClick={() => toggleSection('permissions')}
            >
              <span className="ag-spec-section__left">
                <span className="ag-spec-section__icon">
                  <ShieldCheckIcon size={16} />
                </span>
                <span className="ag-spec-section__title">Permissions</span>
              </span>
              <span className="ag-spec-section__right">
                <span className="ag-spec-section__summary">
                  {runnerPermissionSummary}
                </span>
                <span
                  className={`ag-spec-section__caret ${openSections.permissions ? 'is-open' : ''}`}
                >
                  <CaretDownIcon size={13} />
                </span>
              </span>
            </button>

            {openSections.permissions && (
              <div className="ag-spec-section__body">
                <AgentaPermissionsSection
                  permissionPolicy={currentRunnerPermission}
                  runner={currentSpec.runner}
                  onChangePolicy={(nextPolicy, nextRunner) =>
                    updateSpec({
                      permissionPolicy: nextPolicy,
                      runner: nextRunner,
                    })
                  }
                />
              </div>
            )}
          </div>

          {/* 8. Advanced Section (Opens AgentaAdvancedDrawer with 4 rail panels) */}
          <div className="ag-spec-section ag-spec-section--no-divider">
            <button
              type="button"
              className="ag-spec-section__header"
              onClick={() => setShowAdvancedDrawer(true)}
            >
              <span className="ag-spec-section__left">
                <span className="ag-spec-section__icon">
                  <SlidersHorizontalIcon size={16} />
                </span>
                <span className="ag-spec-section__title">Advanced</span>
              </span>
              <span className="ag-spec-section__right">
                <span className="ag-spec-section__summary">
                  {formatAdvancedSummary(currentSpec.sandboxKind)}
                </span>
                <span className="ag-spec-section__caret is-open">
                  <CaretRightIcon size={14} />
                </span>
              </span>
            </button>
          </div>
        </div>

        {/* ==================================================================
            Region 2: Automations (AgentaAutomationsSection)
            ================================================================== */}
        <AgentaAutomationsSection
          projectName={projectName}
          agent={agent}
          onPrefillChat={onPrefillChat}
          onSimulateRunInChat={onSimulateRunInChat}
        />

        {/* ==================================================================
            Region 3: Recent files (AgentaFilesSection + DriveExplorer)
            ================================================================== */}
        <AgentaFilesSection projectName={projectName} agent={agent} />
      </div>

      {/* ====================================================================
          Agenta InstructionsDrawer (AGENTS.md Editor + Toolbar + Aid Rail)
          ==================================================================== */}
      <InstructionsDrawer
        open={Boolean(editingInstruction)}
        filename={editingInstruction?.filename || 'AGENTS.md'}
        value={instructionDraft}
        onChange={setInstructionDraft}
        onCancel={() => setEditingInstruction(null)}
        onSave={() => {
          updateSpec({
            agentsMd: instructionDraft,
            instructions: { agents_md: instructionDraft },
          });
          setEditingInstruction(null);
        }}
        dirty={instructionDirty}
      />

      {/* ====================================================================
          Agenta AgentIntegrationDrawer ("Add integration" Catalog + Connect)
          ==================================================================== */}
      <AgentIntegrationDrawer
        open={integrationDrawerOpen}
        projectName={projectName}
        integrationRows={integrationRows}
        connections={workspaceConnections}
        onClose={() => setIntegrationDrawerOpen(false)}
        onAddIntegration={handleAddIntegration}
        onAddPersonalIntegration={handleAddPersonalIntegration}
        onRefreshConnections={refreshConnections}
      />

      {/* ====================================================================
          Agenta IntegrationPermissionDrawer (Account + Per-Tool Permissions)
          ==================================================================== */}
      <IntegrationPermissionDrawer
        open={Boolean(activePermissionRow)}
        projectName={projectName}
        row={activePermissionRow}
        connections={workspaceConnections}
        agentPolicy={currentSpec.permissionPolicy || 'allow'}
        onClose={() => setPermissionTarget(null)}
        onChangeAccount={(nextAcc) => {
          if (!activePermissionRow) return;
          const nextTools = upsertGatewayConnection(toolsList, {
            provider: activePermissionRow.provider,
            integration: activePermissionRow.integration,
            connection: nextAcc.connection || '',
            accountSource: nextAcc.accountSource,
            permissions: activePermissionRow.entry.permissions,
          });
          updateSpec({ tools: nextTools, integrations: nextTools });
        }}
        onChangePermissions={(nextPerms) => {
          if (!activePermissionRow) return;
          const nextTools = upsertGatewayConnection(toolsList, {
            ...activePermissionRow.entry,
            permissions: nextPerms,
          });
          updateSpec({ tools: nextTools, integrations: nextTools });
        }}
        onChangeToolPermission={(toolKey, perm) => {
          if (!activePermissionRow) return;
          const nextPerms = mergeToolPermission(
            activePermissionRow.entry.permissions,
            toolKey,
            perm
          );
          const nextTools = upsertGatewayConnection(toolsList, {
            ...activePermissionRow.entry,
            permissions: nextPerms,
          });
          updateSpec({ tools: nextTools, integrations: nextTools });
        }}
        onRemoveIntegration={handleRemoveIntegration}
        onRefreshConnections={refreshConnections}
      />

      {/* ====================================================================
          Agenta AddSubagentDrawer ("Add subagents" Picker)
          ==================================================================== */}
      <AddSubagentDrawer
        open={showAddSubagent}
        onClose={() => setShowAddSubagent(false)}
        currentAgent={agent}
        allAgents={allAgents}
        savedSlugs={savedSubagentSlugs}
        projectName={projectName}
        onAddSubagent={handleAddSubagentOption}
        onRemoveSubagentSlug={handleRemoveSubagentSlug}
      />

      {/* ====================================================================
          Agenta SubagentDetailDrawer (`ConfigItemDrawer` + `ReferenceToolFormView`)
          ==================================================================== */}
      <SubagentDetailDrawer
        open={Boolean(editingSubagent)}
        toolItem={editingSubagent?.item}
        targetAgent={editingSubagent?.resolvedAgent}
        projectName={projectName}
        companyName={companyName}
        onCancel={() => setEditingSubagent(null)}
        onOpenAgent={onSelectAgent}
        onSave={(updatedRef) => {
          if (!editingSubagent) return;
          const nextTools = updateSubagentReferenceAtIndex(
            toolsList,
            editingSubagent.index,
            updatedRef
          );
          syncSubagentTools(nextTools);
          setEditingSubagent(null);
        }}
      />

      <AgentaAdvancedDrawer
        open={showAdvancedDrawer}
        onClose={() => setShowAdvancedDrawer(false)}
        agent={agent}
        currentSpec={currentSpec}
        onSaveAdvanced={(patch) => {
          updateSpec((prev) => ({
            ...prev,
            ...patch,
          }));
        }}
        onCommitSecretsImmediate={(nextBindings, newVaultSecret) => {
          updateSpec((prev) => {
            const prevVault = Array.isArray(prev.vaultSecrets) ? prev.vaultSecrets : [];
            const nextVault = newVaultSecret
              ? [
                  ...prevVault.filter((s) => s.slug !== newVaultSecret.slug),
                  newVaultSecret,
                ]
              : prevVault;
            return {
              ...prev,
              customSecrets: nextBindings,
              vaultSecrets: nextVault,
              ...(newVaultSecret ? { newVaultSecret } : {}),
            };
          });
        }}
      />

      <ModelSelector
        isOpen={isModelPickerOpen}
        onClose={() => setIsModelPickerOpen(false)}
        selectedModel={String(
          currentSpec.modelId || currentSpec.defaultModelId || inheritedModelId || ''
        ).trim()}
        onSelectModel={(mId) => {
          updateSpec({ modelId: mId, hasCustomModel: true, llm: null });
          setIsModelPickerOpen(false);
        }}
        models={models}
        providers={providers}
        onRefreshModels={onRefreshModels}
      />
    </div>
  );
}
