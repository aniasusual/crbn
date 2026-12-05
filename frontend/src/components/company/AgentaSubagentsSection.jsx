import { useState, useEffect, useMemo, useCallback } from 'react';
import { API_BASE_URL } from '../../config';
import {
  buildIntegrationRows,
  integrationPermissionSummary,
  humanizeIntegrationKey,
  ProviderLogo,
} from './AgentaIntegrationsSection';
import { bareModelId } from './AgentaModelPicker';

/* ==========================================================================
   1. Agenta Subagent Reference Wire Helpers
      Exact port of `subagentReference.ts`, `itemDescriptors.tsx`,
      `ToolManagementList.tsx` & `useAgentTools.ts`
   ========================================================================== */

export const DEFAULT_SUBAGENT_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    messages: {
      type: 'array',
      'x-ag-type-ref': 'messages',
      description: 'Conversation messages to send to this specialist subagent',
    },
  },
  required: ['messages'],
};

/**
 * Exact port of `normalizeSubagentReference` from `subagentReference.ts`:
 * A subagent always runs the target agent's latest revision, so legacy pins
 * (`variant_id`, `version`, `environment`, `name`) are dropped on every write.
 */
export function normalizeSubagentReference(tool) {
  if (!tool || typeof tool !== 'object') {
    return { type: 'reference', ref_by: 'variant' };
  }
  const {
    variant_id: _variantId,
    version: _version,
    environment: _environment,
    name: _name,
    ref_by: _refBy,
    type: _type,
    ...rest
  } = tool;
  return {
    type: 'reference',
    ref_by: 'variant',
    ...rest,
  };
}

export function isReferenceTool(tool) {
  return Boolean(tool && typeof tool === 'object' && !Array.isArray(tool) && tool.type === 'reference');
}

export function toolReferenceSlug(tool) {
  if (!isReferenceTool(tool)) return undefined;
  return typeof tool.slug === 'string' && tool.slug.trim() ? tool.slug.trim() : undefined;
}

const TEMPLATE_KEY_TO_AGENT_ID = {
  'weekly-report': 'ops',
  'seo-content-agent': 'growth',
  'outbound-prospecting': 'sales',
  'support-reply-drafter': 'support',
  'pr-reviewer': 'qa',
  'content-repurposer': 'copywriter',
  'changelog-writer': 'changelog',
  product: 'product',
  creative: 'creative',
  finance: 'finance',
};

/**
 * Resolves an agent from `allAgents` by its slug, id, templateKey, workflowId, or canonical template alias.
 */
export function resolveAgentBySlug(slug, allAgents = []) {
  if (!slug || typeof slug !== 'string') return null;
  const clean = slug.trim().toLowerCase();
  const baseSlug = clean.replace(/-[a-z0-9]{6,12}$/, '');
  const aliasId = TEMPLATE_KEY_TO_AGENT_ID[baseSlug] || TEMPLATE_KEY_TO_AGENT_ID[clean] || null;
  return (
    allAgents.find(
      (a) =>
        (a.slug && a.slug.toLowerCase() === clean) ||
        (a.id && a.id.toLowerCase() === clean) ||
        (a.templateKey && a.templateKey.toLowerCase() === clean) ||
        (a.workflowId && a.workflowId.toLowerCase() === clean) ||
        (a.id && a.id.toLowerCase() === baseSlug) ||
        (a.templateKey && a.templateKey.toLowerCase() === baseSlug) ||
        (aliasId && a.id && a.id.toLowerCase() === aliasId)
    ) || null
  );
}
/**
 * Canonical slug for an agent in the company roster.
 */
export function agentCanonicalSlug(agent) {
  if (!agent || typeof agent !== 'object') return '';
  return String(agent.slug || agent.id || agent.templateKey || '').trim();
}

/**
 * Default model-facing delegation description seeded when attaching a subagent.
 */
