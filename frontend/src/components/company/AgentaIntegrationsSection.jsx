import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { API_BASE_URL } from '../../config';
import { PermissionPolicySelect, PolicyGlyph } from './AgentaPermissionsSection';
import './AgentSpecPanel.css';
/* ==========================================================================
   1. Agenta Wire Types, Tool Utils & Integration Permission Policy
      Exact port of `toolUtils.ts` and `integrationPolicy.ts`
   ========================================================================== */

export const INTEGRATION_PRESETS = [
  {
    value: 'always_ask',
    label: 'Always ask',
    help: 'Approval before every run',
    rowLabel: 'Always asks',
    permission: 'ask',
  },
  {
    value: 'ask_writes',
    label: 'Ask for write and delete',
    help: 'Read-only tools run automatically',
    rowLabel: 'Allow reads',
    permission: 'allow_reads',
  },
  {
    value: 'allow_all',
    label: 'Allow all',
    help: 'Everything runs without asking',
    rowLabel: 'Allow all',
    permission: 'allow',
  },
  {
    value: 'deny_all',
    label: 'Deny all',
    help: 'Tools stay listed but never run',
    rowLabel: 'Denied',
    permission: 'deny',
  },
  {
    value: 'follow_agent',
    label: 'Follow agent policy',
    help: 'Follows agent policy for every tool',
    rowLabel: 'Follows agent policy',
    permission: 'inherit',
  },
  {
    value: 'custom',
    label: 'Custom',
    help: 'Per-tool permissions below',
    rowLabel: 'Custom',
    permission: null,
    separatorBefore: true,
    disabled: true,
  },
];

export const DEFAULT_INTEGRATION_PRESET = 'allow_all';

export const DEFAULT_INTEGRATION_PERMISSIONS = {
  default: 'allow',
  tools: {},
};

export const TOOL_PERMISSION_OPTIONS = [
  { value: 'ask', label: 'Always ask', help: 'Approval before every run' },
  { value: 'allow', label: 'Allow', help: 'Runs without asking' },
  { value: 'deny', label: 'Deny', help: 'Never runs' },
  { value: 'inherit', label: 'Follow agent policy', help: "Uses the agent's permission policy" },
];

const VALID_PERMISSIONS = new Set(['inherit', 'allow', 'ask', 'deny', 'allow_reads']);

export function isGatewayPermission(val) {
  return typeof val === 'string' && VALID_PERMISSIONS.has(val);
}

export function integrationPresetDef(preset) {
  return (
    INTEGRATION_PRESETS.find((d) => d.value === preset) ||
    INTEGRATION_PRESETS.find((d) => d.value === DEFAULT_INTEGRATION_PRESET)
  );
}

export function presetPermissions(preset, current) {
  const def = integrationPresetDef(preset);
  if (!def.permission) return current;
  return { default: def.permission, tools: {} };
}

export function readIntegrationPreset(permissions) {
  const safePerms = permissions || DEFAULT_INTEGRATION_PERMISSIONS;
  const toolsMap = safePerms.tools && typeof safePerms.tools === 'object' ? safePerms.tools : {};
  const overrideCount = Object.keys(toolsMap).length;
  if (overrideCount > 0) return { preset: 'custom', overrideCount };
  const def = INTEGRATION_PRESETS.find((d) => d.permission === safePerms.default);
  return { preset: def?.value ?? DEFAULT_INTEGRATION_PRESET, overrideCount: 0 };
}

export function integrationPermissionSummary(permissions) {
  const { preset, overrideCount } = readIntegrationPreset(permissions);
  const { rowLabel } = integrationPresetDef(preset);
  return {
    preset,
    label: preset === 'custom' ? `${rowLabel} · ${overrideCount}` : rowLabel,
  };
}

export function savedToolPermission(permissions, toolKey) {
  const safePerms = permissions || DEFAULT_INTEGRATION_PERMISSIONS;
  return safePerms.tools?.[toolKey] ?? safePerms.default ?? 'allow';
}

export function shownToolPermission(permissions, tool) {
  const saved = savedToolPermission(permissions, tool.key);
  if (saved !== 'allow_reads') return saved;
  return tool.readOnly === true ? 'allow' : 'ask';
}

export function mergeToolPermission(permissions, toolKey, permission) {
  const safePerms = permissions || DEFAULT_INTEGRATION_PERMISSIONS;
  return {
    default: safePerms.default || 'allow',
    tools: { ...(safePerms.tools || {}), [toolKey]: permission },
  };
}

export function partitionToolsByAccess(tools) {
  const readOnly = [];
  const write = [];
  for (const tool of tools) {
    if (tool.readOnly === true) readOnly.push(tool);
    else write.push(tool);
  }
  return { readOnly, write };
}

export function rollupGroupPermission(permissions, tools) {
  if (!tools || tools.length === 0) return null;
  const first = shownToolPermission(permissions, tools[0]);
  for (let i = 1; i < tools.length; i++) {
    if (shownToolPermission(permissions, tools[i]) !== first) {
      return 'mixed';
    }
  }
  return first;
}

export function rollupLabel(rollup) {
  if (!rollup) return '';
  if (rollup === 'mixed') return 'Mixed';
  if (rollup === 'allow') return 'All allowed';
  if (rollup === 'ask') return 'Always ask';
  if (rollup === 'deny') return 'All denied';
  if (rollup === 'inherit') return 'Follows agent policy';
  return rollup;
}

export function withStaleTools(catalogTools, permissions) {
  const safePerms = permissions || DEFAULT_INTEGRATION_PERMISSIONS;
  const knownKeys = new Set(catalogTools.map((t) => t.key));
  const extras = [];
  for (const savedKey of Object.keys(safePerms.tools || {})) {
    if (savedKey && !knownKeys.has(savedKey)) {
      extras.push({
        key: savedKey,
        name: savedKey
          .toLowerCase()
          .replace(/_/g, ' ')
          .replace(/\b\w/g, (c) => c.toUpperCase()),
        readOnly: false,
        stale: true,
      });
    }
  }
  return extras.length > 0 ? [...catalogTools, ...extras] : catalogTools;
}

export function parseGatewayConnection(tool) {
  if (!tool || typeof tool !== 'object' || Array.isArray(tool)) return null;
  if (tool.type === 'gateway_connection' && tool.connection && typeof tool.connection === 'object') {
    const conn = tool.connection;
    const provider = typeof conn.provider === 'string' && conn.provider ? conn.provider : 'composio';
    const integration = typeof conn.integration === 'string' ? conn.integration : '';
    const slug = typeof conn.slug === 'string' ? conn.slug : '';
    const user = conn.account_source === 'user';
    if (!integration || (!slug && !user)) return null;
    const rawPerms = tool.policy?.permissions;
    const toolsMap = {};
    if (rawPerms?.tools && typeof rawPerms.tools === 'object') {
      for (const [k, v] of Object.entries(rawPerms.tools)) {
        if (k && isGatewayPermission(v)) toolsMap[k] = v;
      }
    }
    return {
      provider,
      integration,
      connection: user ? '' : slug,
      ...(user ? { accountSource: 'user' } : {}),
      permissions: {
        default: isGatewayPermission(rawPerms?.default) ? rawPerms.default : 'allow',
        tools: toolsMap,
      },
    };
  }
  if (typeof tool.slug === 'string' && tool.slug && !tool.type) {
    return {
      provider: tool.provider || 'composio',
      integration: tool.integration || tool.slug,
      connection: tool.connectionSlug || `${tool.slug}-default`,
      permissions: tool.permissions || { ...DEFAULT_INTEGRATION_PERMISSIONS },
    };
  }
  return null;
}

export function buildGatewayConnectionEntry(view) {
  return {
    type: 'gateway_connection',
    connection: {
      provider: view.provider || 'composio',
      integration: view.integration,
      ...(view.accountSource === 'user'
        ? { account_source: 'user' }
        : { slug: view.connection }),
    },
    policy: {
      permissions: {
        default: view.permissions?.default || 'allow',
        tools: { ...(view.permissions?.tools || {}) },
      },
    },
  };
}

