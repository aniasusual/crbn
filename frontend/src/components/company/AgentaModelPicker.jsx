import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { API_BASE_URL } from '../../config';
import { PermissionPolicySelect } from './AgentaPermissionsSection';

/* ==========================================================================
   1. Agenta Harness Metadata (harnessMeta.ts)
   ========================================================================== */

export const HARNESS_META = {
  pi_core: { label: 'Pi', short: 'Pi', color: '#6b5bd6', domain: 'pi.dev' },
  claude: { label: 'Claude Code', short: 'CC', color: '#d97757' },
  codex: { label: 'Codex', short: 'Cx', color: '#10a37f' },
};

export function harnessMetaFor(harnessId) {
  return (
    HARNESS_META[harnessId] || {
      label: harnessId || 'Pi',
      short: (harnessId || 'Pi').slice(0, 2).toUpperCase(),
      color: '#586673',
    }
  );
}

/* ==========================================================================
   2. Agenta ModelRef & Connection Helpers (connectionUtils.ts)
   ========================================================================== */

const FORM_MANAGED_KEYS = new Set(['model', 'provider', 'connection']);

export function explicitAgentConnection({ mode, slug, namespace, scope }) {
  const conn = { mode: mode === 'self_managed' ? 'self_managed' : 'agenta' };
  if (slug) conn.slug = slug;
  if ((scope === 'organization' || namespace === 'organization') && slug) {
    conn.scope = 'organization';
    conn.namespace = 'organization';
    return conn;
  }
  if (conn.mode === 'agenta' && slug && namespace) {
    conn.namespace = namespace;
  }
  return conn;
}

export function composeModelValue({
  modelId,
  provider,
  mode = 'agenta',
  slug = null,
  namespace = null,
  scope = null,
  existing = null,
}) {
  const extras = {};
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    for (const [k, v] of Object.entries(existing)) {
      if (!FORM_MANAGED_KEYS.has(k)) extras[k] = v;
    }
  }
  const result = { ...extras, model: modelId || '' };
  if (provider) result.provider = provider;
  const isDefaultConnection = mode === 'agenta' && !slug;
  if (!isDefaultConnection) {
    result.connection = explicitAgentConnection({ mode, slug, namespace, scope });
  }
  return result;
}

export function bareModelId(modelId, provider = '') {
  if (!modelId) return '';
  const clean = String(modelId);
  if (provider && clean.toLowerCase().startsWith(`${provider.toLowerCase()}/`)) {
    return clean.slice(provider.length + 1);
  }
  const slashIdx = clean.indexOf('/');
  return slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
}

export function formatModelMetaLine(model) {
  const parts = [];
  if (model.contextLabel) parts.push(`${model.contextLabel} ctx`);
  if (Array.isArray(model.modalities) && model.modalities.length > 0) {
    parts.push(model.modalities.join(', '));
  }
  if (model.pricing?.input_per_mtok != null && model.pricing?.output_per_mtok != null) {
    parts.push(`$${model.pricing.input_per_mtok}/$${model.pricing.output_per_mtok} per 1M`);
  }
  if (model.ratings) {
    const r = model.ratings;
    const rParts = [];
    if (r.intelligence != null) rParts.push(`Intel ${r.intelligence}/5`);
    if (r.speed != null) rParts.push(`Speed ${r.speed}/5`);
    if (r.cost != null) rParts.push(`Cost ${r.cost}/5`);
    if (rParts.length > 0) parts.push(rParts.join(' · '));
  }
  return parts.join(' · ');
}

export function modelRowKey(connectionKey, harness, modelId) {
  return `${connectionKey}:${harness}:${modelId}`;
}

/* ==========================================================================
   3. Build Groups & Harness Sections from Full Agenta Catalog
   ========================================================================== */