export function buildDefaultSubagentDescription(agent) {
  if (!agent) return '';
  const desc = (agent.description || agent.role || '').trim();
  return desc || `Delegate tasks to ${agent.name}.`;
}

/**
 * Converts legacy `subagents: string[]` IDs + existing `tools: unknown[]` into a
 * unified `tools` array containing `{ type: "reference", ref_by: "variant", slug, description, input_schema }`.
 */
export function ensureSubagentReferencesInTools(tools = [], legacySubagentIds = [], allAgents = []) {
  const safeTools = Array.isArray(tools) ? [...tools] : [];
  const hasAnyReference = safeTools.some((t) => isReferenceTool(t));
  if (hasAnyReference || !Array.isArray(legacySubagentIds) || legacySubagentIds.length === 0) {
    return safeTools;
  }

  const seenSlugs = new Set();
  for (const rawId of legacySubagentIds) {
    const matched = resolveAgentBySlug(String(rawId), allAgents);
    const slug = matched ? agentCanonicalSlug(matched) : String(rawId || '').trim();
    if (!slug || seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);
    safeTools.push(
      normalizeSubagentReference({
        slug,
        description: matched ? buildDefaultSubagentDescription(matched) : '',
        input_schema: DEFAULT_SUBAGENT_INPUT_SCHEMA,
      })
    );
  }
  return safeTools;
}

/**
 * Exact port of `selectSubagentTools` from `ToolManagementList.tsx`:
 * Returns `{ item, index, slug }[]` from the flat `tools` array.
 */
export function selectSubagentTools(tools = []) {
  if (!Array.isArray(tools)) return [];
  const entries = [];
  tools.forEach((item, index) => {
    if (isReferenceTool(item)) {
      entries.push({
        item,
        index,
        slug: toolReferenceSlug(item) || '',
      });
    }
  });
  return entries;
}

export function addSubagentReferenceToTools(tools = [], option) {
  const safeTools = Array.isArray(tools) ? [...tools] : [];
  const slug = option.slug || option.id;
  if (!slug) return safeTools;
  if (safeTools.some((t) => toolReferenceSlug(t) === slug)) {
    return safeTools;
  }
  const referenceTool = normalizeSubagentReference({
    slug,
    description: option.description ?? '',
    input_schema: option.inputSchema ?? DEFAULT_SUBAGENT_INPUT_SCHEMA,
  });
  return [...safeTools, referenceTool];
}

export function removeSubagentReferenceBySlug(tools = [], slug) {
  if (!Array.isArray(tools)) return [];
  const targetAgentMatch = slug ? slug.toLowerCase() : '';
  return tools.filter((tool) => {
    const refSlug = toolReferenceSlug(tool);
    if (!refSlug) return true;
    return refSlug.toLowerCase() !== targetAgentMatch;
  });
}

export function updateSubagentReferenceAtIndex(tools = [], index, nextDraft) {
  if (!Array.isArray(tools)) return [];
  return tools.map((item, idx) =>
    idx === index ? normalizeSubagentReference(nextDraft) : item
  );
}

/* ==========================================================================
   2. Authored SVG Icons (Consistent with Agenta Phosphor Icons)
   ========================================================================== */

const RobotFillIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M200,48H136V16a8,8,0,0,0-16,0V48H56A32,32,0,0,0,24,80V192a32,32,0,0,0,32,32H200a32,32,0,0,0,32-32V80A32,32,0,0,0,200,48ZM172,168H84a8,8,0,0,1,0-16h88a8,8,0,0,1,0,16ZM92,124a16,16,0,1,1,16-16A16,16,0,0,1,92,124Zm72,0a16,16,0,1,1,16-16A16,16,0,0,1,164,124Z" />
  </svg>
);

const CaretRightSmallIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

const CaretDownSmallIcon = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const CaretUpSmallIcon = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="18 15 12 9 6 15" />
  </svg>
);

const TrashSmallIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);

const SearchSmallIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

const CheckSmallIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const InfoSmallIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="16" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12.01" y2="8" />
  </svg>
);

const LockSmallIcon = ({ size = 11 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </svg>
);

const CubeSmallIcon = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
    <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
    <line x1="12" y1="22.08" x2="12" y2="12" />
  </svg>
);

const FileTextSmallIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216Zm-32-80a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,136Zm0,32a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,168Z" />
  </svg>
);

const ArrowUpRightSmallIcon = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="7" y1="17" x2="17" y2="7" />
    <polyline points="7 7 17 7 17 17" />
  </svg>
);

/* ==========================================================================
   3. SubagentList (Exact port of `SubagentList` & `ConnectedSubagentList`)
   ========================================================================== */

export function SubagentList({
  entries = [],
  allAgents = [],
  onOpenEdit,
  onRemove,
  disabled = false,
}) {
  if (entries.length === 0) {
    if (disabled) return null;
    return <span className="ag-spec-empty-line">No subagents yet</span>;
  }

  // Stable per-entry keys (slug or fallback index, matching `subagentKeys` in ToolManagementList.tsx)
  const seen = new Set();
  const keys = entries.map(({ slug, index }) => {
    if (!slug || seen.has(slug)) return `subagent-index-${index}`;
    seen.add(slug);
    return `subagent-slug-${slug}`;
  });

  return (
    <div className="ag-spec-item-list">
      {entries.map((entry, pos) => {
        const { item, index, slug } = entry;
        const resolvedAgent = resolveAgentBySlug(slug, allAgents);
        const displayName =
          resolvedAgent?.name ||
          (typeof item.name === 'string' && item.name ? item.name : null) ||
          slug ||
          'Subagent';
        const description =
          (typeof item.description === 'string' && item.description.trim()
            ? item.description.trim()
            : null) ||
          resolvedAgent?.description ||
          resolvedAgent?.role ||
          '';
        const hasLiveRoster = allAgents.some((a) => Boolean(a?.workflowId));
        const isNotAnAgent = Boolean(slug && hasLiveRoster && !resolvedAgent);
        return (
          <div
            key={keys[pos]}
            role="button"
            tabIndex={0}
            className="ag-spec-item-row ag-spec-item-row--clickable"
            onClick={() => !disabled && onOpenEdit?.(index, item, resolvedAgent)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (!disabled) onOpenEdit?.(index, item, resolvedAgent);
              }
            }}
          >
            <span
              className="ag-spec-item-row__avatar"
              style={{
                backgroundColor: resolvedAgent?.color || '#27272a',
              }}
            >
              {resolvedAgent?.initials || <RobotFillIcon size={14} />}
            </span>
            <div className="ag-spec-item-row__info">
              <div className="ag-spec-item-row__title-line">
                <span className="ag-spec-item-row__name">{displayName}</span>
                {isNotAnAgent && (
                  <span className="ag-sub-tag ag-sub-tag--warn">not an agent</span>
                )}
              </div>
              {description && <span className="ag-spec-item-row__sub">{description}</span>}
            </div>

            {!disabled && (
              <button
                type="button"
                className="ag-spec-item-row__remove"
                aria-label={`Remove ${displayName}`}
                title={`Remove ${displayName}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove?.(index, slug);
                }}
              >
                <TrashSmallIcon size={13} />
              </button>
            )}
            <span className="ag-spec-item-row__chevron">
              <CaretRightSmallIcon size={14} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

/* ==========================================================================
   4. AddSubagentDrawer (Exact port of `AddSubagentDrawer.tsx` & `SubagentDrawerContainer.tsx`)
   ========================================================================== */

export function AddSubagentDrawer({
  open,
  onClose,
  currentAgent,
  allAgents = [],
  savedSlugs = [],
  projectName,
  onAddSubagent,
  onRemoveSubagentSlug,
}) {
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [agentIntegrationsMap, setAgentIntegrationsMap] = useState({});

  useEffect(() => {
    if (!open) {
      setSearch('');
      return;
    }
    // Resolve connected integrations per agent from localStorage / live spec cache for LogoMarks
    const nextMap = {};
    for (const ag of allAgents) {
      if (!ag?.id) continue;
      try {
        const key = `80degrees_agent_spec_v1_${projectName || 'default'}_${ag.id}`;
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          const rows = buildIntegrationRows(parsed?.tools || parsed?.integrations || []);
          if (rows.length > 0) {
            nextMap[ag.id] = rows.map((r) => ({
              key: r.integration,
              name: humanizeIntegrationKey(r.integration),
            }));
          }
        }
      } catch {}
    }
    setAgentIntegrationsMap(nextMap);
  }, [open, allAgents, projectName]);

  const savedNormalizedSet = useMemo(() => {
    const s = new Set();
    for (const slug of savedSlugs) {
      if (!slug) continue;
      s.add(slug.toLowerCase());
      const resolved = resolveAgentBySlug(slug, allAgents);
      if (resolved) {
        s.add(resolved.id.toLowerCase());
        if (resolved.slug) s.add(resolved.slug.toLowerCase());
      }
    }
    return s;
  }, [savedSlugs, allAgents]);

  // Every agent in the project, minus the one being edited (`selfWorkflowId`)
  const options = useMemo(() => {
    return allAgents
      .filter((ag) => {
        if (!ag || !ag.id) return false;
        if (currentAgent?.id && ag.id === currentAgent.id) return false;
        if (currentAgent?.workflowId && ag.workflowId && ag.workflowId === currentAgent.workflowId) {
          return false;
        }
        return true;
      })
      .map((ag) => {
        const canonicalSlug = agentCanonicalSlug(ag);
        const isAdded =
          savedNormalizedSet.has(ag.id.toLowerCase()) ||
          (canonicalSlug && savedNormalizedSet.has(canonicalSlug.toLowerCase()));
        return {
          id: canonicalSlug || ag.id,
          agentId: ag.id,
          name: ag.name || ag.id,
          description: ag.description || ag.role || '',
          initials: ag.initials || ag.name?.slice(0, 2).toUpperCase() || 'AG',
          color: ag.color || '#2563EB',
          model: ag.model,
          integrations: agentIntegrationsMap[ag.id] || [],
          added: Boolean(isAdded),
        };
      });
  }, [allAgents, currentAgent, savedNormalizedSet, agentIntegrationsMap]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.name.toLowerCase().includes(q) ||
        (o.description || '').toLowerCase().includes(q) ||
        (o.initials || '').toLowerCase().includes(q)
    );
  }, [options, search]);

  const runAction = useCallback(
    async (fn) => {
      if (busy) return;
      setBusy(true);
      try {
        await fn();
      } finally {
        setBusy(false);
      }
    },
    [busy]
  );

  if (!open) return null;

  return (
    <div className="ag-spec-modal-backdrop" onClick={onClose}>
      <div
        className="ag-int-drawer ag-sub-add-drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Add subagents"
      >
        {/* Header: matches AddSubagentDrawer.tsx */}
        <div className="ag-int-drawer__header">
          <div className="ag-int-drawer__title-row">
            <span className="ag-int-drawer__title">Add subagents</span>
            <span className="ag-int-drawer__subtitle">
              · Pick the agents this agent can call.
            </span>
          </div>
          <button
            type="button"
            className="ag-spec-modal__close"
            onClick={onClose}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        {/* Search Toolbar */}
        <div className="ag-int-drawer__toolbar">
          <div className="ag-int-search">
            <SearchSmallIcon size={13} />
            <input
              type="text"
              className="ag-int-search__input"
              placeholder="Search agents by name…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              autoFocus
            />
            {search && (
              <button
                type="button"
                className="ag-int-search__clear"
                onClick={() => setSearch('')}
              >
                ×
              </button>
            )}
          </div>
        </div>

        {/* Agent Options List */}
        <div className="ag-int-drawer__body ag-sub-add-drawer__list">
          {visible.length === 0 ? (
            <div className="ag-sub-empty-state">
              <div className="ag-sub-empty-state__title">
                {search.trim() ? 'No agents match your search' : 'No agents yet'}
              </div>
              <div className="ag-sub-empty-state__desc">
                {search.trim()
                  ? 'Try a different name.'
                  : 'Create an agent, then come back to add it here.'}
              </div>
            </div>
          ) : (
            visible.map((option) => (
              <button
                key={option.id}
                type="button"
                disabled={busy}
                aria-pressed={Boolean(option.added)}
                aria-label={`${option.added ? 'Remove' : 'Add'} ${option.name} as a subagent`}
                className={`ag-sub-picker-row ${option.added ? 'is-added' : ''}`}
                onClick={() =>
                  runAction(async () => {
                    if (option.added) {
                      await onRemoveSubagentSlug?.(option.id, option.agentId);
                    } else {
                      await onAddSubagent?.(option);
                    }
                  })
                }
              >
                <span
                  className="ag-sub-picker-row__tile"
                  style={{ backgroundColor: option.color }}
                >
                  {option.initials}
                </span>

                <span className="ag-sub-picker-row__text">
                  <span className="ag-sub-picker-row__name">{option.name}</span>
                  <span className="ag-sub-picker-row__desc">
                    {option.description.trim() || 'No description'}
                  </span>
                </span>

                {option.integrations.length > 0 && (
                  <span
                    className="ag-sub-picker-row__logos"
                    title={`Apps connected to ${option.name}`}
                  >
                    {option.integrations.slice(0, 5).map((app) => (
                      <span
                        key={app.key}
                        className="ag-sub-picker-row__logo-chip"
                        title={app.name}
                      >
                        <ProviderLogo integrationKey={app.key} size={14} />
                      </span>
                    ))}
                  </span>
                )}

                {option.added ? (
                  <span className="ag-sub-picker-row__check">
                    <CheckSmallIcon size={14} />
                  </span>
                ) : (
                  <span className="ag-sub-picker-row__add-label">Add</span>
                )}
              </button>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="ag-int-drawer__footer">
          <button
            type="button"
            className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================
   5. SubagentDetailDrawer
      Exact port of `ConfigItemDrawer.tsx` + `ReferenceToolFormView.tsx` + `SubagentHeader.tsx`
   ========================================================================== */

export function SubagentDetailDrawer({
  open,
  toolItem,
  targetAgent,
  projectName,
  companyName,
  onCancel,
  onSave,
  onOpenAgent,
  disabled = false,
}) {
  const [viewMode, setViewMode] = useState('form'); // 'form' | 'json'
  const [draft, setDraft] = useState(() => normalizeSubagentReference(toolItem || {}));
  const [jsonText, setJsonText] = useState('');
  const [jsonInvalid, setJsonInvalid] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [targetDetail, setTargetDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const originalNormalized = useMemo(
    () => normalizeSubagentReference(toolItem || {}),
    [toolItem]
  );

  useEffect(() => {
    if (!open || !toolItem) return;
    const norm = normalizeSubagentReference(toolItem);
    setDraft(norm);
    setJsonText(JSON.stringify(norm, null, 2));
    setJsonInvalid(false);
    setViewMode('form');
    setInstructionsOpen(false);
  }, [open, toolItem]);

  // Fetch target subagent's live read-only configuration (`useSubagentDetail(slug)`)
  useEffect(() => {
    if (!open) return;
    const targetId = targetAgent?.id || toolReferenceSlug(toolItem);
    if (!targetId) {
      setTargetDetail(null);
      return;
    }

    let cancelled = false;

    const buildSnapshot = (remoteSpec = null) => {
      let localSpec = null;
      try {
        const raw = localStorage.getItem(
          `80degrees_agent_spec_v1_${projectName || 'default'}_${targetId}`
        );
        if (raw) localSpec = JSON.parse(raw);
      } catch {}

      const mergedSpec = { ...(localSpec || {}), ...(remoteSpec || {}) };
      const modelStr = mergedSpec.modelId || targetAgent?.model || '';
      const providerStr =
        mergedSpec.provider ||
        (modelStr.includes('/') ? modelStr.split('/')[0] : '');

      const fallbackMd = `# ${targetAgent?.name || targetId} — ${companyName || projectName || 'Workspace'}\n\nYou are **${targetAgent?.name || targetId}** (${targetAgent?.role || 'Specialist'}).\n\n${targetAgent?.description || ''}`;
      const instructionsText =
        typeof mergedSpec.agentsMd === 'string' && mergedSpec.agentsMd.trim()
          ? mergedSpec.agentsMd
          : fallbackMd;
      const wordCount = instructionsText.trim().split(/\s+/).filter(Boolean).length;

      const rawTools =
        Array.isArray(mergedSpec.tools) && mergedSpec.tools.length > 0
          ? mergedSpec.tools
          : Array.isArray(mergedSpec.integrations)
          ? mergedSpec.integrations
          : [];
      const intRows = buildIntegrationRows(rawTools);
      const integrations = intRows.map((row) => {
        const permSummary = integrationPermissionSummary(row.entry?.permissions);
        return {
          key: row.integration,
          name: humanizeIntegrationKey(row.integration),
          permission: permSummary.label,
        };
      });

      const skills = Array.isArray(mergedSpec.skills)
        ? mergedSpec.skills.map((s) => (typeof s === 'string' ? s : s?.name)).filter(Boolean)
        : [];

      return {
        workflowId: targetAgent?.workflowId || targetAgent?.id || targetId,
        model: bareModelId(modelStr, providerStr) || modelStr,
        provider: providerStr,
        instructions: {
          fileName: 'AGENTS.md',
          wordCount,
          text: instructionsText,
        },
        integrations,
        skills,
      };
    };

    // Immediate hydration from local/agent metadata so there is zero loading flash
    setTargetDetail(buildSnapshot(null));
    setLoadingDetail(false);

    if (projectName) {
      fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          projectName
        )}/company/agents/${encodeURIComponent(targetId)}/spec`
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!cancelled && data?.spec) {
            setTargetDetail(buildSnapshot(data.spec));
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [open, targetAgent, toolItem, projectName, companyName]);

  const draftUnchanged = useMemo(() => {
    return JSON.stringify(draft) === JSON.stringify(originalNormalized);
  }, [draft, originalNormalized]);

  if (!open || !toolItem) return null;

  const displayName =
    targetAgent?.name ||
    (typeof draft.name === 'string' && draft.name ? draft.name : null) ||
    toolReferenceSlug(draft) ||
    'Subagent';
  const description = typeof draft.description === 'string' ? draft.description : '';

  return (
    <div className="ag-spec-modal-backdrop" onClick={onCancel}>
      <div
        className="ag-int-drawer ag-sub-detail-drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={`${displayName} Subagent Configuration`}
      >
        {/* Header (`ConfigItemDrawer` + `SubagentHeaderTitle` + `SubagentOpenAgentButton`) */}
        <div className="ag-int-drawer__header">
          <div className="ag-int-drawer__title-row">
            <span className="ag-int-drawer__title">{displayName}</span>
            <span className="ag-int-drawer__subtitle">· Subagent</span>
          </div>

          <div className="ag-sub-detail-drawer__header-actions">
            {/* Form / JSON view toggle */}
            <div className="ag-sub-view-switch" role="tablist" aria-label="View mode">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'form'}
                className={`ag-sub-view-switch__btn ${viewMode === 'form' ? 'is-active' : ''}`}
                onClick={() => setViewMode('form')}
              >
                Form
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'json'}
                className={`ag-sub-view-switch__btn ${viewMode === 'json' ? 'is-active' : ''}`}
                onClick={() => {
                  setJsonText(JSON.stringify(draft, null, 2));
                  setJsonInvalid(false);
                  setViewMode('json');
                }}
              >
                JSON
              </button>
            </div>

            {targetAgent?.id && typeof onOpenAgent === 'function' && (
              <button
                type="button"
                className="ag-sub-open-agent-btn"
                onClick={() => {
                  onCancel?.();
                  onOpenAgent(targetAgent.id);
                }}
              >
                <span>Open agent</span>
                <ArrowUpRightSmallIcon size={12} />
              </button>
            )}

            <button
              type="button"
              className="ag-spec-modal__close"
              onClick={onCancel}
              aria-label="Close"
            >
              ×
            </button>
          </div>
        </div>

        {/* Drawer Body */}
        <div className="ag-int-drawer__body">
          {viewMode === 'json' ? (
            <div className="ag-sub-json-editor-wrap">
              <textarea
                className={`ag-spec-modal__textarea ag-sub-json-textarea ${
                  jsonInvalid ? 'is-invalid' : ''
                }`}
                rows={14}
                value={jsonText}
                disabled={disabled}
                onChange={(e) => {
                  const raw = e.target.value;
                  setJsonText(raw);
                  try {
                    const parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                      setDraft(normalizeSubagentReference(parsed));
                      setJsonInvalid(false);
                    } else {
                      setJsonInvalid(true);
                    }
                  } catch {
                    setJsonInvalid(true);
                  }
                }}
                aria-label="Subagent reference JSON"
              />
              {jsonInvalid && (
                <span className="ag-sub-json-error">
                  Invalid JSON object. Fix syntax before saving.
                </span>
              )}
            </div>
          ) : (
            /* Exact port of `ReferenceToolFormView.tsx` */
            <div className="ag-sub-form-body">
              {/* 1. Calling Agent's Description for this Subagent */}
              <div className="ag-sub-field">
                <label className="ag-sub-field__label" htmlFor="ag-subagent-desc-input">
                  Description
                </label>
                <textarea
                  id="ag-subagent-desc-input"
                  className="ag-sub-field__textarea"
                  rows={3}
                  value={description}
                  disabled={disabled}
                  placeholder={`Describe when to delegate tasks to ${displayName}…`}
                  onChange={(e) => {
                    const next = normalizeSubagentReference({
                      ...draft,
                      description: e.target.value,
                    });
                    setDraft(next);
                    setJsonText(JSON.stringify(next, null, 2));
                  }}
                  aria-label="Subagent description"
                />
                <span className="ag-sub-field__help">
                  <InfoSmallIcon size={13} />
                  <span>
                    The agent reads this description to decide when to call this subagent. Edit it
                    to change when it is used.
                  </span>
                </span>
              </div>

              {/* 2. Read-Only Configuration Summary of the Target Subagent */}
              <div className="ag-sub-config-section">
                <div className="ag-sub-config-section__header">
                  <span className="ag-sub-config-section__title">Configuration</span>
                  <span className="ag-sub-readonly-badge">
                    <LockSmallIcon size={11} />
                    <span>Read-only</span>
                  </span>
                  <span className="ag-sub-config-section__caption">
                    Managed on the agent itself
                  </span>
                </div>

                <div className="ag-sub-config-card">
                  {loadingDetail && !targetDetail ? (
                    <div className="ag-sub-config-card__loading">
                      Loading subagent configuration…
                    </div>
                  ) : (
                    <>
                      {/* DetailRow: Model */}
                      <div className="ag-sub-detail-row">
                        <span className="ag-sub-detail-row__label">Model</span>
                        <div className="ag-sub-detail-row__value">
                          {targetDetail?.model ? (
                            <span className="ag-sub-model-chip">
                              <span className="ag-sub-model-chip__icon">
                                <CubeSmallIcon size={11} />
                              </span>
                              <span className="ag-sub-model-chip__text">
                                {targetDetail.model}
                              </span>
                            </span>
                          ) : (
                            <span className="ag-sub-detail-empty">No model</span>
                          )}
                        </div>
                      </div>

                      {/* DetailRow: Instructions */}
                      <div className="ag-sub-detail-row">
                        <span className="ag-sub-detail-row__label">Instructions</span>
                        <div className="ag-sub-detail-row__value">
                          {targetDetail?.instructions ? (
                            <div className="ag-sub-instructions">
                              <div className="ag-sub-instructions__file-row">
                                <span className="ag-sub-instructions__file-icon">
                                  <FileTextSmallIcon size={14} />
                                </span>
                                <span className="ag-sub-instructions__file-name">
                                  {targetDetail.instructions.fileName}
                                </span>
                                <span className="ag-sub-instructions__word-count">
                                  {targetDetail.instructions.wordCount.toLocaleString()} words
                                </span>
                              </div>

                              <div className="ag-sub-instructions__well-wrap">
                                <div
                                  className={`ag-sub-instructions__well ${
                                    instructionsOpen ? 'is-expanded' : ''
                                  }`}
                                >
                                  {targetDetail.instructions.text}
                                </div>
                                {!instructionsOpen && (
                                  <div className="ag-sub-instructions__fade" />
                                )}
                              </div>

                              <button
                                type="button"
                                aria-expanded={instructionsOpen}
                                className="ag-sub-instructions__toggle-btn"
                                onClick={() => setInstructionsOpen((v) => !v)}
                              >
                                <span>
                                  {instructionsOpen
                                    ? 'Hide instructions'
                                    : 'Show full instructions'}
                                </span>
                                {instructionsOpen ? (
                                  <CaretUpSmallIcon size={12} />
                                ) : (
                                  <CaretDownSmallIcon size={12} />
                                )}
                              </button>
                            </div>
                          ) : (
                            <span className="ag-sub-detail-empty">No instructions</span>
                          )}
                        </div>
                      </div>

                      {/* DetailRow: Integrations */}
                      <div className="ag-sub-detail-row">
                        <span className="ag-sub-detail-row__label">Integrations</span>
                        <div className="ag-sub-detail-row__value">
                          {targetDetail?.integrations?.length > 0 ? (
                            <div className="ag-sub-integrations-list">
                              {targetDetail.integrations.map((app) => (
                                <div key={app.key} className="ag-sub-integration-item">
                                  <ProviderLogo integrationKey={app.key} size={18} />
                                  <span className="ag-sub-integration-item__name">
                                    {app.name}
                                  </span>
                                  {app.permission && (
                                    <span className="ag-sub-integration-item__perm">
                                      {app.permission}
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>
                          ) : (
                            <span className="ag-sub-detail-empty">No connected apps</span>
                          )}
                        </div>
                      </div>

                      {/* DetailRow: Skills */}
                      <div className="ag-sub-detail-row">
                        <span className="ag-sub-detail-row__label">Skills</span>
                        <div className="ag-sub-detail-row__value">
                          {targetDetail?.skills?.length > 0 ? (
                            <div className="ag-sub-skills-list">
                              {targetDetail.skills.map((skill) => (
                                <span key={skill} className="ag-sub-skill-chip">
                                  {skill}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="ag-sub-detail-empty">No skills</span>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer (`ConfigItemDrawer.tsx`) */}
        <div className="ag-int-drawer__footer ag-int-drawer__footer--split">
          <span className="ag-sub-footer-note">
            Changes apply to this agent configuration
          </span>
          <div className="ag-sub-footer-actions">
            <button
              type="button"
              className="ag-spec-inline-form__btn"
              onClick={onCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
              disabled={disabled || draftUnchanged || jsonInvalid}
              onClick={() => onSave?.(normalizeSubagentReference(draft))}
            >
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