export function buildIntegrationRows(tools = []) {
  const rows = [];
  const byKey = new Map();
  tools.forEach((item, index) => {
    const parsed = parseGatewayConnection(item);
    if (!parsed) return;
    const key = `${parsed.provider}:${parsed.integration}`;
    if (!byKey.has(key)) {
      const row = {
        provider: parsed.provider,
        integration: parsed.integration,
        entry: parsed,
        entryIndex: index,
        legacyIndices: [],
      };
      byKey.set(key, row);
      rows.push(row);
    }
  });
  return rows;
}

export function upsertGatewayConnection(tools = [], nextEntry) {
  const built = buildGatewayConnectionEntry(nextEntry);
  const idx = tools.findIndex((t) => {
    const p = parseGatewayConnection(t);
    return p && p.provider === nextEntry.provider && p.integration === nextEntry.integration;
  });
  if (idx >= 0) {
    const copy = [...tools];
    copy[idx] = built;
    return copy;
  }
  return [...tools, built];
}

export function removeIntegrationRow(tools = [], target) {
  return tools.filter((t) => {
    const p = parseGatewayConnection(t);
    return !(p && p.provider === target.provider && p.integration === target.integration);
  });
}

/* ==========================================================================
   2. ProviderLogo, LogoTile & Integration Detail Cache
      Exact port of `sectionGroups.tsx`, `useToolIntegrationDetail.ts`
   ========================================================================== */

const PlugsGlyph = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M237.66,18.34a8,8,0,0,0-11.32,0L192,52.69,179.31,40a8,8,0,0,0-11.31,11.31l2,2-30.63,30.63a32,32,0,0,0,0,45.25l31.44,31.44a32,32,0,0,0,45.25,0L246.69,130l2,2A8,8,0,0,0,260,120.69L247.31,108l34.35-34.34A8,8,0,0,0,237.66,18.34ZM204.69,149.31a16,16,0,0,1-22.63,0L150.63,117.9a16,16,0,0,1,0-22.63L181.25,64.63l54.06,54.06ZM141.66,146.34a8,8,0,0,1,0,11.32L120,179.31l14.69,14.69a8,8,0,0,1-11.31,11.31l-2-2L90.75,233.94a32,32,0,0,1-45.25,0L14.06,202.5a32,32,0,0,1,0-45.25L44.69,126.63l-2-2A8,8,0,0,1,54,113.31L68.69,128l21.65-21.66a8,8,0,0,1,11.32,11.32L80,139.31l28.69,28.69,21.65-21.66A8,8,0,0,1,141.66,146.34ZM97.37,191.31,56.69,150.63,25.37,181.94a16,16,0,0,0,0,22.63L56.81,236a16,16,0,0,0,22.63,0Z" />
  </svg>
);

const CaretRightIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

const CaretDownIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const PlusSmallIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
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

const CheckSmallIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const RefreshSmallIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
  </svg>
);

const integrationDetailCache = new Map();

export function humanizeIntegrationKey(key) {
  return String(key || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function defaultComposioLogoUrl(integrationKey) {
  if (!integrationKey) return null;
  return `https://logos.composio.dev/api/${encodeURIComponent(String(integrationKey).toLowerCase())}`;
}

export function useIntegrationDetail(projectName, integrationKey) {
  const [detail, setDetail] = useState(() =>
    integrationKey ? integrationDetailCache.get(integrationKey) || null : null
  );

  useEffect(() => {
    if (!projectName || !integrationKey) return;
    if (integrationDetailCache.has(integrationKey)) {
      setDetail(integrationDetailCache.get(integrationKey));
      return;
    }
    let cancelled = false;
    fetch(
      `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/tools/catalog/providers/composio/integrations/${encodeURIComponent(
        integrationKey
      )}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.integration) {
          integrationDetailCache.set(integrationKey, data.integration);
          setDetail(data.integration);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectName, integrationKey]);

  return detail;
}

/**
 * Exact port of Agenta's `ProviderLogo` (`sectionGroups.tsx:22-49`)
 * and `LogoTile` (`AgentIntegrationDrawer.tsx:135-141`).
 */
export function ProviderLogo({ logo, integrationKey, size = 18 }) {
  const [failed, setFailed] = useState(false);
  const resolvedSrc = logo || defaultComposioLogoUrl(integrationKey);

  useEffect(() => {
    setFailed(false);
  }, [resolvedSrc]);

  if (!resolvedSrc || failed) {
    return (
      <span className="ag-int-provider-fallback">
        <PlugsGlyph size={size} />
      </span>
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      className="ag-int-provider-logo"
      onError={() => setFailed(true)}
    />
  );
}

export function LogoTile({ logo, integrationKey, size = 18 }) {
  return (
    <span className="ag-int-logo-tile">
      <ProviderLogo logo={logo} integrationKey={integrationKey} size={size} />
    </span>
  );
}

/* ==========================================================================
   3. ToolManagementList (Side Panel Section Body)
      Exact port of `ToolManagementList.tsx`
   ========================================================================== */

function IntegrationListRow({
  projectName,
  row,
  connections,
  onOpenIntegration,
  onRemoveIntegration,
}) {
  const detail = useIntegrationDetail(projectName, row.integration);
  const displayName = detail?.name || humanizeIntegrationKey(row.integration) || 'Other';
  const logo = detail?.logo ?? null;
  const entry = row.entry;
  const permSummary = integrationPermissionSummary(entry.permissions);
  const matchedConn =
    entry.accountSource === 'user'
      ? null
      : connections.find(
          (c) => c.slug === entry.connection && c.integration_key === row.integration
        );
  const connLabel =
    entry.accountSource === 'user'
      ? 'Personal account'
      : matchedConn?.name || entry.connection || row.integration;
  const isPending =
    matchedConn && matchedConn.flags && matchedConn.flags.is_valid === false;

  return (
    <div
      role="button"
      tabIndex={0}
      className={`ag-spec-item-row ag-spec-item-row--clickable ${
        isPending ? 'ag-spec-item-row--warning' : ''
      }`}
      onClick={() => onOpenIntegration?.(row)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpenIntegration?.(row);
        }
      }}
    >
      <LogoTile logo={logo} integrationKey={row.integration} size={18} />
      <div className="ag-spec-item-row__info">
        <div className="ag-spec-item-row__title-line">
          <span className="ag-spec-item-row__name">{displayName}</span>
          <span className="ag-spec-item-row__policy-tag">{permSummary.label}</span>
          {isPending && (
            <span className="ag-spec-item-row__status-tag">Pending</span>
          )}
        </div>
        <span className="ag-spec-item-row__sub">
          {`Integration · ${connLabel}`}
        </span>
      </div>
      <button
        type="button"
        className="ag-spec-item-row__remove"
        onClick={(e) => {
          e.stopPropagation();
          onRemoveIntegration?.(row);
        }}
        title={`Remove ${displayName}`}
        aria-label={`Remove ${displayName}`}
      >
        <TrashSmallIcon size={13} />
      </button>
      <span className="ag-spec-item-row__chevron">
        <CaretRightIcon size={14} />
      </span>
    </div>
  );
}

export function ToolManagementList({
  projectName,
  integrationRows = [],
  connections = [],
  onOpenIntegration,
  onRemoveIntegration,
}) {
  if (integrationRows.length === 0) {
    return <span className="ag-spec-empty-line">No integrations yet</span>;
  }

  return (
    <div className="ag-spec-item-list">
      {integrationRows.map((row) => (
        <IntegrationListRow
          key={`${row.provider}:${row.integration}`}
          projectName={projectName}
          row={row}
          connections={connections}
          onOpenIntegration={onOpenIntegration}
          onRemoveIntegration={onRemoveIntegration}
        />
      ))}
    </div>
  );
}

/* ==========================================================================
   4. ConnectDrawer (Create / Authorize Connection Modal)
      Exact port of `ConnectDrawer.tsx`
   ========================================================================== */

function isDesktopShellExternalAvailable() {
  if (typeof window === 'undefined') return false;
  if (typeof window.crbnDesktop?.openExternal === 'function') return true;
  if (typeof window.require === 'function') {
    try {
      const { shell } = window.require('electron');
      if (typeof shell?.openExternal === 'function') return true;
    } catch {}
  }
  return false;
}

export function prepareComposioAuthPopup(appLabel = 'Integration') {
  if (typeof window === 'undefined' || isDesktopShellExternalAvailable()) {
    return null;
  }
  try {
    const w = 620;
    const h = 740;
    const left = Math.max(20, Math.round((window.screen.width - w) / 2));
    const top = Math.max(20, Math.round((window.screen.height - h) / 2));
    const popup = window.open(
      'about:blank',
      'crbn_composio_auth',
      `popup=yes,width=${w},height=${h},left=${left},top=${top}`
    );
    if (popup && popup.document) {
      popup.document.title = `Connecting ${appLabel}…`;
      popup.document.body.innerHTML =
        '<div style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;height:90vh;color:#555;font-size:14px;">Preparing secure sign-in…</div>';
    }
    return popup;
  } catch {
    return null;
  }
}

export function launchComposioAuthUrl(targetUrl, preopenedPopup = null) {
  if (!targetUrl || typeof window === 'undefined') return;
  if (typeof window.crbnDesktop?.openExternal === 'function') {
    window.crbnDesktop.openExternal(targetUrl);
    return;
  }
  if (typeof window.require === 'function') {
    try {
      const { shell } = window.require('electron');
      if (typeof shell?.openExternal === 'function') {
        shell.openExternal(targetUrl);
        return;
      }
    } catch {}
  }
  if (preopenedPopup && !preopenedPopup.closed) {
    try {
      preopenedPopup.location.replace(targetUrl);
      preopenedPopup.focus?.();
      return;
    } catch {}
  }
  window.open(targetUrl, 'crbn_composio_auth');
}

export function closeComposioAuthPopup(popup) {
  if (!popup) return;
  try {
    if (!popup.closed) popup.close();
  } catch {}
}

function extractApiErrorMessage(errBody, status) {
  const detail = errBody?.detail;
  if (typeof detail === 'string' && detail.trim()) return detail.trim();
  if (detail && typeof detail === 'object' && typeof detail.message === 'string') {
    return detail.message.trim();
  }
  if (typeof errBody?.message === 'string' && errBody.message.trim()) {
    return errBody.message.trim();
  }
  if (typeof errBody?.error === 'string' && errBody.error.trim()) {
    return errBody.error.trim();
  }
  return `Connection failed (HTTP ${status})`;
}

export async function bindIntegrationAcrossCompanyTeam(
  projectName,
  { provider = 'composio', integration, connectionSlug }
) {
  const cleanInt = String(integration || '').trim().toLowerCase();
  const cleanSlug = String(connectionSlug || '').trim();
  if (!projectName || !cleanInt || !cleanSlug) return null;
  const res = await fetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(
      projectName
    )}/company/integrations/bind`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider,
        integration: cleanInt,
        connectionSlug: cleanSlug,
      }),
    }
  );
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(extractApiErrorMessage(errBody, res.status));
  }
  return await res.json().catch(() => null);
}