export function buildFullProviderGroups(providers = [], localOverrides = {}) {
  const groups = [];

  for (const prov of providers) {
    const override = localOverrides[prov.kind] || {};
    const isConnected = Boolean(prov.hasAuth || override.hasSavedKey);
    const activeHarnesses =
      Array.isArray(override.harnesses) && override.harnesses.length > 0
        ? override.harnesses
        : Array.isArray(prov.harnesses) && prov.harnesses.length > 0
        ? prov.harnesses
        : ['pi_core'];

    const allModels = Array.isArray(prov.models) ? prov.models : [];
    const customAdded = Array.isArray(override.customModels) ? override.customModels : [];
    const mergedModels = [...customAdded, ...allModels];

    const enabledSet =
      Array.isArray(override.enabledModels) && override.enabledModels.length > 0
        ? new Set(override.enabledModels)
        : null;

    const visibleModels = enabledSet
      ? mergedModels.filter((m) => enabledSet.has(m.id) || enabledSet.has(m.bareId))
      : mergedModels;

    const sections = [];
    const byHarness = new Map();
    const connKey = `conn:${prov.kind}`;

    for (const m of visibleModels) {
      const hId = m.harness || 'pi_core';
      if (!activeHarnesses.includes(hId)) continue;
      const hMeta = harnessMetaFor(hId);

      let section = byHarness.get(hId);
      if (!section) {
        section = {
          key: hId,
          harness: hId,
          label: hMeta.label,
          options: [],
        };
        byHarness.set(hId, section);
        sections.push(section);
      }

      const optKey = modelRowKey(connKey, hId, m.id);
      if (section.options.some((o) => o.key === optKey)) continue;

      section.options.push({
        key: optKey,
        value: m.id,
        bareId: m.bareId || m.id,
        label: m.label || m.name || m.id,
        name: m.name || m.label || m.id,
        description: m.description || null,
        metaLine: formatModelMetaLine(m),
        pricing: m.pricing || null,
        ratings: m.ratings || null,
        contextLabel: m.contextLabel || null,
        isDefault: Boolean(m.isDefault),
        searchCaption: override.name || prov.title,
        metadata: {
          connectionSlug: prov.vaultSlug || prov.kind,
          connectionNamespace:
            prov.secretKind === 'custom_provider' ? 'custom' : 'standard',
          connectionMode:
            prov.secretKind === 'subscription_provider' || prov.authType === 'oauth'
              ? 'self_managed'
              : 'agenta',
          harness: hId,
          provider: prov.kind,
          connectionKey: connKey,
        },
      });
    }

    groups.push({
      key: connKey,
      id: prov.kind,
      label: override.name || prov.title,
      subtitle: prov.subtitle,
      mono: prov.mono,
      color: prov.color,
      secretKind: prov.secretKind,
      hasAuth: isConnected,
      keyPreview:
        override.keyPreview ||
        prov.keyPreview ||
        (isConnected ? 'Configured' : 'Not connected'),
      harnesses: activeHarnesses,
      fields: prov.fields || [],
      allModels: mergedModels,
      defaultModels: prov.defaultModels || [],
      tag:
        prov.secretKind === 'subscription_provider'
          ? 'Subscription'
          : prov.secretKind === 'custom_provider'
          ? 'Custom'
          : undefined,
      sections,
      options: sections.flatMap((s) => s.options),
    });
  }

  // Sort: Connected providers first, then canonical Agenta providers in catalog order
  return [
    ...groups.filter((g) => g.hasAuth),
    ...groups.filter((g) => !g.hasAuth),
  ];
}

export function resolveSelectedModelOption(groups, current) {
  const connected = groups.filter((g) => g.hasAuth);
  const sourceGroups = connected.length > 0 ? connected : groups;
  const allOptions = sourceGroups.flatMap((g) =>
    g.options.map((opt) => ({ group: g, option: opt }))
  );
  if (!current?.modelId && allOptions.length > 0) {
    return allOptions[0];
  }
  const targetId = String(current?.modelId || '');
  const allAcrossCatalog = groups.flatMap((g) =>
    g.options.map((opt) => ({ group: g, option: opt }))
  );
  const sameModel = allAcrossCatalog.filter(
    ({ option }) =>
      option.value === targetId ||
      option.bareId === targetId ||
      bareModelId(option.value, option.metadata?.provider) === bareModelId(targetId)
  );
  const sameHarness = current?.harness
    ? sameModel.filter(({ option }) => option.metadata?.harness === current.harness)
    : sameModel;
  const pool = sameHarness.length > 0 ? sameHarness : sameModel;
  const exact = pool.find(
    ({ option }) =>
      (!current?.slug || option.metadata?.connectionSlug === current.slug) &&
      (!current?.mode || option.metadata?.connectionMode === current.mode)
  );
  return exact || pool[0] || allOptions[0] || null;
}

/* ==========================================================================
   4. Main Component: AgentaModelPicker
   ========================================================================== */

export default function AgentaModelPicker({
  projectName = '',
  currentSpec,
  openTrigger = null,
  onSelectModelConfig,
}) {
  const [agentaCatalog, setAgentaCatalog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState({ top: 120, right: 16 });
  const [searchTerm, setSearchTerm] = useState('');
  const [hoveredGroupKey, setHoveredGroupKey] = useState(null);

  // Provider Drawer State (ProviderDrawer.tsx: level = 'catalog' | 'connection')
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerSearch, setDrawerSearch] = useState('');
  const [drawerView, setDrawerView] = useState({ level: 'catalog', kind: null, group: null });
  const [fieldValues, setFieldValues] = useState({});
  const [connNameInput, setConnNameInput] = useState('');
  const [selectedHarnesses, setSelectedHarnesses] = useState(['pi_core']);
  const [modelFilterInput, setModelFilterInput] = useState('');
  const [customModelSlugInput, setCustomModelSlugInput] = useState('');
  const [enabledModelsDraft, setEnabledModelsDraft] = useState([]);
  const [savingProvider, setSavingProvider] = useState(false);
  const [providerError, setProviderError] = useState(null);

  const [localOverrides, setLocalOverrides] = useState(() => {
    try {
      const saved = localStorage.getItem('80degrees_agenta_provider_overrides_v2');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  const popoverRef = useRef(null);
  const triggerRef = useRef(null);
  const searchInputRef = useRef(null);

  const fetchAgentaCatalog = useCallback(async () => {
    try {
      const qs = projectName ? `?project=${encodeURIComponent(projectName)}` : '';
      const res = await fetch(`${API_BASE_URL}/api/company/agenta-model-catalog${qs}`);
      if (res.ok) {
        const data = await res.json();
        setAgentaCatalog(data);
      }
    } catch {}
    setLoading(false);
  }, [projectName]);

  useEffect(() => {
    fetchAgentaCatalog();
  }, [fetchAgentaCatalog]);

  useEffect(() => {
    if (!popoverOpen) return;
    const handleOutside = (e) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target)) {
        setPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [popoverOpen]);

  useEffect(() => {
    if (popoverOpen) {
      setTimeout(() => searchInputRef.current?.focus(), 30);
    } else {
      setSearchTerm('');
    }
  }, [popoverOpen]);

  const groups = useMemo(
    () => buildFullProviderGroups(agentaCatalog?.providers || [], localOverrides),
    [agentaCatalog?.providers, localOverrides]
  );

  const resolvedSelection = useMemo(
    () =>
      resolveSelectedModelOption(groups, {
        modelId: currentSpec?.modelId,
        harness: currentSpec?.harness || 'pi_core',
        slug: currentSpec?.slug,
        mode: currentSpec?.mode || 'agenta',
      }),
    [groups, currentSpec?.modelId, currentSpec?.harness, currentSpec?.slug, currentSpec?.mode]
  );

  const connectedGroups = useMemo(() => groups.filter((g) => g.hasAuth), [groups]);

  useEffect(() => {
    if (popoverOpen && connectedGroups.length > 0) {
      const initialKey =
        resolvedSelection?.group?.hasAuth && resolvedSelection?.group?.key
          ? resolvedSelection.group.key
          : connectedGroups[0]?.key;
      setHoveredGroupKey(initialKey);
    }
  }, [popoverOpen, connectedGroups, resolvedSelection]);

  const lastHandledTriggerTsRef = useRef(0);
  useEffect(() => {
    if (!openTrigger?.ts || openTrigger.ts === lastHandledTriggerTsRef.current || loading) {
      return;
    }
    lastHandledTriggerTsRef.current = openTrigger.ts;
    const needsProviderKey =
      connectedGroups.length === 0 ||
      (resolvedSelection?.group && !resolvedSelection.group.hasAuth);
    if (needsProviderKey) {
      setPopoverOpen(false);
      setDrawerView({ level: 'catalog', kind: null, group: null });
      setDrawerOpen(true);
      return;
    }
    triggerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setPopoverPos({
        top: Math.round(rect.bottom + 6),
        right: Math.max(12, Math.round(window.innerWidth - rect.right)),
      });
    }
    setPopoverOpen(true);
  }, [openTrigger, loading, connectedGroups.length, resolvedSelection]);
  const handlePickOption = useCallback(
    (option) => {
      const meta = option.metadata || {};
      const nextHarness = meta.harness || 'pi_core';
      const nextProvider = meta.provider || null;
      const nextMode = meta.connectionMode || 'agenta';
      const nextSlug = meta.connectionSlug || null;
      const nextNamespace = meta.connectionNamespace || null;
      const nextLlm = composeModelValue({
        modelId: option.value,
        provider: nextProvider,
        mode: nextMode,
        slug: nextSlug,
        namespace: nextNamespace,
        existing: currentSpec?.llm,
      });

      onSelectModelConfig({
        modelId: option.value,
        provider: nextProvider,
        mode: nextMode,
        slug: nextSlug,
        namespace: nextNamespace,
        harness: nextHarness,
        llm: nextLlm,
      });
      setPopoverOpen(false);
    },
    [currentSpec?.llm, onSelectModelConfig]
  );

  const handleOpenConnectionCard = (group) => {
    const override = localOverrides[group.id] || {};
    setFieldValues(override.fieldValues || {});
    setConnNameInput(override.name || group.label || group.id);
    setSelectedHarnesses(override.harnesses || group.harnesses || ['pi_core']);
    setModelFilterInput('');
    setCustomModelSlugInput('');
    const allIds = (group.allModels || []).map((m) => m.id);
    setEnabledModelsDraft(
      Array.isArray(override.enabledModels) && override.enabledModels.length > 0
        ? override.enabledModels
        : allIds
    );
    setProviderError(null);
    setDrawerView({ level: 'connection', kind: group.id, group });
  };

  const handleSaveProviderConnection = async (e) => {
    e?.preventDefault();
    const kind = drawerView.kind;
    const group = drawerView.group;
    if (!kind || !group) return;
    setSavingProvider(true);
    setProviderError(null);

    try {
      const apiKeyVal = (fieldValues.apiKey || fieldValues.bearerToken || '').trim();
      const baseUrlVal = (fieldValues.apiBaseUrl || '').trim();

      if (group.secretKind === 'custom_provider' && baseUrlVal) {
        const res = await fetch(`${API_BASE_URL}/api/models/custom-providers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: kind === 'custom' ? connNameInput.trim() || 'custom-endpoint' : kind,
            name: connNameInput.trim() || group.label,
            baseUrl: baseUrlVal,
            apiKey: apiKeyVal || undefined,
            format: fieldValues.protocol === 'anthropic' ? 'anthropic' : 'openai',
          }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.detail || 'Failed to save custom endpoint');
        }
      } else if (apiKeyVal) {
        const targetProvider = kind === 'gemini' ? 'google' : kind;
        const res = await fetch(`${API_BASE_URL}/api/auth/api-key`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: targetProvider,
            api_key: apiKeyVal,
          }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.detail || 'Failed to save API key');
        }
        if (projectName) {
          const vaultRes = await fetch(
            `${API_BASE_URL}/api/projects/${encodeURIComponent(
              projectName
            )}/company/vault/provider-key`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                kind,
                title: group.label,
                apiKey: apiKeyVal,
              }),
            }
          );
          if (!vaultRes.ok && vaultRes.status !== 503) {
            const vaultErr = await vaultRes.json().catch(() => ({}));
            throw new Error(vaultErr.detail || `Failed to sync key to vault (HTTP ${vaultRes.status})`);
          }
        }
      }
      const hasCredentialInput = Object.values(fieldValues).some(
        (v) => typeof v === 'string' && v.trim().length > 0
      );

      const nextOverrides = {
        ...localOverrides,
        [kind]: {
          ...(localOverrides[kind] || {}),
          name: connNameInput.trim() || undefined,
          harnesses: selectedHarnesses.length > 0 ? selectedHarnesses : ['pi_core'],
          enabledModels: enabledModelsDraft,
          fieldValues,
          hasSavedKey: Boolean(group.hasAuth || hasCredentialInput),
          keyPreview: apiKeyVal
            ? `${apiKeyVal.slice(0, 4)}••••${apiKeyVal.slice(-4)}`
            : group.keyPreview,
        },
      };
      setLocalOverrides(nextOverrides);
      try {
        localStorage.setItem(
          '80degrees_agenta_provider_overrides_v2',
          JSON.stringify(nextOverrides)
        );
      } catch {}

      await fetchAgentaCatalog();
      setDrawerView({ level: 'catalog', kind: null, group: null });
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : 'Could not save provider');
    } finally {
      setSavingProvider(false);
    }
  };

  const handleDisconnectProvider = async (kind) => {
    setProviderError(null);
    try {
      const targetProvider = kind === 'gemini' ? 'google' : kind;
      const delRes = await fetch(`${API_BASE_URL}/api/auth/api-key/${encodeURIComponent(targetProvider)}`, {
        method: 'DELETE',
      });
      if (!delRes.ok && delRes.status !== 404) {
        const errData = await delRes.json().catch(() => ({}));
        throw new Error(errData.detail || `Could not remove API key (HTTP ${delRes.status})`);
      }
      if (projectName) {
        const vaultDelRes = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(
            projectName
          )}/company/vault/provider-key/${encodeURIComponent(kind)}`,
          { method: 'DELETE' }
        );
        if (!vaultDelRes.ok && vaultDelRes.status !== 404 && vaultDelRes.status !== 503) {
          const errData = await vaultDelRes.json().catch(() => ({}));
          throw new Error(errData.detail || `Could not remove vault key (HTTP ${vaultDelRes.status})`);
        }
      }
      const nextOverrides = { ...localOverrides };
      delete nextOverrides[kind];
      setLocalOverrides(nextOverrides);
      try {
        localStorage.setItem(
          '80degrees_agenta_provider_overrides_v2',
          JSON.stringify(nextOverrides)
        );
      } catch {}

      await fetchAgentaCatalog();
      setDrawerView({ level: 'catalog', kind: null, group: null });
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : 'Could not disconnect provider');
    }
  };

  const isSearching = searchTerm.trim().length > 0;
  const filteredGroups = useMemo(() => {
    if (!isSearching) return connectedGroups;
    const q = searchTerm.trim().toLowerCase();
    return connectedGroups
      .map((g) => {
        const providerMatches =
          g.label?.toLowerCase().includes(q) || g.id?.toLowerCase().includes(q);
        const matchingOptions = providerMatches
          ? g.options
          : g.options.filter(
              (opt) =>
                opt.label.toLowerCase().includes(q) ||
                opt.value.toLowerCase().includes(q) ||
                (opt.description && opt.description.toLowerCase().includes(q)) ||
                (opt.metadata?.harness &&
                  harnessMetaFor(opt.metadata.harness).label.toLowerCase().includes(q))
            );
        return {
          ...g,
          options: matchingOptions,
        };
      })
      .filter((g) => g.options.length > 0);
  }, [connectedGroups, isSearching, searchTerm]);

  const activeFlyoutGroup = useMemo(
    () =>
      connectedGroups.find((g) => g.key === hoveredGroupKey) ||
      connectedGroups[0] ||
      null,
    [connectedGroups, hoveredGroupKey]
  );

  const selectedHarnessMeta = harnessMetaFor(
    resolvedSelection?.option?.metadata?.harness || currentSpec?.harness || 'pi_core'
  );
  const selectedModelLabel =
    resolvedSelection?.option?.label ||
    bareModelId(currentSpec?.modelId) ||
    'Select a model…';

  const subscriptionGroups = useMemo(
    () => groups.filter((g) => g.secretKind === 'subscription_provider'),
    [groups]
  );
  const filteredCatalogGroups = useMemo(() => {
    const q = drawerSearch.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.label?.toLowerCase().includes(q) ||
        g.id?.toLowerCase().includes(q) ||
        g.subtitle?.toLowerCase().includes(q)
    );
  }, [groups, drawerSearch]);

  if (loading) {
    return <div className="ag-mp-loading">Loading models…</div>;
  }

  return (
    <div className="ag-mp-root" ref={popoverRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`ag-mp-trigger ${popoverOpen ? 'is-open' : ''}`}
        onClick={() => {
          if (!popoverOpen && triggerRef.current) {
            const rect = triggerRef.current.getBoundingClientRect();
            setPopoverPos({
              top: Math.round(rect.bottom + 6),
              right: Math.max(12, Math.round(window.innerWidth - rect.right)),
            });
          }
          setPopoverOpen((v) => !v);
        }}
        aria-expanded={popoverOpen}
      >
        <span className="ag-mp-trigger__left">
          {resolvedSelection?.group && (
            <span
              className="ag-mp-provider-badge"
              style={{ backgroundColor: resolvedSelection.group.color || '#2563EB' }}
            >
              {resolvedSelection.group.mono}
            </span>
          )}
          <span className="ag-mp-trigger__label">{selectedModelLabel}</span>
        </span>

        <span className="ag-mp-trigger__right">
          <span
            className="ag-mp-harness-chip"
            style={{
              backgroundColor: `${selectedHarnessMeta.color}22`,
              color: selectedHarnessMeta.color,
            }}
          >
            {selectedHarnessMeta.label}
          </span>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      </button>

      {/* ====================================================================
          Agenta 2-Column Connection-First Cascade Popover (All Providers & Models)
          ==================================================================== */}
      {popoverOpen && (
        <div
          className="ag-mp-popover"
          style={{ top: `${popoverPos.top}px`, right: `${popoverPos.right}px` }}
          role="dialog"
          aria-label="Select model"
        >
          <div className="ag-mp-popover__search">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              ref={searchInputRef}
              type="text"
              className="ag-mp-popover__search-input"
              placeholder="Search models…"
              onChange={(e) => setSearchTerm(e.target.value)}
            />
            {searchTerm && (
              <button
                type="button"
                className="ag-mp-popover__search-clear"
                onClick={() => {
                  setSearchTerm('');
                  searchInputRef.current?.focus();
                }}
              >
                ×
              </button>
            )}
          </div>

          {isSearching ? (
            /* Flat Search Results View */
            <div className="ag-mp-popover__flat-list">
              {filteredGroups.length === 0 ? (
                <div className="ag-mp-popover__empty">No matching models</div>
              ) : (
                filteredGroups.map((group) => (
                  <div key={group.key} className="ag-mp-flat-group">
                    <div className="ag-mp-flat-group__header">
                      <span>{group.label}</span>
                    </div>
                    {group.options.map((opt) => {
                      const isSelected = resolvedSelection?.option?.key === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          className={`ag-mp-model-row ${isSelected ? 'is-selected' : ''}`}
                          onClick={() => handlePickOption(opt)}
                        >
                          <span className="ag-mp-model-row__name">{opt.label}</span>
                          {isSelected && <span className="ag-mp-model-row__check">✓</span>}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          ) : (
            connectedGroups.length === 0 ? (
              <div className="ag-mp-popover__empty" style={{ padding: '20px 16px' }}>
                <div style={{ marginBottom: '10px' }}>
                  No model providers connected yet.
                </div>
                <button
                  type="button"
                  className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                  onClick={() => {
                    setPopoverOpen(false);
                    setDrawerView({ level: 'catalog', kind: null, group: null });
                    setDrawerOpen(true);
                  }}
                >
                  Connect a model provider
                </button>
              </div>
            ) : (
              /* Clean Two-Column Cascade: Connected Providers -> Models */
              <div className="ag-mp-cascade">
                <div className="ag-mp-cascade__connections" role="listbox" aria-label="Providers">
                  {connectedGroups.map((group) => {
                    const isHovered = activeFlyoutGroup?.key === group.key;
                    return (
                      <button
                        key={group.key}
                        type="button"
                        role="option"
                        aria-selected={isHovered}
                        className={`ag-mp-conn-row ${isHovered ? 'is-active' : ''}`}
                        onMouseEnter={() => setHoveredGroupKey(group.key)}
                        onClick={() => setHoveredGroupKey(group.key)}
                      >
                        <span
                          className="ag-mp-provider-badge"
                          style={{ backgroundColor: group.color || '#2563EB' }}
                        >
                          {group.mono}
                        </span>
                        <span className="ag-mp-conn-row__name">{group.label}</span>
                        <span className="ag-mp-conn-row__dot" title="Connected" />
                        <span className="ag-mp-conn-row__count">{group.options.length}</span>
                        <span className="ag-mp-conn-row__caret">›</span>
                      </button>
                    );
                  })}
                </div>

                <div className="ag-mp-cascade__models" role="listbox" aria-label="Models">
                  {activeFlyoutGroup ? (
                    activeFlyoutGroup.sections.map((section) => {
                      const singleSection = activeFlyoutGroup.sections.length === 1;
                      return (
                        <div key={section.key} className="ag-mp-harness-section">
                          <div className="ag-mp-harness-section__header">
                            <span>
                              {singleSection ? `via ${section.label}` : section.label}
                            </span>
                          </div>
                          {section.options.map((opt) => {
                            const isSelected = resolvedSelection?.option?.key === opt.key;
                            return (
                              <button
                                key={opt.key}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                className={`ag-mp-model-row ${isSelected ? 'is-selected' : ''}`}
                                onClick={() => handlePickOption(opt)}
                              >
                                <span className="ag-mp-model-row__name">{opt.label}</span>
                                {isSelected && (
                                  <span className="ag-mp-model-row__check">✓</span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      );
                    })
                  ) : (
                    <div className="ag-mp-popover__empty">Select a provider</div>
                  )}
                </div>
              </div>
            )
          )}

          <div className="ag-mp-popover__footer">
            <button
              type="button"
              className="ag-mp-manage-btn"
              onClick={() => {
                setPopoverOpen(false);
                setDrawerView({ level: 'catalog', kind: null, group: null });
                setDrawerOpen(true);
              }}
            >
              <span>+ Manage model providers</span>
            </button>
          </div>
        </div>
      )}

      {/* ====================================================================
          Agenta Model Providers Drawer (ProviderDrawer.tsx & ProviderConnectionCard.tsx)
          ==================================================================== */}
      {drawerOpen && (
        <div className="ag-spec-modal-backdrop" onClick={() => setDrawerOpen(false)}>
          <div className="ag-mp-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="ag-mp-drawer__header">
              <div className="ag-mp-drawer__header-left">
                {drawerView.level === 'connection' && (
                  <button
                    type="button"
                    className="ag-mp-drawer__back"
                    onClick={() =>
                      setDrawerView({ level: 'catalog', kind: null, group: null })
                    }
                  >
                    ←
                  </button>
                )}
                <span className="ag-mp-drawer__title">
                  {drawerView.level === 'connection'
                    ? drawerView.group?.label || drawerView.kind
                    : 'Model providers'}
                </span>
              </div>
              <button
                type="button"
                className="ag-spec-modal__close"
                onClick={() => setDrawerOpen(false)}
              >
                ×
              </button>
            </div>

            {drawerView.level === 'catalog' ? (
              <div className="ag-mp-drawer__body">
                <input
                  type="text"
                  className="ag-spec-inline-form__input"
                  placeholder="Search providers…"
                  value={drawerSearch}
                  onChange={(e) => setDrawerSearch(e.target.value)}
                />

                {!drawerSearch.trim() && connectedGroups.length > 0 && (
                  <div className="ag-mp-drawer__group">
                    <div className="ag-mp-drawer__group-label">Connected</div>
                    {connectedGroups.map((conn) => (
                      <button
                        key={conn.key}
                        type="button"
                        className="ag-mp-drawer-row"
                        onClick={() => handleOpenConnectionCard(conn)}
                      >
                        <span
                          className="ag-mp-provider-badge"
                          style={{ backgroundColor: conn.color }}
                        >
                          {conn.mono}
                        </span>
                        <span className="ag-mp-drawer-row__name">{conn.label}</span>
                        <span className="ag-mp-drawer-row__dot" />
                        <span className="ag-mp-conn-row__caret">›</span>
                      </button>
                    ))}
                  </div>
                )}

                {!drawerSearch.trim() && subscriptionGroups.length > 0 && (
                  <div className="ag-mp-drawer__group">
                    <div className="ag-mp-drawer__group-label">Subscriptions</div>
                    {subscriptionGroups.map((sub) => (
                      <button
                        key={sub.key}
                        type="button"
                        className="ag-mp-drawer-row"
                        onClick={() => handleOpenConnectionCard(sub)}
                      >
                        <span
                          className="ag-mp-provider-badge"
                          style={{ backgroundColor: sub.color }}
                        >
                          {sub.mono}
                        </span>
                        <span className="ag-mp-drawer-row__name">{sub.label}</span>
                        <span className="ag-mp-drawer-row__action">
                          {sub.hasAuth ? 'Connected' : 'Connect'}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                <div className="ag-mp-drawer__group">
                  <div className="ag-mp-drawer__group-label">Add a provider</div>
                  {filteredCatalogGroups
                    .filter(
                      (cat) =>
                        Boolean(drawerSearch.trim()) ||
                        (!cat.hasAuth && cat.secretKind !== 'subscription_provider')
                    )
                    .map((cat) => (
                      <button
                        key={cat.key}
                        type="button"
                        className="ag-mp-drawer-row"
                        onClick={() => handleOpenConnectionCard(cat)}
                      >
                        <span
                          className="ag-mp-provider-badge"
                          style={{ backgroundColor: cat.color }}
                        >
                          {cat.mono}
                        </span>
                        <span className="ag-mp-drawer-row__name">{cat.label}</span>
                        <span className="ag-mp-drawer-row__action">
                          {cat.hasAuth ? 'Configure' : 'Connect'}
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            ) : (
              /* Level 2: ProviderConnectionCard (Declarative Fields + Harnesses + Full Active Models List) */
              <form className="ag-mp-drawer__body" onSubmit={handleSaveProviderConnection}>
                {providerError && (
                  <div className="ag-mp-drawer__error">{providerError}</div>
                )}

                {/* Declarative Credential Fields from Agenta providerFields.ts */}
                {(drawerView.group?.fields || []).map((field) => (
                  <div key={field.key} className="ag-mp-field">
                    <label className="ag-mp-field__label">
                      {field.label}
                      {drawerView.group?.envVar && field.key === 'apiKey'
                        ? ` (${drawerView.group.envVar})`
                        : ''}
                    </label>
                    {field.type === 'select' ? (
                      <PermissionPolicySelect
                        value={fieldValues[field.key] || field.options?.[0]?.value || ''}
                        ariaLabel={field.label}
                        options={(field.options || []).map((opt) => ({
                          value: opt.value,
                          title: opt.label,
                        }))}
                        onChange={(val) =>
                          setFieldValues((prev) => ({
                            ...prev,
                            [field.key]: val,
                          }))
                        }
                      />
                    ) : field.type === 'json' ? (
                      <textarea
                        rows={4}
                        className="ag-spec-modal__textarea"
                        placeholder={field.placeholder}
                        value={fieldValues[field.key] || ''}
                        onChange={(e) =>
                          setFieldValues((prev) => ({
                            ...prev,
                            [field.key]: e.target.value,
                          }))
                        }
                      />
                    ) : (
                      <input
                        type={field.type === 'password' ? 'password' : 'text'}
                        className="ag-spec-inline-form__input"
                        placeholder={
                          drawerView.group?.hasAuth && field.type === 'password'
                            ? `${drawerView.group.keyPreview} (leave blank to keep existing)`
                            : field.placeholder
                        }
                        value={fieldValues[field.key] || ''}
                        onChange={(e) =>
                          setFieldValues((prev) => ({
                            ...prev,
                            [field.key]: e.target.value,
                          }))
                        }
                      />
                    )}
                    {field.note && (
                      <span className="ag-mp-field__note">{field.note}</span>
                    )}
                  </div>
                ))}

                <div className="ag-mp-field">
                  <label className="ag-mp-field__label">Connection name (optional)</label>
                  <input
                    type="text"
                    className="ag-spec-inline-form__input"
                    placeholder="Default provider name"
                    value={connNameInput}
                    onChange={(e) => setConnNameInput(e.target.value)}
                  />
                </div>

                {/* Harnesses Policy Section */}
                <div className="ag-mp-field">
                  <label className="ag-mp-field__label">Harnesses that can use this connection</label>
                  <div className="ag-mp-harness-checks">
                    {(drawerView.group?.harnesses || ['pi_core']).map((hId) => {
                      const hMeta = harnessMetaFor(hId);
                      const checked = selectedHarnesses.includes(hId);
                      return (
                        <label key={hId} className="ag-mp-harness-check">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedHarnesses((prev) =>
                                prev.includes(hId)
                                  ? prev.filter((x) => x !== hId)
                                  : [...prev, hId]
                              )
                            }
                          />
                          <span>{hMeta.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Full Active Models Section (All models for this provider) */}
                <div className="ag-mp-field">
                  <div className="ag-mp-field__row-header">
                    <label className="ag-mp-field__label">
                      Active models ({enabledModelsDraft.length} /{' '}
                      {(drawerView.group?.allModels || []).length})
                    </label>
                    <div className="ag-mp-field__quick-actions">
                      <button
                        type="button"
                        className="ag-mp-text-btn"
                        onClick={() =>
                          setEnabledModelsDraft(
                            (drawerView.group?.allModels || []).map((m) => m.id)
                          )
                        }
                      >
                        Select all
                      </button>
                      {(drawerView.group?.defaultModels || []).length > 0 && (
                        <button
                          type="button"
                          className="ag-mp-text-btn"
                          onClick={() =>
                            setEnabledModelsDraft(drawerView.group.defaultModels)
                          }
                        >
                          Defaults only
                        </button>
                      )}
                    </div>
                  </div>

                  <input
                    type="text"
                    className="ag-spec-inline-form__input"
                    placeholder={`Search ${(drawerView.group?.allModels || []).length} models…`}
                    value={modelFilterInput}
                    onChange={(e) => setModelFilterInput(e.target.value)}
                  />

                  <div className="ag-mp-custom-model-add">
                    <input
                      type="text"
                      className="ag-spec-inline-form__input"
                      placeholder="Add custom model slug (e.g. gpt-4.1-custom)"
                      value={customModelSlugInput}
                      onChange={(e) => setCustomModelSlugInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="ag-spec-inline-form__btn"
                      onClick={() => {
                        const clean = customModelSlugInput.trim();
                        if (!clean) return;
                        const fullId = clean.includes('/')
                          ? clean
                          : `${drawerView.kind}/${clean}`;
                        if (!enabledModelsDraft.includes(fullId)) {
                          setEnabledModelsDraft((p) => [fullId, ...p]);
                        }
                        setCustomModelSlugInput('');
                      }}
                    >
                      Add
                    </button>
                  </div>

                  <div className="ag-mp-active-models-list">
                    {(drawerView.group?.allModels || [])
                      .filter(
                        (m) =>
                          !modelFilterInput.trim() ||
                          m.label.toLowerCase().includes(modelFilterInput.toLowerCase()) ||
                          m.id.toLowerCase().includes(modelFilterInput.toLowerCase())
                      )
                      .map((m) => {
                        const checked = enabledModelsDraft.includes(m.id);
                        return (
                          <label
                            key={`${m.harness}:${m.id}`}
                            className="ag-mp-active-model-item"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setEnabledModelsDraft((prev) =>
                                  prev.includes(m.id)
                                    ? prev.filter((x) => x !== m.id)
                                    : [...prev, m.id]
                                )
                              }
                            />
                            <span className="ag-mp-active-model-item__name">{m.label}</span>
                            {m.contextLabel && (
                              <span className="ag-mp-active-model-item__id">{m.contextLabel}</span>
                            )}
                          </label>
                        );
                      })}
                  </div>
                </div>

                <div className="ag-mp-drawer__footer">
                  {drawerView.group?.hasAuth && (
                    <button
                      type="button"
                      className="ag-spec-inline-form__btn ag-mp-disconnect-btn"
                      onClick={() => handleDisconnectProvider(drawerView.kind)}
                    >
                      Disconnect
                    </button>
                  )}
                  <div className="ag-mp-drawer__footer-right">
                    <button
                      type="button"
                      className="ag-spec-inline-form__btn"
                      onClick={() =>
                        setDrawerView({ level: 'catalog', kind: null, group: null })
                      }
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingProvider}
                      className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                    >
                      {savingProvider ? 'Saving…' : 'Done'}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