export function ConnectIntegrationModal({
  open,
  projectName,
  integration,
  existingCount = 0,
  onClose,
  onConnected,
}) {
  const integrationKey = String(integration?.key || '').trim().toLowerCase();
  const catalogDetail = useIntegrationDetail(
    open ? projectName : null,
    open ? integrationKey : null
  );
  const mergedIntegration = catalogDetail
    ? { ...integration, ...catalogDetail, key: integrationKey || catalogDetail.key }
    : integration;

  const displayName =
    mergedIntegration?.name ||
    humanizeIntegrationKey(integrationKey) ||
    'Integration';
  const authSchemes = Array.isArray(mergedIntegration?.auth_schemes)
    ? mergedIntegration.auth_schemes
    : ['oauth'];
  const modes = useMemo(() => {
    const list = [];
    if (authSchemes.some((s) => String(s).toLowerCase().includes('oauth'))) {
      list.push('oauth');
    }
    if (
      authSchemes.some(
        (s) =>
          String(s).toLowerCase().includes('api_key') ||
          String(s).toLowerCase().includes('basic')
      )
    ) {
      list.push('api_key');
    }
    return list.length > 0 ? list : ['oauth'];
  }, [authSchemes]);

  const seedName =
    existingCount > 0 ? `${displayName} ${existingCount + 1}` : displayName;
  const [name, setName] = useState(seedName);
  const [selectedMode, setSelectedMode] = useState(modes[0] || 'oauth');
  const [loading, setLoading] = useState(false);
  const [waitingOauth, setWaitingOauth] = useState(false);
  const [authRedirectUrl, setAuthRedirectUrl] = useState(null);
  const [error, setError] = useState(null);
  const oauthCleanupRef = useRef(null);

  const stopOAuthWatch = useCallback(() => {
    if (oauthCleanupRef.current) {
      oauthCleanupRef.current();
      oauthCleanupRef.current = null;
    }
  }, []);

  useEffect(() => {
    setName(seedName);
    setSelectedMode(modes[0] || 'oauth');
    setWaitingOauth(false);
    setAuthRedirectUrl(null);
    setError(null);
    return () => stopOAuthWatch();
  }, [seedName, modes, open, stopOAuthWatch]);

  if (!open || !integration || typeof document === 'undefined') return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!name.trim() || !integrationKey) {
      setError('Enter a name for this connection.');
      return;
    }
    stopOAuthWatch();
    setLoading(true);
    setError(null);
    setAuthRedirectUrl(null);

    // Pre-open popup synchronously on click in web browsers so popup blockers never block OAuth
    const preopenedPopup = prepareComposioAuthPopup(displayName);

    try {
      const baseToolsUrl = `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/tools`;

      // Reuse & refresh an existing pending connection for this integration if one exists
      let createdConn = null;
      const qParams = new URLSearchParams({
        provider_key: 'composio',
        integration_key: integrationKey,
      });
      const qRes = await fetch(`${baseToolsUrl}/connections/query?${qParams.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }).catch(() => null);
      const qData = qRes?.ok ? await qRes.json().catch(() => null) : null;
      const pendingMatch = (Array.isArray(qData?.connections) ? qData.connections : []).find(
        (c) =>
          String(c?.integration_key || '').toLowerCase() === integrationKey &&
          c?.flags?.is_valid === false &&
          c?.id
      );
      if (pendingMatch?.id) {
        const refRes = await fetch(
          `${baseToolsUrl}/connections/${encodeURIComponent(pendingMatch.id)}/refresh`,
          { method: 'POST' }
        ).catch(() => null);
        if (refRes?.ok) {
          const refData = await refRes.json().catch(() => null);
          createdConn = refData?.connection || null;
        }
      }

      if (!createdConn) {
        const slug = `${integrationKey.replace(/[^a-z0-9-]+/g, '-')}-${name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 18)}-${Math.random().toString(36).slice(2, 5)}`;
        const res = await fetch(`${baseToolsUrl}/connections/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            connection: {
              slug,
              name: name.trim(),
              provider_key: 'composio',
              integration_key: integrationKey,
              data: {
                auth_scheme: selectedMode,
              },
            },
          }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(extractApiErrorMessage(errBody, res.status));
        }
        const data = await res.json();
        createdConn = data?.connection;
      }

      const redirectUrl = createdConn?.data?.redirect_url;
      if (typeof redirectUrl === 'string' && redirectUrl) {
        setAuthRedirectUrl(redirectUrl);
        launchComposioAuthUrl(redirectUrl, preopenedPopup);
        const connId = createdConn?.id;
        const connSlug = createdConn?.slug;
        if (!connId) {
          throw new Error(
            'Sign-in page opened, but no connection ID was returned to verify completion.'
          );
        }
        setWaitingOauth(true);
        let settled = false;

        const settleConnected = async (finalConn) => {
          if (settled) return;
          settled = true;
          stopOAuthWatch();
          closeComposioAuthPopup(preopenedPopup);
          const resolvedConn = finalConn || createdConn;
          if (resolvedConn?.slug) {
            await bindIntegrationAcrossCompanyTeam(projectName, {
              provider: 'composio',
              integration: integrationKey,
              connectionSlug: resolvedConn.slug,
            }).catch(() => null);
          }
          setWaitingOauth(false);
          await onConnected?.(resolvedConn, 'project');
          onClose();
        };

        const onWindowMessage = async (event) => {
          const d = event?.data;
          if (!d || d.type !== 'tools:oauth:complete') return;
          if (typeof d.slug === 'string' && connSlug && d.slug !== connSlug) return;
          if (
            typeof d.slug !== 'string' &&
            typeof d.integration === 'string' &&
            d.integration.toLowerCase() !== integrationKey
          ) {
            return;
          }
          try {
            const checkRes = await fetch(
              `${baseToolsUrl}/connections/${encodeURIComponent(connId)}`
            );
            const checkData = checkRes.ok ? await checkRes.json().catch(() => null) : null;
            if (checkData?.connection?.flags?.is_valid === true) {
              await settleConnected(checkData.connection);
            }
          } catch {}
        };
        window.addEventListener('message', onWindowMessage);

        let ticks = 0;
        const pollId = window.setInterval(async () => {
          if (settled) return;
          ticks += 1;
          if (ticks > 150) {
            stopOAuthWatch();
            setWaitingOauth(false);
            setError('Sign-in timed out after 3 minutes. Click Connect to try again.');
            return;
          }
          try {
            const checkRes = await fetch(
              `${baseToolsUrl}/connections/${encodeURIComponent(connId)}`
            );
            if (checkRes.ok) {
              const checkData = await checkRes.json().catch(() => null);
              if (checkData?.connection?.flags?.is_valid === true) {
                await settleConnected(checkData.connection);
              }
            }
          } catch {}
        }, 1200);

        oauthCleanupRef.current = () => {
          window.removeEventListener('message', onWindowMessage);
          window.clearInterval(pollId);
        };
        return;
      }

      // No-auth toolkit: immediately valid -> bind across whole company team
      closeComposioAuthPopup(preopenedPopup);
      if (createdConn?.slug) {
        await bindIntegrationAcrossCompanyTeam(projectName, {
          provider: 'composio',
          integration: integrationKey,
          connectionSlug: createdConn.slug,
        }).catch(() => null);
      }
      await onConnected?.(createdConn, 'project');
      onClose();
    } catch (err) {
      closeComposioAuthPopup(preopenedPopup);
      setError(err instanceof Error ? err.message : 'Failed to create connection');
    } finally {
      setLoading(false);
    }
  };

  return createPortal(
    <div
      className="ag-spec-modal-backdrop"
      style={{ zIndex: 10030 }}
      onClick={() => {
        stopOAuthWatch();
        onClose();
      }}
    >
      <div
        className="ag-spec-modal ag-int-connect-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`Connect ${displayName}`}
      >
        <div className="ag-spec-modal__header">
          <div className="ag-int-connect-modal__title-wrap">
            <LogoTile
              logo={mergedIntegration?.logo}
              integrationKey={integrationKey}
              size={18}
            />
            <span className="ag-spec-modal__title" style={{ fontFamily: 'inherit' }}>
              Connect {displayName}
            </span>
          </div>
          <button
            type="button"
            className="ag-spec-modal__close"
            onClick={() => {
              stopOAuthWatch();
              onClose();
            }}
          >
            ×
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="ag-spec-modal__body">
            {mergedIntegration?.description && (
              <p className="ag-int-connect-modal__desc">{mergedIntegration.description}</p>
            )}

            <label className="ag-int-field">
              <span className="ag-int-field__label">Account label</span>
              <input
                type="text"
                className="ag-spec-inline-form__input"
                placeholder={`e.g. ${displayName}`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={waitingOauth}
                autoFocus
              />
            </label>

            {modes.length > 1 && (
              <div className="ag-int-field">
                <span className="ag-int-field__label">Sign-in method</span>
                <PermissionPolicySelect
                  value={selectedMode}
                  disabled={waitingOauth}
                  ariaLabel="Sign-in method"
                  options={modes.map((m) => ({
                    value: m,
                    title: m === 'oauth' ? 'Browser sign-in (OAuth)' : 'API key (hosted)',
                    help:
                      m === 'oauth'
                        ? `Authorize ${displayName} in your browser`
                        : 'Enter your API key on the secure Composio page',
                  }))}
                  onChange={(val) => setSelectedMode(val)}
                />
              </div>
            )}

            {waitingOauth && (
              <div className="ag-int-info-banner">
                <div>Finish signing in to {displayName} in your browser window…</div>
                {authRedirectUrl && (
                  <a
                    href={authRedirectUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(ev) => {
                      if (isDesktopShellExternalAvailable()) {
                        ev.preventDefault();
                        launchComposioAuthUrl(authRedirectUrl, null);
                      }
                    }}
                    style={{
                      display: 'inline-block',
                      marginTop: 6,
                      fontWeight: 600,
                      color: 'var(--red)',
                      textDecoration: 'underline',
                    }}
                  >
                    Open sign-in page again ↗
                  </a>
                )}
              </div>
            )}
            {error && <div className="ag-int-error-banner">{error}</div>}
          </div>

          <div className="ag-spec-modal__footer">
            <button
              type="button"
              className="ag-spec-inline-form__btn"
              onClick={() => {
                stopOAuthWatch();
                setWaitingOauth(false);
                onClose();
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || waitingOauth}
              className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
            >
              {waitingOauth ? 'Waiting for sign-in…' : loading ? 'Opening sign-in…' : 'Connect'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}

/* ==========================================================================
   5. AgentIntegrationDrawer ("Add integration" Catalog & Connected Apps Drawer)
      Exact port of `AgentIntegrationDrawer.tsx` & `useToolCatalogIntegrations.ts`
      with infinite cursor pagination across all ~2000 Composio integrations
   ========================================================================== */

const CHUNK_SIZE = 20;
const PREFETCH = 2;

export function AgentIntegrationDrawer({
  open,
  projectName,
  integrationRows = [],
  connections = [],
  onClose,
  onAddIntegration,
  onAddPersonalIntegration,
  onRefreshConnections,
}) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [category, setCategory] = useState('');
  const [categories, setCategories] = useState([]);

  // Infinite pagination state (matches `useToolCatalogIntegrations.ts`)
  const [pages, setPages] = useState([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isFetchingNextPage, setIsFetchingNextPage] = useState(false);
  const [targetPages, setTargetPages] = useState(1 + PREFETCH);

  const [connectedCollapsed, setConnectedCollapsed] = useState(false);
  const [choosingKey, setChoosingKey] = useState(null);
  const [selectedSlugByKey, setSelectedSlugByKey] = useState({});
  const [connectTarget, setConnectTarget] = useState(null);

  const bodyRef = useRef(null);
  const sentinelRef = useRef(null);
  const isFetchingRef = useRef(false);
  const queryGenRef = useRef(0);

  // Debounce search query by 250ms (`AgentIntegrationDrawer.tsx:440`)
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  // Reset filters on close (`AgentIntegrationDrawer.tsx:446`)
  useEffect(() => {
    if (!open) {
      setQuery('');
      setDebouncedQuery('');
      setCategory('');
    }
  }, [open]);

  // Fetch categories once when drawer opens
  useEffect(() => {
    if (!open || !projectName) return;
    let cancelled = false;
    fetch(
      `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/tools/catalog/providers/composio/categories/`
    )
      .then((r) => (r.ok ? r.json() : { categories: [] }))
      .then((data) => {
        if (!cancelled && Array.isArray(data?.categories)) {
          setCategories(data.categories);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, projectName]);

  // Server-side search (>= 3 chars) flattens across all categories (`useToolCatalogIntegrations.ts:32-35`)
  const effectiveSearch = debouncedQuery.length >= 3 ? debouncedQuery : '';
  const effectiveCategory = effectiveSearch ? '' : category;

  // Reset and load page 1 whenever (open, projectName, effectiveSearch, effectiveCategory) changes
  useEffect(() => {
    if (!open || !projectName) return;
    const gen = ++queryGenRef.current;
    isFetchingRef.current = false;
    setIsFetchingNextPage(false);
    setIsLoading(true);
    setPages([]);
    setTotal(0);
    setNextCursor(null);
    setTargetPages(1 + PREFETCH);

    const params = new URLSearchParams();
    params.set('limit', String(CHUNK_SIZE));
    if (effectiveSearch) params.set('search', effectiveSearch);
    if (effectiveCategory) params.set('category', effectiveCategory);

    fetch(
      `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/tools/catalog/providers/composio/integrations/?${params.toString()}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((pageData) => {
        if (queryGenRef.current !== gen || !pageData) return;
        const firstPageItems = Array.isArray(pageData.integrations)
          ? pageData.integrations
          : [];
        firstPageItems.forEach((item) => {
          if (item?.key) integrationDetailCache.set(item.key, item);
        });
        setPages([firstPageItems]);
        setTotal(typeof pageData.total === 'number' ? pageData.total : firstPageItems.length);
        setNextCursor(pageData.cursor || null);
      })
      .catch(() => {})
      .finally(() => {
        if (queryGenRef.current === gen) {
          setIsLoading(false);
        }
      });
  }, [open, projectName, effectiveSearch, effectiveCategory]);

  // Prefetch / fetch next page while pages.length < targetPages and nextCursor exists
  useEffect(() => {
    if (!open || !projectName || isLoading || isFetchingRef.current) return;
    if (!nextCursor || pages.length >= targetPages) return;

    const gen = queryGenRef.current;
    const cursorToFetch = nextCursor;
    isFetchingRef.current = true;
    setIsFetchingNextPage(true);

    const params = new URLSearchParams();
    params.set('limit', String(CHUNK_SIZE));
    params.set('cursor', cursorToFetch);
    if (effectiveSearch) params.set('search', effectiveSearch);
    if (effectiveCategory) params.set('category', effectiveCategory);

    fetch(
      `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/tools/catalog/providers/composio/integrations/?${params.toString()}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((pageData) => {
        if (queryGenRef.current !== gen || !pageData) return;
        const nextItems = Array.isArray(pageData.integrations)
          ? pageData.integrations
          : [];
        nextItems.forEach((item) => {
          if (item?.key) integrationDetailCache.set(item.key, item);
        });
        setPages((prev) => [...prev, nextItems]);
        setNextCursor(pageData.cursor || null);
      })
      .catch(() => {})
      .finally(() => {
        if (queryGenRef.current === gen) {
          isFetchingRef.current = false;
          setIsFetchingNextPage(false);
        }
      });
  }, [
    open,
    projectName,
    isLoading,
    nextCursor,
    pages.length,
    targetPages,
    effectiveSearch,
    effectiveCategory,
  ]);

  const requestMore = useCallback(() => {
    setTargetPages((t) => Math.max(t, pages.length) + PREFETCH);
  }, [pages.length]);

  // IntersectionObserver sentinel inside drawer scroll body
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !open) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && nextCursor && !isFetchingRef.current) {
          requestMore();
        }
      },
      { root: bodyRef.current, rootMargin: '260px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, nextCursor, requestMore]);

  // Flatten and deduplicate across cursor boundaries (`dedupeBy(i => i.key)`)
  const catalogIntegrations = useMemo(() => {
    const seen = new Set();
    const list = [];
    for (const page of pages) {
      for (const item of page) {
        if (!item?.key || seen.has(item.key)) continue;
        seen.add(item.key);
        list.push(item);
      }
    }
    return list;
  }, [pages]);

  // Group workspace connections by (provider, integrationKey)
  const connectedGroups = useMemo(() => {
    const map = new Map();
    for (const conn of connections) {
      if (!conn.integration_key || !conn.slug) continue;
      const provider = conn.provider_key || 'composio';
      const key = `${provider}:${conn.integration_key}`;
      if (!map.has(key)) {
        map.set(key, {
          provider,
          integrationKey: conn.integration_key,
          connections: [],
        });
      }
      map.get(key).connections.push(conn);
    }
    return [...map.values()];
  }, [connections]);

  const rowsByIntegration = useMemo(
    () =>
      new Map(
        integrationRows.map((r) => [`${r.provider}:${r.integration}`, r])
      ),
    [integrationRows]
  );

  const rawQ = query.trim().toLowerCase();

  const filteredConnectedGroups = useMemo(() => {
    return connectedGroups.filter((g) => {
      const catMeta =
        integrationDetailCache.get(g.integrationKey) ||
        catalogIntegrations.find((i) => i.key === g.integrationKey);
      if (
        !rawQ &&
        category &&
        catMeta?.categories &&
        !catMeta.categories.some(
          (c) => String(c).toLowerCase() === category.toLowerCase()
        )
      ) {
        return false;
      }
      if (!rawQ) return true;
      const name = catMeta?.name || humanizeIntegrationKey(g.integrationKey);
      return (
        g.integrationKey.toLowerCase().includes(rawQ) ||
        name.toLowerCase().includes(rawQ) ||
        g.connections.some((c) => c.name?.toLowerCase().includes(rawQ))
      );
    });
  }, [connectedGroups, catalogIntegrations, category, rawQ]);

  const filteredCatalogRows = useMemo(() => {
    if (!rawQ) return catalogIntegrations;
    return catalogIntegrations.filter(
      (item) =>
        item.key?.toLowerCase().includes(rawQ) ||
        item.name?.toLowerCase().includes(rawQ) ||
        item.description?.toLowerCase().includes(rawQ)
    );
  }, [catalogIntegrations, rawQ]);

  const handleDeleteConnection = async (connId) => {
    if (!connId || !projectName) return;
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          projectName
        )}/company/tools/connections/${encodeURIComponent(connId)}`,
        { method: 'DELETE' }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        window.alert(err?.detail || `Failed to delete connection (HTTP ${res.status}).`);
      }
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Network error deleting connection.');
    }
    onRefreshConnections?.();
  };

  const handleRefreshConnection = async (connId, appName = 'Integration') => {
    if (!connId || !projectName) return;
    const preopenedPopup = prepareComposioAuthPopup(appName);
    try {
      const baseToolsUrl = `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/tools`;
      const res = await fetch(
        `${baseToolsUrl}/connections/${encodeURIComponent(connId)}/refresh`,
        { method: 'POST' }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        closeComposioAuthPopup(preopenedPopup);
        window.alert(extractApiErrorMessage(data, res.status));
      } else if (typeof data?.connection?.data?.redirect_url === 'string') {
        launchComposioAuthUrl(data.connection.data.redirect_url, preopenedPopup);
        // Poll briefly so list flips from Pending -> Connected automatically once user signs in
        let polls = 0;
        const timer = window.setInterval(async () => {
          polls += 1;
          if (polls > 90) {
            window.clearInterval(timer);
            return;
          }
          try {
            const checkRes = await fetch(
              `${baseToolsUrl}/connections/${encodeURIComponent(connId)}`
            );
            const checkData = checkRes.ok ? await checkRes.json().catch(() => null) : null;
            if (checkData?.connection?.flags?.is_valid === true) {
              window.clearInterval(timer);
              closeComposioAuthPopup(preopenedPopup);
              if (checkData.connection.slug && checkData.connection.integration_key) {
                await bindIntegrationAcrossCompanyTeam(projectName, {
                  provider: 'composio',
                  integration: checkData.connection.integration_key,
                  connectionSlug: checkData.connection.slug,
                }).catch(() => null);
              }
              onRefreshConnections?.();
            }
          } catch {}
        }, 1500);
      } else {
        closeComposioAuthPopup(preopenedPopup);
      }
    } catch (err) {
      closeComposioAuthPopup(preopenedPopup);
      window.alert(err instanceof Error ? err.message : 'Network error refreshing connection.');
    }
    onRefreshConnections?.();
  };
  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div className="ag-spec-modal-backdrop" style={{ zIndex: 10020 }} onClick={onClose}>
      <div
        className="ag-int-drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Add integration"
      >
        <div className="ag-int-drawer__header">
          <div className="ag-int-drawer__title-row">
            <PlugsGlyph size={16} />
            <span className="ag-int-drawer__title">Add integration</span>
          </div>
          <button type="button" className="ag-spec-modal__close" onClick={onClose}>
            ×
          </button>
        </div>

        {/* Search + Category Filter Bar */}
        <div className="ag-int-drawer__filters">
          <div className="ag-int-search">
            <SearchSmallIcon size={13} />
            <input
              type="text"
              className="ag-int-search__input"
              placeholder="Search apps..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
            {query && (
              <button
                type="button"
                className="ag-int-search__clear"
                onClick={() => setQuery('')}
              >
                ×
              </button>
            )}
          </div>

          <div className="ag-int-category-select-wrap">
            <PermissionPolicySelect
              value={category}
              ariaLabel="Filter by category"
              align="end"
              options={[
                { value: '', title: 'All categories' },
                ...categories.map((c) => ({
                  value: c.id,
                  title: c.name,
                })),
              ]}
              onChange={(val) => setCategory(val)}
            />
          </div>
        </div>

        <div
          ref={bodyRef}
          className="ag-int-drawer__body"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (
              el.scrollHeight - el.scrollTop - el.clientHeight < 260 &&
              nextCursor &&
              !isFetchingRef.current
            ) {
              requestMore();
            }
          }}
        >
          {/* 1. Connected in your workspace */}
          {filteredConnectedGroups.length > 0 && (
            <div className="ag-int-group">
              <button
                type="button"
                className="ag-int-group__header"
                onClick={() => setConnectedCollapsed((v) => !v)}
              >
                <span className="ag-int-group__title">Connected</span>
                <span className="ag-int-group__count">
                  {filteredConnectedGroups.length}
                </span>
                <span
                  className={`ag-spec-section__caret ${
                    !connectedCollapsed ? 'is-open' : ''
                  }`}
                >
                  <CaretDownIcon size={12} />
                </span>
              </button>

              {!connectedCollapsed && (
                <div className="ag-int-group__list">
                  {filteredConnectedGroups.map((group) => {
                    const gKey = `${group.provider}:${group.integrationKey}`;
                    const existingRow = rowsByIntegration.get(gKey);
                    const isAdded = Boolean(existingRow);
                    const multiple = group.connections.length > 1;
                    const single = group.connections[0];
                    const catMeta =
                      integrationDetailCache.get(group.integrationKey) ||
                      catalogIntegrations.find((i) => i.key === group.integrationKey);
                    const displayName =
                      catMeta?.name || humanizeIntegrationKey(group.integrationKey);
                    const isChoosing = choosingKey === gKey;
                    const selectedSlug =
                      selectedSlugByKey[gKey] ??
                      existingRow?.entry?.connection ??
                      single?.slug ??
                      '';

                    return (
                      <div
                        key={gKey}
                        className={`ag-int-catalog-row ${
                          isChoosing ? 'is-choosing' : ''
                        }`}
                      >
                        <div
                          className="ag-int-catalog-row__main"
                          onClick={() => {
                            if (isChoosing) return;
                            if (multiple) {
                              setChoosingKey(gKey);
                            } else if (!isAdded && single?.slug) {
                              onAddIntegration(
                                {
                                  provider: group.provider,
                                  integration: group.integrationKey,
                                },
                                single.slug
                              );
                            }
                          }}
                        >
                          <LogoTile
                            logo={catMeta?.logo}
                            integrationKey={group.integrationKey}
                            size={18}
                          />
                          <div className="ag-spec-item-row__info">
                            <div className="ag-spec-item-row__title-line">
                              <span className="ag-spec-item-row__name">
                                {multiple
                                  ? displayName
                                  : single?.name || displayName}
                              </span>
                              {single?.flags?.is_valid === false && (
                                <span className="ag-spec-item-row__status-tag">
                                  Pending
                                </span>
                              )}
                            </div>
                            <span className="ag-spec-item-row__sub">
                              {multiple
                                ? `${group.connections.length} connections`
                                : catMeta?.description ||
                                  `${displayName} · ${
                                    single?.data?.auth_scheme === 'api_key'
                                      ? 'API Key'
                                      : 'OAuth'
                                  }`}
                            </span>
                          </div>

                          <div
                            className="ag-int-catalog-row__actions"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {multiple ? (
                              <button
                                type="button"
                                className="ag-spec-inline-form__btn"
                                onClick={() =>
                                  setChoosingKey(isChoosing ? null : gKey)
                                }
                              >
                                {isChoosing ? 'Cancel' : isAdded ? 'Change' : 'Choose'}
                              </button>
                            ) : isAdded ? (
                              <span className="ag-int-added-pill">
                                <CheckSmallIcon size={12} />
                                <span>Added</span>
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="ag-spec-section__add-btn"
                                onClick={() =>
                                  single?.slug &&
                                  onAddIntegration(
                                    {
                                      provider: group.provider,
                                      integration: group.integrationKey,
                                    },
                                    single.slug
                                  )
                                }
                                title={`Add ${displayName}`}
                              >
                                <PlusSmallIcon size={14} />
                              </button>
                            )}

                            {!multiple && single?.id && (
                              <>
                                {single?.flags?.is_valid === false ? (
                                  <button
                                    type="button"
                                    className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                                    onClick={() => handleRefreshConnection(single.id, displayName)}
                                  >
                                    Finish sign-in
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="ag-spec-section__add-btn"
                                    onClick={() => handleRefreshConnection(single.id, displayName)}
                                    title="Reconnect account"
                                  >
                                    <RefreshSmallIcon size={12} />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="ag-spec-item-row__remove"
                                  onClick={() => handleDeleteConnection(single.id)}
                                  title="Delete connection"
                                >
                                  <TrashSmallIcon size={12} />
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {isChoosing && (
                          <div className="ag-int-chooser">
                            {group.connections.map((conn) => (
                              <label
                                key={conn.slug}
                                className="ag-int-chooser__option"
                              >
                                <input
                                  type="radio"
                                  name={`choose_${gKey}`}
                                  value={conn.slug}
                                  checked={selectedSlug === conn.slug}
                                  onChange={() =>
                                    setSelectedSlugByKey((prev) => ({
                                      ...prev,
                                      [gKey]: conn.slug,
                                    }))
                                  }
                                />
                                <span className="ag-int-chooser__name">
                                  {conn.name || conn.slug}
                                </span>
                                <span className="ag-int-chooser__slug">
                                  {conn.slug}
                                </span>
                              </label>
                            ))}
                            <div className="ag-int-chooser__footer">
                              <button
                                type="button"
                                className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                                onClick={() => {
                                  if (selectedSlug) {
                                    onAddIntegration(
                                      {
                                        provider: group.provider,
                                        integration: group.integrationKey,
                                      },
                                      selectedSlug
                                    );
                                  }
                                  setChoosingKey(null);
                                }}
                              >
                                {isAdded ? 'Use connection' : `Add ${displayName}`}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 2. All apps catalog (`AgentIntegrationDrawer.tsx:634-660`) */}
          <div className="ag-int-group">
            <div className="ag-int-group__header ag-int-group__header--static">
              <span className="ag-int-group__title">All apps</span>
              {!isLoading && (
                <span className="ag-int-group__count">
                  {total || filteredCatalogRows.length}
                </span>
              )}
            </div>

            {isLoading && filteredCatalogRows.length === 0 ? (
              <span className="ag-spec-empty-line ag-int-loading-more">
                Loading integrations catalog…
              </span>
            ) : filteredCatalogRows.length === 0 ? (
              <span className="ag-spec-empty-line ag-int-loading-more">
                {rawQ ? `No apps match "${query.trim()}"` : 'No apps here'}
              </span>
            ) : (
              <div className="ag-int-group__list">
                {filteredCatalogRows.map((integration) => (
                  <div
                    key={integration.key}
                    className="ag-int-catalog-row"
                    onClick={() => setConnectTarget(integration)}
                  >
                    <div className="ag-int-catalog-row__main">
                      <LogoTile
                        logo={integration.logo}
                        integrationKey={integration.key}
                        size={18}
                      />
                      <div className="ag-spec-item-row__info">
                        <span className="ag-spec-item-row__name">
                          {integration.name}
                        </span>
                        <span
                          className="ag-spec-item-row__sub"
                          title={integration.description}
                        >
                          {integration.description}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ag-spec-section__add-btn"
                        aria-label={`Connect ${integration.name}`}
                        title="Connect"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConnectTarget(integration);
                        }}
                      >
                        <PlusSmallIcon size={14} />
                      </button>
                    </div>
                  </div>
                ))}

                <div ref={sentinelRef} className="ag-int-grid-span" style={{ height: 4 }} />

                {isFetchingNextPage && (
                  <span className="ag-spec-empty-line ag-int-loading-more">
                    Loading more apps…
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="ag-int-drawer__footer">
          <button
            type="button"
            className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
            onClick={onClose}
          >
            Done
          </button>
        </div>

        <ConnectIntegrationModal
          open={Boolean(connectTarget)}
          projectName={projectName}
          integration={connectTarget}
          existingCount={
            connectTarget
              ? connections.filter((c) => c.integration_key === connectTarget.key)
                  .length
              : 0
          }
          onClose={() => setConnectTarget(null)}
          onConnected={(createdConn, owner) => {
            onRefreshConnections?.();
            if (connectTarget) {
              if (owner === 'user') {
                onAddPersonalIntegration({
                  provider: 'composio',
                  integration: connectTarget.key,
                });
              } else if (createdConn?.slug) {
                onAddIntegration(
                  {
                    provider: 'composio',
                    integration: connectTarget.key,
                  },
                  createdConn.slug
                );
              }
            }
          }}
        />
      </div>
    </div>,
    document.body
  );
}

/* ==========================================================================
   6. IntegrationPermissionDrawer (Account & Per-Tool Permissions Drawer)
      Exact port of `IntegrationPermissionDrawer.tsx`, `useToolIntegrationCatalog.ts`
      (PAGE_SIZE = 1000, MAX_PAGES = 5, GROUP_PAGE_SIZE = 25)
   ========================================================================== */

const GROUP_PAGE_SIZE = 25;
const CATALOG_PAGE_SIZE = 1000;
const CATALOG_MAX_PAGES = 5;

export function IntegrationPermissionDrawer({
  open,
  projectName,
  row,
  connections = [],
  agentPolicy = 'allow',
  onClose,
  onChangeAccount,
  onChangePermissions,
  onChangeToolPermission,
  onRemoveIntegration,
  onRefreshConnections,
}) {
  const [actions, setActions] = useState([]);
  const [loadingActions, setLoadingActions] = useState(false);
  const [search, setSearch] = useState('');
  const [expandedGroups, setExpandedGroups] = useState({
    read_only: true,
    write: true,
  });
  const [shownByGroup, setShownByGroup] = useState({
    read_only: GROUP_PAGE_SIZE,
    write: GROUP_PAGE_SIZE,
  });
  const [expandedDescs, setExpandedDescs] = useState({});
  const [connectAnotherOpen, setConnectAnotherOpen] = useState(false);

  const integrationKey = row?.integration || '';
  const providerKey = row?.provider || 'composio';
  const entry = row?.entry;
  const permissions = entry?.permissions || DEFAULT_INTEGRATION_PERMISSIONS;
  const detail = useIntegrationDetail(projectName, integrationKey);
  const displayName = detail?.name || humanizeIntegrationKey(integrationKey);

  // Fetch whole action catalog across cursor pages (`useToolIntegrationCatalog.ts:22-37`)
  useEffect(() => {
    if (!open || !projectName || !integrationKey) return;
    let cancelled = false;
    setLoadingActions(true);
    setShownByGroup({ read_only: GROUP_PAGE_SIZE, write: GROUP_PAGE_SIZE });

    (async () => {
      try {
        const all = [];
        let cursor = undefined;
        for (let page = 0; page < CATALOG_MAX_PAGES; page++) {
          const params = new URLSearchParams();
          params.set('limit', String(CATALOG_PAGE_SIZE));
          if (cursor) params.set('cursor', cursor);
          const res = await fetch(
            `${API_BASE_URL}/api/projects/${encodeURIComponent(
              projectName
            )}/company/tools/catalog/providers/${encodeURIComponent(
              providerKey
            )}/integrations/${encodeURIComponent(
              integrationKey
            )}/actions/?${params.toString()}`
          );
          if (!res.ok) break;
          const data = await res.json();
          if (Array.isArray(data?.actions)) {
            all.push(...data.actions);
          }
          cursor = data?.cursor || undefined;
          if (!cursor) break;
        }
        if (cancelled) return;
        const seen = new Set();
        const deduped = [];
        for (const a of all) {
          if (!a?.key || seen.has(a.key)) continue;
          seen.add(a.key);
          deduped.push({
            key: a.key,
            name: a.name || a.key,
            description: a.description || '',
            readOnly: Boolean(a.read_only),
          });
        }
        setActions(deduped);
      } catch {
        if (!cancelled) setActions([]);
      } finally {
        if (!cancelled) setLoadingActions(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, projectName, providerKey, integrationKey]);

  const projectConnections = useMemo(
    () =>
      connections.filter(
        (c) =>
          (c.provider_key || 'composio') === providerKey &&
          c.integration_key === integrationKey
      ),
    [connections, providerKey, integrationKey]
  );

  const catalogTools = useMemo(
    () => withStaleTools(actions, permissions),
    [actions, permissions]
  );

  const { readOnly: readOnlyTools, write: writeTools } = useMemo(
    () => partitionToolsByAccess(catalogTools),
    [catalogTools]
  );

  const q = search.trim().toLowerCase();
  const filterTools = useCallback(
    (list) =>
      !q
        ? list
        : list.filter((t) =>
            `${t.key} ${t.name || ''} ${t.description || ''}`
              .toLowerCase()
              .includes(q)
          ),
    [q]
  );

  const filteredReadTools = useMemo(
    () => filterTools(readOnlyTools),
    [filterTools, readOnlyTools]
  );
  const filteredWriteTools = useMemo(
    () => filterTools(writeTools),
    [filterTools, writeTools]
  );

  const { preset, overrideCount } = readIntegrationPreset(permissions);

  if (!open || !row || !entry) return null;

  const accountSelectValue =
    entry.accountSource === 'user' ? '__user__' : entry.connection || '';

  const renderToolGroup = (label, groupKey, groupTools) => {
    if (groupTools.length === 0) return null;
    const isOpen = expandedGroups[groupKey] !== false;
    const rollup = rollupGroupPermission(permissions, groupTools);
    const rLabel = rollupLabel(rollup);
    const shownCount = shownByGroup[groupKey] || GROUP_PAGE_SIZE;
    const visibleTools = groupTools.slice(0, shownCount);
    const remaining = Math.max(0, groupTools.length - visibleTools.length);

    return (
      <div className="ag-int-perm-group" key={groupKey}>
        <button
          type="button"
          className="ag-int-perm-group__header"
          onClick={() =>
            setExpandedGroups((prev) => ({ ...prev, [groupKey]: !isOpen }))
          }
        >
          <span className="ag-int-perm-group__left">
            <span className={`ag-spec-section__caret ${isOpen ? 'is-open' : ''}`}>
              <CaretDownIcon size={12} />
            </span>
            <span className="ag-int-perm-group__title">{label}</span>
            <span className="ag-int-group__count">{groupTools.length}</span>
          </span>
          {rLabel && (
            <span className="ag-int-perm-group__rollup">{rLabel}</span>
          )}
        </button>

        {isOpen && (
          <div className="ag-int-perm-group__rows">
            {visibleTools.map((tool) => {
              const effectivePerm = shownToolPermission(permissions, tool);
              const isExpanded = Boolean(expandedDescs[tool.key]);
              return (
                <div key={tool.key} className="ag-int-tool-row">
                  <div className="ag-int-tool-row__top">
                    <div className="ag-int-tool-row__identity">
                      <div className="ag-int-tool-row__names">
                        <span className="ag-int-tool-row__name">
                          {tool.name || tool.key}
                        </span>
                        <code className="ag-int-tool-row__key">{tool.key}</code>
                        {tool.stale && (
                          <span className="ag-spec-item-row__status-tag">
                            not in catalog
                          </span>
                        )}
                      </div>
                      {tool.description && (
                        <div
                          className={`ag-int-tool-row__desc ${
                            isExpanded ? 'is-expanded' : ''
                          }`}
                          onClick={() =>
                            setExpandedDescs((prev) => ({
                              ...prev,
                              [tool.key]: !prev[tool.key],
                            }))
                          }
                        >
                          {tool.description}
                        </div>
                      )}
                    </div>

                    <div className="ag-int-tool-row__control">
                      <PermissionPolicySelect
                        value={effectivePerm}
                        size="sm"
                        align="end"
                        ariaLabel={`Permission for ${tool.name || tool.key}`}
                        options={TOOL_PERMISSION_OPTIONS.map((opt) => ({
                          value: opt.value,
                          title: opt.label,
                          help: opt.help,
                          icon: <PolicyGlyph value={opt.value} size={12} />,
                        }))}
                        onChange={(nextVal) =>
                          onChangeToolPermission(tool.key, nextVal)
                        }
                      />
                    </div>
                  </div>
                </div>
              );
            })}

            {remaining > 0 && (
              <button
                type="button"
                className="ag-int-show-more-btn"
                onClick={() =>
                  setShownByGroup((prev) => ({
                    ...prev,
                    [groupKey]: (prev[groupKey] || GROUP_PAGE_SIZE) + GROUP_PAGE_SIZE,
                  }))
                }
              >
                Show {remaining} more
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="ag-spec-modal-backdrop" style={{ zIndex: 10020 }} onClick={onClose}>
      <div
        className="ag-int-drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={`${displayName} permissions`}
      >
        {/* Header (`DrawerTitle`) */}
        <div className="ag-int-drawer__header">
          <div className="ag-int-drawer__title-row">
            <LogoTile
              logo={detail?.logo}
              integrationKey={integrationKey}
              size={18}
            />
            <span className="ag-int-drawer__title">{displayName}</span>
            <span className="ag-int-drawer__slug">
              {entry.accountSource === 'user'
                ? 'Personal account'
                : entry.connection}
            </span>
          </div>
          <button type="button" className="ag-spec-modal__close" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="ag-int-drawer__body">
          {/* 1. Account Block (`IntegrationAccountBlock`) */}
          <div className="ag-int-field">
            <div className="ag-int-field__header-row">
              <span className="ag-int-field__label">Account</span>
              <button
                type="button"
                className="ag-int-link-btn"
                onClick={() => setConnectAnotherOpen(true)}
              >
                + Connect another {displayName} account
              </button>
            </div>
            <PermissionPolicySelect
              value={accountSelectValue}
              ariaLabel="Account"
              options={[
                ...projectConnections.map((conn) => ({
                  value: conn.slug,
                  title: conn.name || conn.slug,
                  help: conn.slug,
                })),
                ...(!projectConnections.some((c) => c.slug === entry.connection) &&
                entry.connection
                  ? [{ value: entry.connection, title: entry.connection }]
                  : []),
              ]}
              onChange={(val) => {
                onChangeAccount({ accountSource: undefined, connection: val });
              }}
            />
          </div>

          {/* 2. Default Permission Preset (`PermissionPolicySelect`) */}
          <div className="ag-int-field">
            <span className="ag-int-field__label">Default permission</span>
            <PermissionPolicySelect
              value={preset}
              ariaLabel="Default permission"
              options={INTEGRATION_PRESETS.map((def) => ({
                value: def.value,
                title:
                  def.value === 'custom' && overrideCount > 0
                    ? `${def.label} · ${overrideCount} ${
                        overrideCount === 1 ? 'override' : 'overrides'
                      }`
                    : def.label,
                help: def.help,
                icon: <PolicyGlyph value={def.value} size={13} />,
                separatorBefore: def.separatorBefore,
                disabled: def.disabled,
              }))}
              onChange={(picked) => {
                if (picked === 'custom') return;
                onChangePermissions(presetPermissions(picked, permissions));
              }}
            />
            {preset === 'follow_agent' && agentPolicy && (
              <span className="ag-int-policy-note">
                This agent&apos;s permission policy is set to{' '}
                <strong>{agentPolicy}</strong>, so these tools follow it.
              </span>
            )}
          </div>

          {/* 3. Tool Search */}
          {catalogTools.length > 0 && (
            <div className="ag-int-search">
              <SearchSmallIcon size={13} />
              <input
                type="text"
                className="ag-int-search__input"
                placeholder={`Search ${catalogTools.length} ${
                  catalogTools.length === 1 ? 'tool' : 'tools'
                }...`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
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
          )}

          {/* 4. Partitioned Tool Groups (`Read-only` & `Write and delete`) */}
          {loadingActions ? (
            <span className="ag-spec-empty-line">Loading {displayName} tools…</span>
          ) : catalogTools.length === 0 ? (
            <span className="ag-spec-empty-line">
              No tools listed for {displayName}.
            </span>
          ) : filteredReadTools.length === 0 && filteredWriteTools.length === 0 ? (
            <span className="ag-spec-empty-line">No tool here matches that.</span>
          ) : (
            <div className="ag-int-perm-groups">
              {renderToolGroup('Read-only', 'read_only', filteredReadTools)}
              {renderToolGroup('Write and delete', 'write', filteredWriteTools)}
            </div>
          )}

          <span className="ag-int-policy-note">
            Setting a tool&apos;s permission switches the default to Custom.
            {preset === 'custom' ? ' Picking a preset resets them.' : ''}
          </span>
        </div>

        <div className="ag-int-drawer__footer ag-int-drawer__footer--split">
          <button
            type="button"
            className="ag-int-remove-btn"
            onClick={() => {
              onRemoveIntegration(row);
              onClose();
            }}
          >
            <TrashSmallIcon size={13} />
            <span>Remove {displayName}</span>
          </button>
          <button
            type="button"
            className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
            onClick={onClose}
          >
            Done
          </button>
        </div>

        <ConnectIntegrationModal
          open={connectAnotherOpen}
          projectName={projectName}
          integration={{
            key: integrationKey,
            name: displayName,
            logo: detail?.logo,
            auth_schemes: detail?.auth_schemes || ['oauth', 'api_key'],
          }}
          existingCount={projectConnections.length}
          onClose={() => setConnectAnotherOpen(false)}
          onConnected={(createdConn, owner) => {
            onRefreshConnections?.();
            if (owner === 'user') {
              onChangeAccount({ accountSource: 'user', connection: '' });
            } else if (createdConn?.slug) {
              onChangeAccount({
                accountSource: undefined,
                connection: createdConn.slug,
              });
            }
          }}
        />
      </div>
    </div>,
    document.body
  );
}
