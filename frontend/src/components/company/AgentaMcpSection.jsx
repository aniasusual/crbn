import { useState, useEffect, useMemo, useCallback } from 'react';
import { API_BASE_URL } from '../../config';
import { PermissionPolicySelect, PolicyGlyph } from './AgentaPermissionsSection';

/* ==========================================================================
   1. Agenta MCP Core Types, Pure Helpers, Policy Adapters & Connect Reducer
      Exact port of `@agenta/entities/mcpEndpoint` & `@agenta/entity-ui/mcpEndpoint`
   ========================================================================== */

export const RESERVED_TOOL_PREFIX = 'agenta-tools';
const RESERVED_TOOL_PREFIXES = new Set([RESERVED_TOOL_PREFIX, 'agenta_tools']);
export const MAX_TOOL_PREFIX_LENGTH = 128;

export const MCP_URL_SECRET_PLACEHOLDER = '{secret}';
export const MCP_URL_CREDENTIAL_BINDING = {
  kind: 'url',
  name: null,
  prefix: null,
};

export const DEFAULT_OAUTH_CLIENT_AUTH_METHOD = 'client_secret_post';
export const FOLLOW_AGENT_PRESET = 'follow_agent';

export const MCP_PRESETS = [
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
    value: FOLLOW_AGENT_PRESET,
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

export const TOOL_PERMISSION_OPTIONS = [
  { value: 'ask', label: 'Always ask', help: 'Approval before every run' },
  { value: 'allow', label: 'Allow', help: 'Runs without asking' },
  { value: 'deny', label: 'Deny', help: 'Never runs' },
  { value: 'inherit', label: 'Follow default', help: "Uses the server or agent's default policy" },
];

export function normalizeConnectionName(displayName) {
  if (!displayName || typeof displayName !== 'string') return '';
  return displayName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function toolPrefixFromName(displayName) {
  const prefix = normalizeConnectionName(displayName).slice(0, MAX_TOOL_PREFIX_LENGTH);
  if (!prefix) return null;
  if (RESERVED_TOOL_PREFIXES.has(prefix)) return null;
  return prefix;
}

export function buildMcpConnectionRef(slug) {
  return {
    type: 'gateway',
    namespace: 'custom',
    slug,
  };
}

export function readMcpConnectionSlug(item) {
  if (!item || typeof item !== 'object') return undefined;
  const connection = item.connection;
  if (connection && typeof connection === 'object') {
    if (typeof connection.slug === 'string' && connection.slug) {
      return connection.slug;
    }
    if (connection.type === 'http' || typeof connection.url === 'string') {
      return typeof item.name === 'string' && item.name ? item.name : undefined;
    }
  }
  if (typeof item.slug === 'string' && item.slug) return item.slug;
  return undefined;
}

export function isLegacyMcpItem(item) {
  if (!item || typeof item !== 'object') return false;
  const connection = item.connection;
  if (!connection && typeof item.url === 'string') return true;
  if (!connection || typeof connection !== 'object') return false;
  return connection.type === 'http' || typeof connection.url === 'string';
}

export function buildMcpAgentItem(option) {
  return {
    name: toolPrefixFromName(option.name) ?? option.slug,
    connection: buildMcpConnectionRef(option.slug),
    policy: {
      tools: { mode: 'all' },
    },
  };
}

export function findCustomMcpEndpoint(endpoints, slug) {
  if (!slug || !Array.isArray(endpoints)) return undefined;
  return endpoints.find(
    (row) => row.slug === slug && (row.namespace ?? 'custom') === 'custom'
  );
}

export function mcpItemNeedsRepair(item, endpoint) {
  if (!item || typeof item !== 'object') return true;
  if (isLegacyMcpItem(item)) return true;
  if (!endpoint) return true;
  return item.name === RESERVED_TOOL_PREFIX;
}

export function readMcpAccountSource(item) {
  const connection = item?.connection;
  return connection &&
    typeof connection === 'object' &&
    connection.account_source === 'user'
    ? 'user'
    : 'agent';
}

export function withMcpAccountSource(item, source) {
  if (!item || typeof item !== 'object') return item;
  const connection = item.connection;
  if (!connection || typeof connection !== 'object') return item;
  const { account_source: _prev, ...rest } = connection;
  const isUser = source === 'user';
  if (isUser && rest.namespace !== 'custom') return item;
  return {
    ...item,
    connection: isUser ? { ...rest, account_source: 'user' } : rest,
  };
}

export function getMcpConnectionState(endpoint) {
  if (!endpoint) return 'needs_input';
  if (endpoint.auth_mode === 'none') return 'ready';
  const hasUsableSecret =
    Boolean(endpoint.secret_id) && endpoint.flags?.is_valid !== false;
  if (hasUsableSecret) return 'ready';
  return endpoint.auth_mode === 'oauth' ? 'needs_auth' : 'needs_input';
}

export function getMcpConnectionStateLabel(state) {
  switch (state) {
    case 'ready':
      return 'Connected';
    case 'needs_auth':
      return 'Needs authorization';
    default:
      return 'Needs input';
  }
}

export function getMcpConnectionStatus(endpoint) {
  const state = getMcpConnectionState(endpoint);
  if (state === 'ready') return 'connected';
  if (state === 'needs_auth') return 'login_expired';
  if (endpoint?.secret_id && endpoint?.flags?.is_valid === false) {
    return 'login_expired';
  }
  return 'needs_input';
}

export function getMcpConnectionStatusLabel(status) {
  switch (status) {
    case 'connected':
      return 'Connected';
    case 'login_expired':
      return 'Login expired';
    default:
      return 'Needs input';
  }
}

export function hostnameLabel(baseUrl) {
  if (!baseUrl || typeof baseUrl !== 'string') return '';
  try {
    const cleaned = baseUrl.includes(MCP_URL_SECRET_PLACEHOLDER)
      ? baseUrl.split(MCP_URL_SECRET_PLACEHOLDER).join('secret')
      : baseUrl;
    return new URL(cleaned).hostname;
  } catch {
    return baseUrl;
  }
}

export function readMcpToolCount(endpoint) {
  const count = endpoint?.data?.cached_tool_count;
  return typeof count === 'number' && count >= 0 ? count : null;
}

export function mcpReconnectTarget(endpoint) {
  if (!endpoint?.id || !endpoint?.slug) return null;
  return {
    id: endpoint.id,
    slug: endpoint.slug,
    name: endpoint.name || endpoint.slug,
    url: endpoint.data?.route?.base_url || '',
    secretId: endpoint.secret_id || null,
    authMode: endpoint.auth_mode,
    credentialBinding: endpoint.data?.route?.credential_binding || null,
  };
}

export function suggestConnectionName(url, serverName, existingNames = []) {
  let base = '';
  if (typeof serverName === 'string' && serverName.trim()) {
    base = serverName.trim();
  } else {
    try {
      const cleaned = (url || '').includes(MCP_URL_SECRET_PLACEHOLDER)
        ? url.split(MCP_URL_SECRET_PLACEHOLDER).join('secret')
        : url;
      const parsed = new URL(cleaned);
      const parts = parsed.hostname
        .split('.')
        .filter((p) => p && !['www', 'mcp', 'api', 'com', 'io', 'app', 'dev', 'org', 'net'].includes(p.toLowerCase()));
      base = parts[0]
        ? parts[0].charAt(0).toUpperCase() + parts[0].slice(1)
        : parsed.hostname;
    } catch {
      base = 'MCP Server';
    }
  }

  const taken = new Set(
    (existingNames || [])
      .filter(Boolean)
      .map((n) => normalizeConnectionName(String(n)))
  );
  if (!taken.has(normalizeConnectionName(base))) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base} ${i}`;
    if (!taken.has(normalizeConnectionName(candidate))) return candidate;
  }
  return `${base} ${Date.now().toString(36).slice(-3)}`;
}

export function connectionNameProblem(name, existingNames = [], currentName = null) {
  const trimmed = (name || '').trim();
  if (!trimmed) return 'Enter a name for this connection.';
  const norm = normalizeConnectionName(trimmed);
  if (!norm) return 'Name must contain at least one letter or number.';
  if (RESERVED_TOOL_PREFIXES.has(norm)) {
    return 'That name uses a reserved tool prefix. Choose another name.';
  }
  const currentNorm = currentName ? normalizeConnectionName(currentName) : null;
  const collision = (existingNames || []).some((existing) => {
    if (!existing) return false;
    const exNorm = normalizeConnectionName(String(existing));
    return exNorm === norm && exNorm !== currentNorm;
  });
  if (collision) return 'A connection with this name already exists in this project.';
  return null;
}

export function hasUrlSecretPlaceholder(url) {
  return typeof url === 'string' && url.includes(MCP_URL_SECRET_PLACEHOLDER);
}

export function mcpChallengeScheme(probe) {
  const schemes = probe?.auth?.challenge_schemes;
  if (!Array.isArray(schemes) || schemes.length === 0) return null;
  return schemes[0] || null;
}

export function mcpDefaultCredentialBinding(url, scheme) {
  if (hasUrlSecretPlaceholder(url)) {
    return { ...MCP_URL_CREDENTIAL_BINDING };
  }
  return {
    kind: 'header',
    name: 'Authorization',
    prefix: scheme === 'Basic' ? 'Basic' : 'Bearer',
  };
}

export function urlMatchesCredentialBinding(url, binding) {
  const hasPlaceholder = hasUrlSecretPlaceholder(url);
  if (binding?.kind === 'url') return hasPlaceholder;
  return !hasPlaceholder;
}

export function urlSecretProblem(url, binding) {
  const hasPlaceholder = hasUrlSecretPlaceholder(url);
  if (binding?.kind === 'url' && !hasPlaceholder) {
    return `Put ${MCP_URL_SECRET_PLACEHOLDER} in the URL where the key belongs, or change Send as above.`;
  }
  return null;
}

export function credentialBindingComplete(binding) {
  if (!binding || typeof binding !== 'object') return false;
  if (binding.kind === 'url') return true;
  return Boolean(typeof binding.name === 'string' && binding.name.trim());
}

export function detectedAuthMode(probe) {
  if (!probe || !probe.auth) return 'api_key';
  if (probe.auth.mode === 'oauth') return 'oauth';
  if (probe.auth.mode === 'none') return 'none';
  return 'api_key';
}

export function needsOwnOauthApp(probe) {
  return probe?.auth?.registration === 'unavailable';
}

export function mcpToolDisplayName(tool) {
  if (!tool) return '';
  return tool.title?.trim() || tool.annotations?.title?.trim() || tool.name || '';
}

/* ==========================================================================
   2. Agenta MCP Policy & Per-Tool Permissions Engine
      Exact port of `toolPolicy.ts`, `policyAdapter.ts`, `mcpPresets.ts`
   ========================================================================== */

const VALID_MCP_PERMISSIONS = new Set(['allow', 'ask', 'deny']);

export function isMcpPermission(value) {
  return typeof value === 'string' && VALID_MCP_PERMISSIONS.has(value);
}

export function readMcpPolicy(item) {
  const policy = item?.policy;
  if (!policy || typeof policy !== 'object') return {};
  return policy;
}

export function toolPermissions(policy) {
  const declared = policy?.tool_permissions ?? {};
  const readable = Object.create(null);
  for (const [tool, permission] of Object.entries(declared)) {
    if (isMcpPermission(permission)) {
      readable[tool] = permission;
    }
  }
  return readable;
}

export function isPerTool(policy) {
  if (!policy || typeof policy !== 'object') return false;
  return (
    Object.keys(policy.tool_permissions ?? {}).length > 0 ||
    policy.new_tool_permission != null
  );
}

export function isToolHidden(policy, toolName) {
  if (policy?.tools?.mode !== 'include') return false;
  return !(policy.tools.names ?? []).includes(toolName);
}

export function resolvedNewToolPermission(policy) {
  if (!isPerTool(policy)) return null;
  return isMcpPermission(policy.new_tool_permission)
    ? policy.new_tool_permission
    : 'ask';
}

export function effectiveToolPermission(policy, toolName) {
  const table = toolPermissions(policy);
  const entry = Object.prototype.hasOwnProperty.call(table, toolName)
    ? table[toolName]
    : undefined;
  if (entry) return { permission: entry, source: 'tool' };

  const resolved = resolvedNewToolPermission(policy);
  if (resolved) return { permission: resolved, source: 'new' };

  const server = isMcpPermission(policy?.permission) ? policy.permission : null;
  return { permission: server, source: server ? 'server' : 'default' };
}

export function toGatewayPermissions(policy) {
  const safe = policy || {};
  const tools = toolPermissions(safe);
  const def = isPerTool(safe)
    ? resolvedNewToolPermission(safe) || 'ask'
    : isMcpPermission(safe.permission)
    ? safe.permission
    : 'inherit';
  return {
    default: def,
    tools: { ...tools },
  };
}

export function fromGatewayPermissions(gatewayPerms, currentPolicy = {}) {
  const toolsMap = {};
  for (const [k, v] of Object.entries(gatewayPerms.tools || {})) {
    if (isMcpPermission(v)) {
      toolsMap[k] = v;
    }
  }
  const hasTools = Object.keys(toolsMap).length > 0;
  const next = {
    ...(currentPolicy.tools ? { tools: currentPolicy.tools } : { tools: { mode: 'all' } }),
  };

  if (hasTools) {
    next.tool_permissions = toolsMap;
    next.new_tool_permission = isMcpPermission(gatewayPerms.default)
      ? gatewayPerms.default
      : 'ask';
  } else if (isMcpPermission(gatewayPerms.default)) {
    next.permission = gatewayPerms.default;
  }
  return next;
}

export function askWritesPolicy(currentPolicy, readOnlyToolNames = []) {
  const toolPerms = {};
  for (const name of readOnlyToolNames) {
    if (!isToolHidden(currentPolicy, name)) {
      toolPerms[name] = 'allow';
    }
  }
  return {
    tools: currentPolicy?.tools || { mode: 'all' },
    permission: 'ask',
    tool_permissions: toolPerms,
    new_tool_permission: 'ask',
  };
}

export function isAskWritesShape(policy) {
  if (!policy || typeof policy !== 'object') return false;
  if (policy.new_tool_permission !== 'ask') return false;
  const table = toolPermissions(policy);
  const values = Object.values(table);
  return values.length > 0 && values.every((v) => v === 'allow');
}

export function isAskWritesPolicy(policy, readOnlyToolNames = []) {
  if (!isAskWritesShape(policy)) return false;
  const visibleReads = readOnlyToolNames.filter((n) => !isToolHidden(policy, n));
  if (visibleReads.length === 0) return false;
  const table = toolPermissions(policy);
  const keys = Object.keys(table);
  if (keys.length !== visibleReads.length) return false;
  return visibleReads.every((n) => table[n] === 'allow');
}

export function readMcpPreset(policy, readOnlyNames = null) {
  const safe = policy || {};
  const perms = toGatewayPermissions(safe);
  const overrideCount = Object.keys(perms.tools).length;

  if (Array.isArray(readOnlyNames) && isAskWritesPolicy(safe, readOnlyNames)) {
    return { preset: 'ask_writes', overrideCount };
  }
  if (overrideCount > 0) {
    return { preset: 'custom', overrideCount };
  }
  if (perms.default === 'ask') return { preset: 'always_ask', overrideCount: 0 };
  if (perms.default === 'allow') return { preset: 'allow_all', overrideCount: 0 };
  if (perms.default === 'deny') return { preset: 'deny_all', overrideCount: 0 };
  return { preset: FOLLOW_AGENT_PRESET, overrideCount: 0 };
}

export function mcpPolicySummary(policy, readOnlyNames = null) {
  const { preset, overrideCount } = readMcpPreset(policy, readOnlyNames);
  const def =
    MCP_PRESETS.find((p) => p.value === preset) ||
    MCP_PRESETS.find((p) => p.value === FOLLOW_AGENT_PRESET);
  return {
    preset,
    label: preset === 'custom' ? `Custom · ${overrideCount}` : def.rowLabel,
  };
}

/* ==========================================================================
   3. Shared SVG Icons for MCP Surfaces
   ========================================================================== */

const PlugsGlyph = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M237.66,18.34a8,8,0,0,0-11.32,0L192,52.69,179.31,40a8,8,0,0,0-11.31,11.31l2,2-30.63,30.63a32,32,0,0,0,0,45.25l31.44,31.44a32,32,0,0,0,45.25,0L246.69,130l2,2A8,8,0,0,0,260,120.69L247.31,108l34.35-34.34A8,8,0,0,0,237.66,18.34ZM204.69,149.31a16,16,0,0,1-22.63,0L150.63,117.9a16,16,0,0,1,0-22.63L181.25,64.63l54.06,54.06ZM141.66,146.34a8,8,0,0,1,0,11.32L120,179.31l14.69,14.69a8,8,0,0,1-11.31,11.31l-2-2L90.75,233.94a32,32,0,0,1-45.25,0L14.06,202.5a32,32,0,0,1,0-45.25L44.69,126.63l-2-2A8,8,0,0,1,54,113.31L68.69,128l21.65-21.66a8,8,0,0,1,11.32,11.32L80,139.31l28.69,28.69,21.65-21.66A8,8,0,0,1,141.66,146.34ZM97.37,191.31,56.69,150.63,25.37,181.94a16,16,0,0,0,0,22.63L56.81,236a16,16,0,0,0,22.63,0Z" />
  </svg>
);

const PlusGlyph = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const CheckGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const RefreshGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
  </svg>
);

const TrashGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);

const CaretRightGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

const CaretLeftGlyph = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="15 18 9 12 15 6" />
  </svg>
);

const CaretDownGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const SearchGlyph = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

const WarningGlyph = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="8" x2="12" y2="12" />
    <line x1="12" y1="16" x2="12.01" y2="16" />
  </svg>
);

/* ==========================================================================
   4. Component 1: McpServersSectionBody (Side Panel MCP Rows + Overlays)
      Exact port of `McpServersSectionBody.tsx`
   ========================================================================== */

export function McpServersSectionBody({
  projectName,
  items = [],
  endpoints = [],
  secrets = [],
  agentPolicy = 'allow',
  addOpen = false,
  onAddClose,
  onAddOpen,
  onChangeItems,
  onRefreshMcp,
}) {
  const [connectingEndpoint, setConnectingEndpoint] = useState(null);
  const [connectingNew, setConnectingNew] = useState(false);
  const [permissionIndex, setPermissionIndex] = useState(null);
  const [permissionFromAdd, setPermissionFromAdd] = useState(false);
  const [repairIndex, setRepairIndex] = useState(null);

  const customEndpoints = useMemo(
    () =>
      (Array.isArray(endpoints) ? endpoints : []).filter(
        (ep) => (ep.namespace ?? 'custom') === 'custom'
      ),
    [endpoints]
  );

  const endpointForItem = useCallback(
    (item) => {
      const slug = readMcpConnectionSlug(item);
      return slug ? findCustomMcpEndpoint(customEndpoints, slug) : undefined;
    },
    [customEndpoints]
  );

  const addedSlugs = useMemo(
    () =>
      new Set(
        (Array.isArray(items) ? items : [])
          .map((item) => readMcpConnectionSlug(item))
          .filter(Boolean)
      ),
    [items]
  );

  const options = useMemo(
    () =>
      customEndpoints
        .filter((ep) => Boolean(ep.slug))
        .map((ep) => ({
          slug: ep.slug,
          name: ep.name || ep.slug,
          host: hostnameLabel(ep.data?.route?.base_url ?? ''),
          status: getMcpConnectionStatus(ep),
          toolCount: readMcpToolCount(ep),
          added: addedSlugs.has(ep.slug),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [customEndpoints, addedSlugs]
  );

  const addConnection = useCallback(
    (option) => {
      const nextItem = buildMcpAgentItem(option);
      const nextIndex = items.length;
      onChangeItems([...items, nextItem]);
      onAddClose?.();
      setPermissionIndex(nextIndex);
      setPermissionFromAdd(true);
    },
    [items, onChangeItems, onAddClose]
  );

  const removeItem = useCallback(
    (index) => {
      const next = items.filter((_, i) => i !== index);
      onChangeItems(next);
      if (permissionIndex === index) setPermissionIndex(null);
      if (repairIndex === index) setRepairIndex(null);
    },
    [items, onChangeItems, permissionIndex, repairIndex]
  );

  const openRow = useCallback(
    (index, item) => {
      const endpoint = endpointForItem(item);
      const status = endpoint ? getMcpConnectionStatus(endpoint) : null;

      // 1. Expired sign-in goes straight to the reconnect journey
      if (endpoint && status === 'login_expired') {
        setConnectingEndpoint(endpoint);
        return;
      }

      // 2. Missing endpoint, legacy item, or reserved tool prefix opens the repair form
      if (mcpItemNeedsRepair(item, endpoint)) {
        setRepairIndex(index);
        return;
      }

      // 3. Healthy connection opens the permission & tools drawer
      setPermissionIndex(index);
      setPermissionFromAdd(false);
    },
    [endpointForItem]
  );

  const permissionItem = useMemo(() => {
    if (permissionIndex == null) return null;
    const item = items[permissionIndex];
    return item && typeof item === 'object' ? item : null;
  }, [permissionIndex, items]);

  const permissionEndpoint = useMemo(
    () => (permissionItem ? endpointForItem(permissionItem) : undefined),
    [permissionItem, endpointForItem]
  );

  const repairItem = useMemo(() => {
    if (repairIndex == null) return null;
    const item = items[repairIndex];
    return item && typeof item === 'object' ? item : null;
  }, [repairIndex, items]);

  return (
    <>
      {items.length === 0 ? (
        <span className="ag-spec-empty-line">No MCP servers yet</span>
      ) : (
        <div className="ag-spec-item-list">
          {items.map((item, index) => {
            const slug = readMcpConnectionSlug(item);
            const endpoint = endpointForItem(item);
            const displayName = endpoint?.name || item?.name || slug || 'MCP server';
            const prefix = typeof item?.name === 'string' ? item.name : '';
            const status = endpoint ? getMcpConnectionStatus(endpoint) : 'missing';
            const needsRepair = mcpItemNeedsRepair(item, endpoint);
            const isPersonal = readMcpAccountSource(item) === 'user';
            const { label: policyLabel } = mcpPolicySummary(readMcpPolicy(item));
            const host = endpoint
              ? hostnameLabel(endpoint.data?.route?.base_url || '')
              : typeof item?.url === 'string'
              ? hostnameLabel(item.url)
              : '';

            let subtitle = host ? `${host} · ${policyLabel}` : policyLabel;
            let statusBadge = null;

            if (item?.name === RESERVED_TOOL_PREFIX) {
              subtitle = 'Reserved tool prefix — select connection again';
              statusBadge = { label: 'Invalid', tone: 'error' };
            } else if (isLegacyMcpItem(item)) {
              subtitle = 'Legacy format — link to a project connection';
              statusBadge = { label: 'Needs setup', tone: 'warning' };
            } else if (!endpoint) {
              subtitle = 'This connection is no longer available';
              statusBadge = { label: 'Needs setup', tone: 'warning' };
            } else if (status === 'login_expired') {
              subtitle = 'Sign-in expired — click to reconnect';
              statusBadge = { label: 'Login expired', tone: 'warning' };
            } else if (status === 'needs_input') {
              subtitle = 'Credential required — click to configure';
              statusBadge = { label: 'Needs input', tone: 'warning' };
            } else if (isPersonal && !endpoint.user_sign_in?.is_ready) {
              subtitle = 'Personal sign-in required';
              statusBadge = { label: 'Sign in', tone: 'warning' };
            }

            return (
              <div
                key={`${slug || prefix || 'mcp'}-${index}`}
                role="button"
                tabIndex={0}
                className={`ag-spec-item-row ag-spec-item-row--clickable ${
                  statusBadge?.tone === 'warning'
                    ? 'ag-mcp-row--warning'
                    : statusBadge?.tone === 'error'
                    ? 'ag-mcp-row--error'
                    : ''
                }`}
                onClick={() => openRow(index, item)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openRow(index, item);
                  }
                }}
              >
                <span
                  className="ag-spec-item-row__avatar"
                  style={{
                    backgroundColor:
                      statusBadge?.tone === 'error'
                        ? '#dc2626'
                        : statusBadge?.tone === 'warning' || needsRepair
                        ? '#d97706'
                        : '#0284c7',
                  }}
                >
                  <PlugsGlyph size={14} />
                </span>

                <div className="ag-spec-item-row__info">
                  <div className="ag-mcp-row__title-line">
                    <span className="ag-spec-item-row__name">{displayName}</span>
                    {prefix && prefix !== displayName && (
                      <span className="ag-mcp-row__prefix-pill">{prefix}</span>
                    )}
                    {isPersonal && (
                      <span className="ag-mcp-row__account-tag">Personal</span>
                    )}
                  </div>
                  <span
                    className={`ag-spec-item-row__sub ${
                      statusBadge ? 'ag-mcp-row__sub--warn' : ''
                    }`}
                  >
                    {subtitle}
                  </span>
                </div>

                <div
                  className="ag-mcp-row__trailing"
                  onClick={(e) => e.stopPropagation()}
                >
                  {statusBadge && (
                    <span
                      className={`ag-mcp-status-tag ag-mcp-status-tag--${statusBadge.tone}`}
                    >
                      {statusBadge.label}
                    </span>
                  )}
                  <button
                    type="button"
                    className="ag-spec-item-row__remove"
                    onClick={() => removeItem(index)}
                    title="Remove MCP server from agent"
                    aria-label={`Remove ${displayName}`}
                  >
                    <TrashGlyph size={13} />
                  </button>
                  <span className="ag-mcp-row__caret">
                    <CaretRightGlyph size={13} />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 1. Add MCP Server Drawer */}
      <McpAddServerDrawer
        open={addOpen}
        onClose={() => onAddClose?.()}
        options={options}
        onConnectServer={() => setConnectingNew(true)}
        onAdd={addConnection}
        onReconnect={({ slug }) => {
          const ep = findCustomMcpEndpoint(customEndpoints, slug);
          if (ep) setConnectingEndpoint(ep);
        }}
      />

      {/* 2. Per-Agent MCP Permission & Live Tool Discovery Drawer */}
      {permissionItem && (
        <McpPermissionDrawer
          open
          projectName={projectName}
          onClose={() => setPermissionIndex(null)}
          onBack={
            permissionFromAdd
              ? () => {
                  setPermissionIndex(null);
                  onAddOpen?.();
                }
              : undefined
          }
          slug={readMcpConnectionSlug(permissionItem)}
          connectionName={permissionEndpoint?.name || permissionItem.name}
          toolPrefix={typeof permissionItem.name === 'string' ? permissionItem.name : undefined}
          endpoint={permissionEndpoint}
          status={permissionEndpoint ? getMcpConnectionStatus(permissionEndpoint) : 'connected'}
          cachedToolCount={permissionEndpoint ? readMcpToolCount(permissionEndpoint) : null}
          policy={readMcpPolicy(permissionItem)}
          accountSource={readMcpAccountSource(permissionItem)}
          agentPolicy={agentPolicy}
          onChangePolicy={(nextPolicy) => {
            onChangeItems(
              items.map((it, idx) =>
                idx === permissionIndex ? { ...it, policy: nextPolicy } : it
              )
            );
          }}
          onChangeAccountSource={(nextSource) => {
            onChangeItems(
              items.map((it, idx) =>
                idx === permissionIndex ? withMcpAccountSource(it, nextSource) : it
              )
            );
          }}
          onRemove={() => removeItem(permissionIndex)}
          onReconnect={
            permissionEndpoint ? () => setConnectingEndpoint(permissionEndpoint) : undefined
          }
          onRefreshMcp={onRefreshMcp}
        />
      )}

      {/* 3. Repair / Connection Form Drawer (McpServerFormView + JSON tab) */}
      {repairItem && (
        <McpRepairDrawer
          open
          item={repairItem}
          endpoints={customEndpoints}
          onClose={() => setRepairIndex(null)}
          onConnectNew={() => setConnectingNew(true)}
          onReconnect={(ep) => setConnectingEndpoint(ep)}
          onOpenPermissions={() => {
            const idx = repairIndex;
            setRepairIndex(null);
            setPermissionIndex(idx);
            setPermissionFromAdd(false);
          }}
          onRemove={() => removeItem(repairIndex)}
          onSave={(updatedItem) => {
            onChangeItems(
              items.map((it, idx) => (idx === repairIndex ? updatedItem : it))
            );
            setRepairIndex(null);
          }}
        />
      )}

      {/* 4. Connect New MCP Server Journey Modal */}
      {connectingNew && (
        <McpConnectJourneyModal
          open
          projectName={projectName}
          existingNames={customEndpoints.map((e) => e.name)}
          secrets={secrets}
          onClose={() => setConnectingNew(false)}
          onConnected={async ({ slug, name }) => {
            setConnectingNew(false);
            await onRefreshMcp?.();
            if (repairIndex != null && items[repairIndex]) {
              onChangeItems(
                items.map((it, idx) =>
                  idx === repairIndex
                    ? {
                        ...it,
                        name: toolPrefixFromName(name) ?? slug,
                        connection: buildMcpConnectionRef(slug),
                      }
                    : it
                )
              );
            } else {
              addConnection({ slug, name });
            }
          }}
        />
      )}

      {/* 5. Reconnect Existing MCP Server Journey Modal */}
      {connectingEndpoint?.id && connectingEndpoint?.slug && (
        <McpConnectJourneyModal
          open
          projectName={projectName}
          existingNames={customEndpoints.map((e) => e.name)}
          secrets={secrets}
          reconnect={mcpReconnectTarget(connectingEndpoint)}
          onClose={() => setConnectingEndpoint(null)}
          onConnected={async () => {
            setConnectingEndpoint(null);
            await onRefreshMcp?.();
          }}
        />
      )}
    </>
  );
}

/* ==========================================================================
   5. Component 2: McpAddServerDrawer ("Add MCP server" Drawer)
      Exact port of `McpAddServerDrawer.tsx` & `ConnectionListRow.tsx`
   ========================================================================== */

export function McpAddServerDrawer({
  open,
  onClose,
  options = [],
  loading = false,
  onConnectServer,
  onAdd,
  onReconnect,
}) {
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) setSearch('');
  }, [open]);

  const query = search.trim().toLowerCase();
  const visible = useMemo(() => {
    if (!query) return options;
    return options.filter(
      (opt) =>
        opt.name.toLowerCase().includes(query) ||
        opt.host.toLowerCase().includes(query)
    );
  }, [options, query]);

  if (!open) return null;

  const emptyProject = !loading && options.length === 0;

  const handleAdd = async (option) => {
    if (busy) return;
    setBusy(true);
    try {
      await onAdd?.(option);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ag-inst-drawer-backdrop" onClick={onClose}>
      <div
        className="ag-inst-drawer ag-mcp-drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Add MCP server"
      >
        <div className="ag-inst-drawer__header">
          <div className="ag-mcp-drawer__title-stack">
            <span className="ag-inst-drawer__filename" style={{ fontFamily: 'inherit' }}>
              Add MCP server
            </span>
            {!emptyProject && (
              <span className="ag-mcp-drawer__subtitle">
                Pick a connected server, or connect a new one.
              </span>
            )}
          </div>

          <div className="ag-mcp-drawer__header-actions">
            {!emptyProject && (
              <button
                type="button"
                className="ag-spec-inline-form__btn"
                onClick={onConnectServer}
              >
                <PlusGlyph size={12} />
                <span>Connect server</span>
              </button>
            )}
            <button
              type="button"
              className="ag-inst-drawer__close-btn"
              onClick={onClose}
              aria-label="Close Add MCP server"
            >
              ×
            </button>
          </div>
        </div>

        {emptyProject ? (
          <div className="ag-mcp-empty-hero">
            <div className="ag-mcp-empty-hero__tile">
              <PlugsGlyph size={22} />
            </div>
            <h4 className="ag-mcp-empty-hero__title">
              No MCP servers in this project yet
            </h4>
            <p className="ag-mcp-empty-hero__desc">
              Connect an MCP server by URL. You&rsquo;ll sign in or add a key once, and every
              agent in the project can use it.
            </p>
            <button
              type="button"
              className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
              onClick={onConnectServer}
            >
              <PlusGlyph size={13} />
              <span>Connect server</span>
            </button>
          </div>
        ) : (
          <div className="ag-mcp-drawer__body">
            <div className="ag-mcp-search-box">
              <SearchGlyph size={14} />
              <input
                type="text"
                className="ag-mcp-search-box__input"
                placeholder="Search servers"
                aria-label="Search servers"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <button
                  type="button"
                  className="ag-mcp-search-box__clear"
                  onClick={() => setSearch('')}
                >
                  ×
                </button>
              )}
            </div>

            {visible.length === 0 ? (
              <span className="ag-spec-empty-line">No servers match</span>
            ) : (
              <div className="ag-mcp-conn-list">
                {visible.map((option) => {
                  const working = option.status === 'connected';
                  const subtitle = !working
                    ? getMcpConnectionStatusLabel(option.status)
                    : option.toolCount == null
                    ? option.host
                    : `${option.host} · ${option.toolCount} ${
                        option.toolCount === 1 ? 'tool' : 'tools'
                      }`;
                  const rowAction =
                    option.added || busy
                      ? undefined
                      : working
                      ? () => void handleAdd(option)
                      : () => onReconnect?.(option);

                  return (
                    <div
                      key={option.slug}
                      data-state={option.added ? 'added' : option.status}
                      className={`ag-mcp-conn-row ${rowAction ? 'is-interactive' : ''} ${
                        option.added ? 'is-added' : ''
                      }`}
                      onClick={rowAction}
                    >
                      <span className="ag-mcp-conn-row__tile">
                        <PlugsGlyph size={15} />
                      </span>

                      <div className="ag-mcp-conn-row__info">
                        <span className="ag-mcp-conn-row__name">{option.name}</span>
                        <span
                          className={`ag-mcp-conn-row__sub ${
                            !working ? 'is-warning' : ''
                          }`}
                        >
                          {subtitle}
                        </span>
                      </div>

                      <div
                        className="ag-mcp-conn-row__actions"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {option.added ? (
                          <span className="ag-mcp-conn-row__added-badge">
                            <CheckGlyph size={13} />
                            <span>Added</span>
                          </span>
                        ) : working ? (
                          <button
                            type="button"
                            className="ag-mcp-conn-row__add-btn"
                            disabled={busy}
                            onClick={() => void handleAdd(option)}
                            aria-label={`Add ${option.name} to this agent`}
                            title="Add to this agent"
                          >
                            <PlusGlyph size={15} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="ag-spec-inline-form__btn"
                            disabled={busy}
                            onClick={() => onReconnect?.(option)}
                            aria-label={`Reconnect ${option.name}`}
                          >
                            <RefreshGlyph size={12} />
                            <span>Reconnect</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ==========================================================================
   6. Component 3: McpConnectJourneyModal (6-Screen Connect & Reconnect Sheet)
      Exact port of `McpConnectJourney.tsx` & `useMcpConnectJourney.ts`
   ========================================================================== */

const FAILURE_HEADLINES = {
  not_an_mcp_server: "Reached the address, but it isn't an MCP server.",
  unsupported_transport:
    'This address uses the older SSE transport, which Agenta does not support.',
};

const NEWER_TRANSPORT_ADVICE =
  "Many providers serve the newer transport at an address ending in /mcp. Check the provider's docs.";
const UNREACHABLE_ADVICE =
  'Check the address and that the server speaks HTTP transport. Private-network servers must be reachable from Agenta.';

function isProbeableUrl(value) {
  const trimmed = (value || '').trim();
  if (!trimmed) return false;
  try {
    const cleaned = trimmed.includes(MCP_URL_SECRET_PLACEHOLDER)
      ? trimmed.split(MCP_URL_SECRET_PLACEHOLDER).join('secret')
      : trimmed;
    const { protocol } = new URL(cleaned);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

export function McpConnectJourneyModal({
  open,
  projectName,
  existingNames = [],
  secrets = [],
  reconnect = null,
  onClose,
  onConnected,
}) {
  const isReconnect = Boolean(reconnect);

  // Journey Screen State: 'url' | 'url_failed' | 'configure' | 'waiting'
  const [screen, setScreen] = useState(() => (isReconnect ? 'configure' : 'url'));
  const [busy, setBusy] = useState(false);

  // URL & Probe State
  const [url, setUrl] = useState(() => reconnect?.url || '');
  const [probe, setProbe] = useState(null);
  const [showRawResponse, setShowRawResponse] = useState(false);

  // Naming & Auth Mode State
  const [name, setName] = useState(() => reconnect?.name || '');
  const [nameTouched, setNameTouched] = useState(Boolean(reconnect?.name));
  const [authMode, setAuthMode] = useState(() => reconnect?.authMode || 'none');

  // API Key Credential Binding State
  const [binding, setBinding] = useState(
    () =>
      reconnect?.credentialBinding || {
        kind: 'header',
        name: 'Authorization',
        prefix: 'Bearer',
      }
  );
  const [secretId, setSecretId] = useState(() => reconnect?.secretId || '');
  const [localSecrets, setLocalSecrets] = useState(secrets);
  const [showCreateSecret, setShowCreateSecret] = useState(false);
  const [newSecretName, setNewSecretName] = useState('');
  const [newSecretValue, setNewSecretValue] = useState('');
  const [basicUser, setBasicUser] = useState('');
  const [basicPass, setBasicPass] = useState('');
  const [showBasicHelper, setShowBasicHelper] = useState(false);

  // OAuth State
  const [scopesOffered, setScopesOffered] = useState(['mcp:tools', 'read', 'write']);
  const [scopesSelected, setScopesSelected] = useState(['mcp:tools', 'read', 'write']);
  const [showOauthAdvanced, setShowOauthAdvanced] = useState(false);
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecretId, setOauthClientSecretId] = useState('');
  const [oauthAuthMethod, setOauthAuthMethod] = useState(DEFAULT_OAUTH_CLIENT_AUTH_METHOD);

  // Error / Refusal State
  const [verifyError, setVerifyError] = useState(null);

  useEffect(() => {
    setLocalSecrets(secrets);
  }, [secrets]);

  // If reconnecting, probe the saved URL in the background
  useEffect(() => {
    if (!open || !isReconnect || !reconnect?.url || !projectName) return;
    let cancelled = false;
    fetch(
      `${API_BASE_URL}/api/projects/${encodeURIComponent(
        projectName
      )}/company/mcp/endpoints/probe`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: reconnect.url }),
      }
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data?.probe) return;
        setProbe(data.probe);
        if (Array.isArray(data.probe.auth?.scopes_offered) && data.probe.auth.scopes_offered.length > 0) {
          setScopesOffered(data.probe.auth.scopes_offered);
          setScopesSelected(data.probe.auth.scopes_offered);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, isReconnect, reconnect, projectName]);

  if (!open) return null;

  const baseUrl = `${API_BASE_URL}/api/projects/${encodeURIComponent(
    projectName || 'default'
  )}/company/mcp`;

  const handleProbeUrl = async (e) => {
    e?.preventDefault();
    if (!isProbeableUrl(url) || busy) return;
    setBusy(true);
    setVerifyError(null);
    setShowRawResponse(false);

    try {
      const res = await fetch(`${baseUrl}/endpoints/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim() }),
      });
      const data = await res.json().catch(() => null);
      const probeResult = data?.probe;

      if (!probeResult || !probeResult.reachable || probeResult.problem) {
        setProbe(
          probeResult || {
            reachable: false,
            auth: { mode: 'unknown' },
            problem: {
              cause: 'unreachable',
              message: "Couldn't reach this server.",
            },
          }
        );
        setScreen('url_failed');
        return;
      }

      setProbe(probeResult);
      const suggestedMode = hasUrlSecretPlaceholder(url)
        ? 'api_key'
        : detectedAuthMode(probeResult);
      setAuthMode(suggestedMode);

      const scheme = mcpChallengeScheme(probeResult);
      setBinding(mcpDefaultCredentialBinding(url.trim(), scheme));

      if (!nameTouched) {
        setName(
          suggestConnectionName(
            url.trim(),
            probeResult.server_name,
            existingNames
          )
        );
      }

      if (
        Array.isArray(probeResult.auth?.scopes_offered) &&
        probeResult.auth.scopes_offered.length > 0
      ) {
        setScopesOffered(probeResult.auth.scopes_offered);
        setScopesSelected(probeResult.auth.scopes_offered);
      }

      setScreen('configure');
    } catch {
      setProbe({
        reachable: false,
        auth: { mode: 'unknown' },
        problem: {
          cause: 'unreachable',
          message: "Couldn't reach this server.",
        },
      });
      setScreen('url_failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSecretInline = async (e) => {
    e?.preventDefault();
    const sName = newSecretName.trim();
    const sVal = showBasicHelper
      ? btoa(`${basicUser}:${basicPass}`)
      : newSecretValue;
    if (!sName || !sVal) return;

    try {
      const res = await fetch(`${baseUrl}/secrets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: sName, value: sVal }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.secret) {
          setLocalSecrets((prev) => [...prev, data.secret]);
          setSecretId(data.secret.id);
          setNewSecretName('');
          setNewSecretValue('');
          setBasicUser('');
          setBasicPass('');
          setShowCreateSecret(false);
        }
      }
    } catch {}
  };

  const nameError = !isReconnect
    ? connectionNameProblem(name, existingNames, reconnect?.name)
    : null;
  const frozenPrefix = toolPrefixFromName(name);
  const urlPlaceholderError =
    authMode === 'api_key' ? urlSecretProblem(url, binding) : null;

  const canSubmitConfigure =
    !busy &&
    !nameError &&
    !urlPlaceholderError &&
    (authMode === 'none' ||
      (authMode === 'api_key' &&
        Boolean(secretId) &&
        credentialBindingComplete(binding) &&
        urlMatchesCredentialBinding(url, binding)) ||
      (authMode === 'oauth' &&
        (!needsOwnOauthApp(probe) ||
          (Boolean(oauthClientId.trim()) &&
            (oauthAuthMethod === 'none' || Boolean(oauthClientSecretId))))));

  const handleConnectSubmit = async (e) => {
    e?.preventDefault();
    if (!canSubmitConfigure) return;
    setBusy(true);
    setVerifyError(null);

    try {
      // 1. If API Key mode, verify the key against `/endpoints/probe` with `secret_id` + `credential_binding`
      if (authMode === 'api_key') {
        const probeRes = await fetch(`${baseUrl}/endpoints/probe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: url.trim(),
            secret_id: secretId,
            credential_binding: binding,
          }),
        });
        if (probeRes.status === 401 || probeRes.status === 403) {
          setVerifyError({
            headline: `The server rejected this key (${probeRes.status}).`,
            advice:
              binding.kind === 'url'
                ? 'Check where {secret} sits in the URL, or pick another secret.'
                : binding.kind === 'query'
                ? 'Check the query parameter the server expects, or pick another secret.'
                : 'Check the header and prefix the server expects, or pick another secret.',
          });
          setBusy(false);
          return;
        }
      }

      // 2. If None mode was chosen over a server that challenged with 401/403
      if (
        authMode === 'none' &&
        probe?.auth?.challenge_status &&
        (probe.auth.challenge_status === 401 || probe.auth.challenge_status === 403)
      ) {
        setVerifyError({
          headline: `The server refused a connection without a key (${probe.auth.challenge_status}).`,
          advice: 'Pick another authentication mode above.',
        });
        setBusy(false);
        return;
      }

      // 3. Create or update the endpoint
      const endpointPayload = {
        ...(isReconnect ? { id: reconnect.id } : {}),
        name: name.trim(),
        auth_mode: authMode,
        secret_id: authMode === 'api_key' ? secretId : isReconnect ? reconnect.secretId : null,
        data: {
          route: {
            base_url: url.trim(),
            credential_binding: authMode === 'api_key' ? binding : null,
          },
          ...(authMode === 'oauth'
            ? {
                oauth_config: {
                  client_id: oauthClientId.trim() || null,
                  client_secret_id:
                    oauthClientId.trim() && oauthAuthMethod !== 'none'
                      ? oauthClientSecretId
                      : null,
                  token_endpoint_auth_method: oauthClientId.trim()
                    ? oauthAuthMethod
                    : null,
                  scopes: scopesSelected,
                },
              }
            : {}),
        },
      };

      const saveRes = await fetch(
        isReconnect
          ? `${baseUrl}/endpoints/${encodeURIComponent(reconnect.id)}`
          : `${baseUrl}/endpoints/`,
        {
          method: isReconnect ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: endpointPayload }),
        }
      );

      const saveData = await saveRes.json().catch(() => null);
      if (!saveRes.ok || !saveData?.endpoint) {
        const msg =
          saveData?.detail?.message ||
          (typeof saveData?.detail === 'string' ? saveData.detail : null) ||
          'Could not save the MCP server connection.';
        setVerifyError({ headline: msg, advice: 'Check the connection settings and try again.' });
        setBusy(false);
        return;
      }

      const savedEndpoint = saveData.endpoint;

      // 4. If OAuth mode, run OAuth connect flow (`/endpoints/:id/connect`)
      if (authMode === 'oauth') {
        setScreen('waiting');
        const connectRes = await fetch(
          `${baseUrl}/endpoints/${encodeURIComponent(savedEndpoint.id)}/connect`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scopes: scopesSelected }),
          }
        );
        const connectData = await connectRes.json().catch(() => null);
        if (!connectRes.ok) {
          setScreen('form');
          setVerifyError({
            headline: connectData?.detail || `OAuth initiation failed (HTTP ${connectRes.status}).`,
            advice: 'Verify the MCP server OAuth configuration and try again.',
          });
          return;
        }
        if (connectData?.redirect_url && typeof window !== 'undefined') {
          if (typeof window.crbnDesktop?.openExternal === 'function') {
            window.crbnDesktop.openExternal(connectData.redirect_url);
          } else {
            window.open(connectData.redirect_url, '_blank', 'noopener,noreferrer');
          }
          let pollTicks = 0;
          const pollTimer = window.setInterval(async () => {
            pollTicks += 1;
            if (pollTicks > 90) {
              window.clearInterval(pollTimer);
              setScreen('form');
              setVerifyError({
                headline: 'OAuth sign-in timed out.',
                advice: 'Complete browser sign-in and try connecting again.',
              });
              return;
            }
            try {
              const epRes = await fetch(`${baseUrl}/endpoints/${encodeURIComponent(savedEndpoint.id)}`);
              if (epRes.ok) {
                const epData = await epRes.json().catch(() => null);
                if (epData?.endpoint?.flags?.is_connected || epData?.endpoint?.status === 'connected') {
                  window.clearInterval(pollTimer);
                  onConnected?.({
                    id: savedEndpoint.id,
                    slug: savedEndpoint.slug,
                    name: savedEndpoint.name,
                  });
                }
              }
            } catch {}
          }, 2000);
          return;
        }
      }

      onConnected?.({
        id: savedEndpoint.id,
        slug: savedEndpoint.slug,
        name: savedEndpoint.name,
      });
    } finally {
      setBusy(false);
    }
  };

  const problemCause = probe?.problem?.cause;
  const failureHeadline =
    (problemCause && FAILURE_HEADLINES[problemCause]) ||
    probe?.problem?.message ||
    "Couldn't reach this server.";
  const failureAdvice =
    problemCause === 'unsupported_transport'
      ? NEWER_TRANSPORT_ADVICE
      : UNREACHABLE_ADVICE;

  return (
    <div className="ag-spec-modal-backdrop" onClick={onClose}>
      <div
        className="ag-spec-modal ag-mcp-journey-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={isReconnect ? 'Reconnect MCP server' : 'Connect MCP server'}
      >
        <div className="ag-spec-modal__header">
          <span className="ag-spec-modal__title" style={{ fontFamily: 'inherit' }}>
            {isReconnect ? 'Reconnect MCP server' : 'Connect MCP server'}
          </span>
          <button
            type="button"
            className="ag-spec-modal__close"
            onClick={onClose}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        {/* SCREEN 1 & 2: URL Entry & URL Failed */}
        {(screen === 'url' || screen === 'url_failed') && (
          <form onSubmit={handleProbeUrl}>
            <div className="ag-spec-modal__body">
              <div className="ag-mcp-field">
                <label className="ag-mcp-field__label" htmlFor="mcp-server-url-input">
                  Server URL
                </label>
                <input
                  id="mcp-server-url-input"
                  type="url"
                  className="ag-spec-inline-form__input"
                  placeholder="https://mcp.example.com/mcp"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    if (screen === 'url_failed') setScreen('url');
                  }}
                  autoFocus
                  required
                />
                <span className="ag-mcp-field__hint">
                  The server&rsquo;s HTTP endpoint. Agenta checks it and detects whether it
                  needs OAuth, an API key, or nothing.
                </span>
              </div>

              {/\/sse\/?$/i.test(url.trim()) && screen === 'url' && (
                <div className="ag-mcp-notice ag-mcp-notice--warning">
                  <WarningGlyph size={15} />
                  <span>
                    This address may use the older SSE transport, which Agenta does not
                    support. {NEWER_TRANSPORT_ADVICE}
                  </span>
                </div>
              )}

              {screen === 'url_failed' && (
                <div className="ag-mcp-alert ag-mcp-alert--error" id="mcp-url-problem">
                  <div className="ag-mcp-alert__title">{failureHeadline}</div>
                  <div className="ag-mcp-alert__desc">{failureAdvice}</div>
                  {probe?.problem?.response && (
                    <div className="ag-mcp-response-disclosure">
                      <button
                        type="button"
                        className="ag-mcp-response-disclosure__btn"
                        onClick={() => setShowRawResponse((v) => !v)}
                      >
                        <span>
                          {showRawResponse ? 'Hide response' : 'Show response'} (HTTP{' '}
                          {probe.problem.response.status})
                        </span>
                      </button>
                      {showRawResponse && (
                        <pre className="ag-mcp-response-disclosure__pre">
                          {probe.problem.response.body || '(Empty response body)'}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="ag-spec-modal__footer">
              <button
                type="button"
                className="ag-spec-inline-form__btn"
                onClick={onClose}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                disabled={!isProbeableUrl(url) || busy}
              >
                {busy
                  ? 'Checking server…'
                  : screen === 'url_failed'
                  ? 'Try again'
                  : 'Continue'}
              </button>
            </div>
          </form>
        )}

        {/* SCREEN 3: Naming & Authentication Configuration */}
        {screen === 'configure' && (
          <form onSubmit={handleConnectSubmit}>
            <div className="ag-spec-modal__body">
              {/* Probe Result Summary Card */}
              <div className="ag-mcp-probe-card">
                <span className="ag-mcp-conn-row__tile">
                  <PlugsGlyph size={15} />
                </span>
                <div className="ag-mcp-probe-card__info">
                  <span className="ag-mcp-probe-card__host">
                    {probe?.server_name || hostnameLabel(url)}
                  </span>
                  <span className="ag-mcp-probe-card__url">{url}</span>
                </div>
                {!isReconnect && (
                  <button
                    type="button"
                    className="ag-mcp-text-link"
                    onClick={() => setScreen('url')}
                  >
                    Change URL
                  </button>
                )}
              </div>

              {/* Connection Name & Frozen Tool Prefix */}
              {!isReconnect && (
                <div className="ag-mcp-field">
                  <label className="ag-mcp-field__label" htmlFor="mcp-conn-name-input">
                    Name
                  </label>
                  <input
                    id="mcp-conn-name-input"
                    type="text"
                    className="ag-spec-inline-form__input"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setNameTouched(true);
                    }}
                    placeholder="e.g. Linear Production"
                  />
                  {nameError ? (
                    <span className="ag-mcp-field__error">{nameError}</span>
                  ) : (
                    <span className="ag-mcp-field__hint">
                      Tool prefix:{' '}
                      <code className="ag-mcp-inline-code">
                        {frozenPrefix || '—'}
                      </code>
                      . Frozen when the connection is saved so renaming later never breaks
                      agent tool permissions.
                    </span>
                  )}
                </div>
              )}

              {/* Auth Mode Selector (OAuth | API key | None) */}
              <div className="ag-mcp-field">
                <span className="ag-mcp-field__label">Authentication</span>
                <div className="ag-mcp-segmented" role="radiogroup" aria-label="Authentication mode">
                  {(['api_key', 'oauth', 'none']).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={authMode === mode}
                      className={`ag-mcp-segmented__btn ${
                        authMode === mode ? 'is-active' : ''
                      }`}
                      onClick={() => {
                        setAuthMode(mode);
                        setVerifyError(null);
                      }}
                    >
                      {mode === 'api_key'
                        ? 'API key'
                        : mode === 'oauth'
                        ? 'OAuth'
                        : 'None'}
                    </button>
                  ))}
                </div>
              </div>

              {/* API Key Configuration Fields */}
              {authMode === 'api_key' && (
                <div className="ag-mcp-auth-box">
                  <div className="ag-mcp-field-grid">
                    <div className="ag-mcp-field">
                      <label className="ag-mcp-field__label">Send as</label>
                      <PermissionPolicySelect
                        value={binding.kind}
                        ariaLabel="Send as"
                        options={[
                          { value: 'header', title: 'Header', help: 'Pass key in an HTTP request header' },
                          { value: 'query', title: 'Query parameter', help: 'Append key as a URL query parameter' },
                          { value: 'url', title: 'In the URL ({secret})', help: 'Replace {secret} placeholder in the URL' },
                        ]}
                        onChange={(nextKind) => {
                          if (nextKind === 'url') {
                            setBinding({ ...MCP_URL_CREDENTIAL_BINDING });
                          } else if (nextKind === 'query') {
                            setBinding({ kind: 'query', name: 'api_key', prefix: null });
                          } else {
                            setBinding({
                              kind: 'header',
                              name: 'Authorization',
                              prefix: 'Bearer',
                            });
                          }
                        }}
                      />
                    </div>

                    {binding.kind === 'header' && (
                      <>
                        <div className="ag-mcp-field">
                          <label className="ag-mcp-field__label">Header</label>
                          <input
                            type="text"
                            className="ag-spec-inline-form__input"
                            value={binding.name || ''}
                            onChange={(e) =>
                              setBinding({ ...binding, name: e.target.value })
                            }
                            placeholder="Authorization"
                          />
                        </div>
                        <div className="ag-mcp-field">
                          <label className="ag-mcp-field__label">Prefix</label>
                          <PermissionPolicySelect
                            value={binding.prefix ?? ''}
                            ariaLabel="Prefix"
                            options={[
                              { value: 'Bearer', title: 'Bearer', help: 'Authorization: Bearer <key>' },
                              { value: 'Basic', title: 'Basic', help: 'Authorization: Basic <base64>' },
                              { value: '', title: 'None (raw value)', help: 'Send secret without a prefix' },
                            ]}
                            onChange={(val) => {
                              setBinding({
                                ...binding,
                                prefix: val || null,
                              });
                              setShowBasicHelper(val === 'Basic');
                            }}
                          />
                        </div>
                      </>
                    )}

                    {binding.kind === 'query' && (
                      <div className="ag-mcp-field">
                        <label className="ag-mcp-field__label">Query parameter</label>
                        <input
                          type="text"
                          className="ag-spec-inline-form__input"
                          value={binding.name || ''}
                          onChange={(e) =>
                            setBinding({ ...binding, name: e.target.value })
                          }
                          placeholder="api_key"
                        />
                      </div>
                    )}
                  </div>

                  {urlPlaceholderError && (
                    <span className="ag-mcp-field__error">{urlPlaceholderError}</span>
                  )}

                  {/* Secret Picker + Inline Secret Creator */}
                  <div className="ag-mcp-field">
                    <div className="ag-mcp-field__row">
                      <label className="ag-mcp-field__label">Secret</label>
                      <button
                        type="button"
                        className="ag-mcp-text-link"
                        onClick={() => {
                          setShowCreateSecret((v) => !v);
                          if (!newSecretName && name) {
                            setNewSecretName(`${name} API Key`);
                          }
                        }}
                      >
                        {showCreateSecret ? 'Cancel new secret' : '+ Create secret'}
                      </button>
                    </div>

                    {!showCreateSecret ? (
                      <PermissionPolicySelect
                        value={secretId}
                        ariaLabel="Secret"
                        options={[
                          { value: '', title: 'Select a project secret…' },
                          ...localSecrets.map((s) => ({
                            value: s.id,
                            title: s.name,
                            help: s.slug,
                          })),
                        ]}
                        onChange={(val) => setSecretId(val)}
                      />
                    ) : (
                      <div className="ag-mcp-secret-box">
                        <input
                          type="text"
                          className="ag-spec-inline-form__input"
                          placeholder="Secret name (e.g. Linear API Key)"
                          value={newSecretName}
                          onChange={(e) => setNewSecretName(e.target.value)}
                        />
                        {binding.prefix === 'Basic' && (
                          <label className="ag-mcp-check-row">
                            <input
                              type="checkbox"
                              checked={showBasicHelper}
                              onChange={(e) => setShowBasicHelper(e.target.checked)}
                            />
                            <span>Encode username &amp; password for Basic auth</span>
                          </label>
                        )}
                        {showBasicHelper ? (
                          <div className="ag-mcp-field-grid">
                            <input
                              type="text"
                              className="ag-spec-inline-form__input"
                              placeholder="Username"
                              value={basicUser}
                              onChange={(e) => setBasicUser(e.target.value)}
                            />
                            <input
                              type="password"
                              className="ag-spec-inline-form__input"
                              placeholder="Password / Token"
                              value={basicPass}
                              onChange={(e) => setBasicPass(e.target.value)}
                            />
                          </div>
                        ) : (
                          <input
                            type="password"
                            className="ag-spec-inline-form__input"
                            placeholder="Paste secret key or token…"
                            value={newSecretValue}
                            onChange={(e) => setNewSecretValue(e.target.value)}
                          />
                        )}
                        <div className="ag-spec-inline-form__actions">
                          <button
                            type="button"
                            className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                            onClick={handleCreateSecretInline}
                          >
                            Save secret
                          </button>
                        </div>
                      </div>
                    )}
                    <span className="ag-mcp-field__hint">
                      Stored in the project vault and injected by the gateway at runtime.
                    </span>
                  </div>
                </div>
              )}

              {/* OAuth Configuration & Scope Checklist */}
              {authMode === 'oauth' && (
                <div className="ag-mcp-auth-box">
                  <div className="ag-mcp-field__row">
                    <span className="ag-mcp-field__hint">
                      Agenta will open the provider&rsquo;s OAuth consent screen to authorize
                      this connection.
                    </span>
                    <button
                      type="button"
                      className="ag-mcp-text-link"
                      onClick={() => setShowOauthAdvanced((v) => !v)}
                    >
                      {showOauthAdvanced ? 'Hide advanced' : 'Advanced & scopes'}
                    </button>
                  </div>

                  {(showOauthAdvanced || needsOwnOauthApp(probe)) && (
                    <div className="ag-mcp-secret-box">
                      <div className="ag-mcp-field">
                        <label className="ag-mcp-field__label">
                          OAuth Client ID {needsOwnOauthApp(probe) ? '(Required)' : '(Optional)'}
                        </label>
                        <input
                          type="text"
                          className="ag-spec-inline-form__input"
                          placeholder="Dynamic registration used when left blank"
                          value={oauthClientId}
                          onChange={(e) => setOauthClientId(e.target.value)}
                        />
                      </div>

                      {oauthClientId.trim() && (
                        <div className="ag-mcp-field-grid">
                          <div className="ag-mcp-field">
                            <label className="ag-mcp-field__label">Token auth method</label>
                            <PermissionPolicySelect
                              value={oauthAuthMethod}
                              ariaLabel="Token auth method"
                              options={[
                                { value: 'client_secret_post', title: 'Client secret (POST)' },
                                { value: 'client_secret_basic', title: 'Client secret (Basic)' },
                                { value: 'none', title: 'Public client (PKCE only)' },
                              ]}
                              onChange={(val) => setOauthAuthMethod(val)}
                            />
                          </div>

                          {oauthAuthMethod !== 'none' && (
                            <div className="ag-mcp-field">
                              <label className="ag-mcp-field__label">Client secret</label>
                              <PermissionPolicySelect
                                value={oauthClientSecretId}
                                ariaLabel="Client secret"
                                options={[
                                  { value: '', title: 'Select secret…' },
                                  ...localSecrets.map((s) => ({
                                    value: s.id,
                                    title: s.name,
                                    help: s.slug,
                                  })),
                                ]}
                                onChange={(val) => setOauthClientSecretId(val)}
                              />
                            </div>
                          )}
                        </div>
                      )}

                      {scopesOffered.length > 0 && (
                        <div className="ag-mcp-field">
                          <span className="ag-mcp-field__label">Requested scopes</span>
                          <div className="ag-mcp-scopes-list">
                            {scopesOffered.map((sc) => {
                              const checked = scopesSelected.includes(sc);
                              return (
                                <label key={sc} className="ag-mcp-check-row">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      if (e.target.checked) {
                                        setScopesSelected((prev) => [...prev, sc]);
                                      } else {
                                        setScopesSelected((prev) =>
                                          prev.filter((item) => item !== sc)
                                        );
                                      }
                                    }}
                                  />
                                  <code className="ag-mcp-inline-code">{sc}</code>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* None Auth Mode Notice */}
              {authMode === 'none' && probe?.auth?.mode === 'oauth' && (
                <div className="ag-mcp-notice ag-mcp-notice--warning">
                  <WarningGlyph size={15} />
                  <span>
                    This server advertised OAuth during the check. Connecting without
                    authentication may fail if its tools require a token.
                  </span>
                </div>
              )}

              {verifyError && (
                <div className="ag-mcp-alert ag-mcp-alert--error" id="mcp-key-problem">
                  <div className="ag-mcp-alert__title">{verifyError.headline}</div>
                  <div className="ag-mcp-alert__desc">{verifyError.advice}</div>
                </div>
              )}
            </div>

            <div className="ag-spec-modal__footer">
              {!isReconnect && (
                <button
                  type="button"
                  className="ag-spec-inline-form__btn"
                  onClick={() => setScreen('url')}
                >
                  Back
                </button>
              )}
              <button
                type="button"
                className="ag-spec-inline-form__btn"
                onClick={onClose}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                disabled={!canSubmitConfigure}
              >
                {busy ? 'Verifying & connecting…' : 'Connect'}
              </button>
            </div>
          </form>
        )}

        {/* SCREEN 4: Waiting on OAuth Consent */}
        {screen === 'waiting' && (
          <div className="ag-spec-modal__body">
            <div className="ag-mcp-waiting-box">
              <span className="ag-mcp-waiting-box__title">
                Setting up the connection…
              </span>
              <p className="ag-mcp-waiting-box__desc">
                Finish in the window that opened. Sign in to the provider if it asks, then
                approve Agenta. This closes on its own when you&rsquo;re done.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ==========================================================================
   7. Component 4: McpPermissionDrawer (Per-Agent MCP Permissions & Tools)
      Exact port of `McpPermissionDrawer.tsx` & `McpAccountBlock.tsx`
   ========================================================================== */

export function McpPermissionDrawer({
  open,
  projectName,
  onClose,
  onBack,
  slug,
  connectionName,
  toolPrefix,
  endpoint,
  status = 'connected',
  cachedToolCount,
  policy = {},
  accountSource = 'agent',
  agentPolicy = 'allow',
  onChangePolicy,
  onChangeAccountSource,
  onRemove,
  onReconnect,
  onRefreshMcp,
}) {
  const [toolsState, setToolsState] = useState({ status: 'idle', tools: [] });
  const [toolSearch, setToolSearch] = useState('');
  const [expandedGroups, setExpandedGroups] = useState({ readOnly: true, write: true });
  const [expandedDescs, setExpandedDescs] = useState({});
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [personalTokenDraft, setPersonalTokenDraft] = useState('');
  const [showPersonalTokenInput, setShowPersonalTokenInput] = useState(false);
  const [signingInPersonal, setSigningInPersonal] = useState(false);
  const name = connectionName || slug || 'This server';
  const baseUrl = `${API_BASE_URL}/api/projects/${encodeURIComponent(
    projectName || 'default'
  )}/company/mcp`;

  const loadTools = useCallback(async () => {
    if (!slug) return;
    setToolsState({ status: 'loading', tools: [] });
    try {
      const res = await fetch(`${baseUrl}/tools/${encodeURIComponent(slug)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const code = data?.detail?.code;
        setToolsState({
          status: 'failed',
          tools: [],
          needsAuth: code === 'auth_required' || res.status === 401,
          retryable: res.status >= 500 || res.status === 408 || res.status === 429,
          error:
            code === 'auth_required'
              ? `${name} is not connected yet, so its tools cannot be listed.`
              : data?.detail?.message || 'The tool list could not be read.',
        });
        return;
      }
      const listed = Array.isArray(data?.tools) ? data.tools : [];
      setToolsState({ status: 'ready', tools: listed });
    } catch {
      setToolsState({
        status: 'failed',
        tools: [],
        needsAuth: false,
        retryable: true,
        error: 'The tool list could not be read.',
      });
    }
  }, [baseUrl, slug, name]);

  useEffect(() => {
    if (!open) return;
    setConfirmRemove(false);
    setToolSearch('');
    setExpandedGroups({ readOnly: true, write: true });
    setExpandedDescs({});
    if (slug) void loadTools();
  }, [open, slug, loadTools]);

  const readOnlyToolNames = useMemo(() => {
    if (toolsState.status !== 'ready') return null;
    return toolsState.tools
      .filter((t) => t.annotations?.readOnlyHint === true)
      .map((t) => t.name);
  }, [toolsState]);
  const { preset: activePreset, overrideCount } = useMemo(
    () => readMcpPreset(policy, readOnlyToolNames),
    [policy, readOnlyToolNames]
  );

  const filteredTools = useMemo(() => {
    if (toolsState.status !== 'ready') return [];
    const q = toolSearch.trim().toLowerCase();
    if (!q) return toolsState.tools;
    return toolsState.tools.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        mcpToolDisplayName(t).toLowerCase().includes(q) ||
        (t.description && t.description.toLowerCase().includes(q))
    );
  }, [toolsState, toolSearch]);

  const { readOnlyTools, writeTools } = useMemo(() => {
    const ro = [];
    const wr = [];
    for (const tool of filteredTools) {
      if (tool.annotations?.readOnlyHint === true) ro.push(tool);
      else wr.push(tool);
    }
    return { readOnlyTools: ro, writeTools: wr };
  }, [filteredTools]);
  // Stranded tools hidden by include filter that still carry an explicit permission entry
  const strandedByFilter = useMemo(
    () =>
      Object.keys(toolPermissions(policy))
        .filter((toolName) => isToolHidden(policy, toolName))
        .sort(),
    [policy]
  );

  if (!open) return null;

  const totalToolCount =
    toolsState.status === 'ready' ? toolsState.tools.length : cachedToolCount;

  const handleSelectPreset = (nextPreset) => {
    if (nextPreset === 'custom') return;
    if (nextPreset === 'ask_writes' && Array.isArray(readOnlyToolNames)) {
      onChangePolicy?.(askWritesPolicy(policy, readOnlyToolNames));
      return;
    }
    const def = MCP_PRESETS.find((p) => p.value === nextPreset);
    if (!def) return;
    const nextGw = {
      default: def.permission || 'inherit',
      tools: {},
    };
    onChangePolicy?.(fromGatewayPermissions(nextGw, policy));
  };

  const handleSetToolPermission = (toolName, nextPerm) => {
    const gw = toGatewayPermissions(policy);
    const nextTools = { ...gw.tools };
    if (nextPerm === 'inherit') {
      delete nextTools[toolName];
    } else {
      nextTools[toolName] = nextPerm;
    }
    onChangePolicy?.(fromGatewayPermissions({ ...gw, tools: nextTools }, policy));
  };

  const handleToggleToolIncluded = (toolName, include) => {
    const allNames =
      toolsState.status === 'ready' ? toolsState.tools.map((t) => t.name) : [];
    const currentNames =
      policy?.tools?.mode === 'include'
        ? policy.tools.names || []
        : allNames;
    const nextNames = include
      ? Array.from(new Set([...currentNames, toolName]))
      : currentNames.filter((n) => n !== toolName);

    const nextPolicy = {
      ...policy,
      tools:
        nextNames.length === allNames.length
          ? { mode: 'all' }
          : { mode: 'include', names: nextNames },
    };
    onChangePolicy?.(nextPolicy);
  };

  const handleClearStrandedPermissions = () => {
    let next = { ...policy, tool_permissions: { ...(policy.tool_permissions || {}) } };
    for (const toolName of strandedByFilter) {
      delete next.tool_permissions[toolName];
    }
    if (Object.keys(next.tool_permissions).length === 0) {
      delete next.tool_permissions;
    }
    onChangePolicy?.(next);
  };

  const handlePersonalSignIn = async (e) => {
    e?.preventDefault();
    if (!endpoint?.id || signingInPersonal) return;
    setSigningInPersonal(true);
    try {
      await fetch(
        `${baseUrl}/endpoints/${encodeURIComponent(endpoint.id)}/connect`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            owner_kind: 'user',
            ...(personalTokenDraft ? { token: personalTokenDraft } : { scopes: ['read', 'write'] }),
          }),
        }
      );
      setPersonalTokenDraft('');
      setShowPersonalTokenInput(false);
      await onRefreshMcp?.();
    } finally {
      setSigningInPersonal(false);
    }
  };

  const handlePersonalSignOut = async () => {
    if (!endpoint?.id || signingInPersonal) return;
    setSigningInPersonal(true);
    try {
      await fetch(
        `${baseUrl}/endpoints/${encodeURIComponent(endpoint.id)}/connect?owner_kind=user`,
        {
          method: 'DELETE',
        }
      );
      await onRefreshMcp?.();
    } finally {
      setSigningInPersonal(false);
    }
  };

  const renderToolRow = (tool) => {
    const hidden = isToolHidden(policy, tool.name);
    const { permission, source } = effectiveToolPermission(policy, tool.name);
    const fallbackEffective = permission || agentPolicy || 'allow';
    const selectValue = source === 'tool' ? permission : 'inherit';
    const inheritLabel = `Inherits ${
      fallbackEffective === 'ask'
        ? 'always ask'
        : fallbackEffective === 'deny'
        ? 'deny'
        : 'allow'
    }`;
    const descText = typeof tool.description === 'string' ? tool.description.trim() : '';
    const isLongDesc = descText.length > 140 || descText.includes('\n');
    const isDescExpanded = Boolean(expandedDescs[tool.name]);

    return (
      <div
        key={tool.name}
        className={`ag-mcp-tool-row ${hidden ? 'is-hidden' : ''}`}
      >
        <label className="ag-mcp-tool-row__check" title={hidden ? 'Excluded by tool filter' : 'Included'}>
          <input
            type="checkbox"
            checked={!hidden}
            onChange={(e) => handleToggleToolIncluded(tool.name, e.target.checked)}
          />
        </label>

        <div className="ag-mcp-tool-row__info">
          <div className="ag-mcp-tool-row__top">
            <span className="ag-mcp-tool-row__title">{mcpToolDisplayName(tool)}</span>
            <code className="ag-mcp-tool-row__key">{tool.name}</code>
            {tool.annotations?.destructiveHint && (
              <span className="ag-mcp-tool-row__destructive">Destructive</span>
            )}
          </div>
          {descText && (
            <div
              className={`ag-mcp-tool-row__desc-wrap ${isLongDesc ? 'is-collapsible' : ''}`}
              onClick={
                isLongDesc
                  ? () =>
                      setExpandedDescs((prev) => ({
                        ...prev,
                        [tool.name]: !prev[tool.name],
                      }))
                  : undefined
              }
            >
              <span
                className={`ag-mcp-tool-row__desc ${
                  isDescExpanded ? 'is-expanded' : ''
                }`}
              >
                {descText}
              </span>
              {isLongDesc && (
                <button
                  type="button"
                  className="ag-mcp-tool-row__desc-toggle"
                  aria-expanded={isDescExpanded}
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandedDescs((prev) => ({
                      ...prev,
                      [tool.name]: !prev[tool.name],
                    }));
                  }}
                >
                  {isDescExpanded ? 'Show less' : 'Show more'}
                </button>
              )}
            </div>
          )}
          {hidden && (
            <span className="ag-mcp-tool-row__hidden-note">
              Hidden by this server&rsquo;s tool filter
            </span>
          )}
        </div>

        <div className="ag-mcp-tool-row__control">
          <PermissionPolicySelect
            value={selectValue}
            disabled={hidden}
            size="sm"
            align="end"
            triggerTitle={selectValue === 'inherit' ? inheritLabel : undefined}
            ariaLabel={`Permission for ${tool.name}`}
            options={TOOL_PERMISSION_OPTIONS.map((opt) => ({
              value: opt.value,
              title: opt.label,
              help: opt.help,
              icon: <PolicyGlyph value={opt.value} size={12} />,
            }))}
            onChange={(nextVal) => handleSetToolPermission(tool.name, nextVal)}
          />
        </div>
      </div>
    );
  };

  return (
    <div className="ag-inst-drawer-backdrop" onClick={onClose}>
      <div
        className="ag-inst-drawer ag-mcp-perm-drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={`${name} permissions`}
      >
        {/* Header (`DrawerTitle` from `McpPermissionDrawer.tsx`) */}
        <div className="ag-inst-drawer__header">
          <div className="ag-mcp-perm-header__left">
            {onBack && (
              <button
                type="button"
                className="ag-mcp-perm-header__back"
                onClick={onBack}
                aria-label="Back to servers"
                title="Back to servers"
              >
                <CaretLeftGlyph size={15} />
              </button>
            )}
            <span className="ag-mcp-conn-row__tile">
              <PlugsGlyph size={15} />
            </span>
            <div className="ag-mcp-perm-header__identity">
              <span className="ag-mcp-perm-header__name">{name}</span>
              {toolPrefix && (
                <code className="ag-mcp-row__prefix-pill">{toolPrefix}</code>
              )}
              {totalToolCount != null && (
                <span className="ag-mcp-perm-header__count">
                  {totalToolCount} {totalToolCount === 1 ? 'tool' : 'tools'}
                </span>
              )}
            </div>
          </div>

          <div className="ag-mcp-perm-header__right">
            <span
              className={`ag-mcp-status-indicator ${
                status === 'connected' ? 'is-connected' : 'is-warning'
              }`}
            >
              <span className="ag-mcp-status-indicator__dot" />
              <span>{getMcpConnectionStatusLabel(status)}</span>
            </span>
            <button
              type="button"
              className="ag-inst-drawer__close-btn"
              onClick={onClose}
              aria-label="Close"
            >
              ×
            </button>
          </div>
        </div>

        <div className="ag-mcp-drawer__body">
          {/* 1. Login Expired Banner (`LoginExpiredBanner` from `McpPermissionDrawer.tsx`) */}
          {status !== 'connected' && (
            <div className="ag-mcp-expired-banner">
              <div className="ag-mcp-expired-banner__text">
                <div className="ag-mcp-expired-banner__title">
                  {name} needs a new sign-in.
                </div>
                <div className="ag-mcp-expired-banner__desc">
                  Its tools fail until someone in the project reconnects. Permissions below
                  are kept.
                </div>
              </div>
              {onReconnect && (
                <button
                  type="button"
                  className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                  onClick={onReconnect}
                >
                  <RefreshGlyph size={12} />
                  <span>Reconnect</span>
                </button>
              )}
            </div>
          )}

          {/* 2. Account Block (`McpAccountBlock.tsx`) */}
          <div className="ag-mcp-config-card">
            <div className="ag-mcp-config-row">
              <div className="ag-mcp-config-row__label-col">
                <span className="ag-mcp-config-row__label">Account</span>
                <span className="ag-mcp-config-row__help">
                  Whose credentials this server uses when the agent runs
                </span>
              </div>
              <div className="ag-mcp-config-row__control-col">
                <PermissionPolicySelect
                  value={accountSource}
                  ariaLabel="Account source"
                  options={[
                    {
                      value: 'agent',
                      title: 'Project account (shared)',
                      help: 'Every run uses the shared project credential',
                    },
                    {
                      value: 'user',
                      title: 'Each person’s own account',
                      help: 'Each user signs in with their personal credential',
                    },
                  ]}
                  onChange={(nextVal) => onChangeAccountSource?.(nextVal)}
                />
              </div>
            </div>

            {accountSource === 'user' && endpoint && (
              <div className="ag-mcp-personal-line">
                {endpoint.user_sign_in?.is_ready ? (
                  <div className="ag-mcp-personal-line__row">
                    <span>When you run it: signed in as you</span>
                    <button
                      type="button"
                      className="ag-mcp-text-link"
                      disabled={signingInPersonal}
                      onClick={handlePersonalSignOut}
                    >
                      Sign out
                    </button>
                  </div>
                ) : (
                  <div className="ag-mcp-personal-line__stack">
                    <div className="ag-mcp-personal-line__row">
                      <span>When you run it: not signed in</span>
                      <button
                        type="button"
                        className="ag-mcp-text-link"
                        onClick={() => {
                          if (endpoint.auth_mode === 'api_key') {
                            setShowPersonalTokenInput((v) => !v);
                          } else {
                            void handlePersonalSignIn();
                          }
                        }}
                      >
                        Sign in
                      </button>
                    </div>
                    {showPersonalTokenInput && (
                      <form
                        className="ag-mcp-personal-token-form"
                        onSubmit={handlePersonalSignIn}
                      >
                        <input
                          type="password"
                          className="ag-spec-inline-form__input"
                          placeholder="Paste your personal API token…"
                          value={personalTokenDraft}
                          onChange={(e) => setPersonalTokenDraft(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                          disabled={!personalTokenDraft.trim() || signingInPersonal}
                        >
                          Save token
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* 3. Default Permission Preset (`MCP_PRESETS`) */}
            <div className="ag-mcp-config-row">
              <div className="ag-mcp-config-row__label-col">
                <span className="ag-mcp-config-row__label">Default permission</span>
                <span className="ag-mcp-config-row__help">
                  {activePreset === FOLLOW_AGENT_PRESET
                    ? `Follows agent policy (currently ${
                        agentPolicy === 'ask'
                          ? 'Ask for approval'
                          : agentPolicy === 'deny'
                          ? 'Deny all'
                          : 'Allow all'
                      })`
                    : activePreset === 'custom'
                    ? `${overrideCount} per-tool ${
                        overrideCount === 1 ? 'rule' : 'rules'
                      } configured below`
                    : MCP_PRESETS.find((p) => p.value === activePreset)?.help}
                </span>
              </div>
              <div className="ag-mcp-config-row__control-col">
                <PermissionPolicySelect
                  value={activePreset || FOLLOW_AGENT_PRESET}
                  ariaLabel="Default permission preset"
                  options={MCP_PRESETS.map((preset) => ({
                    value: preset.value,
                    title:
                      preset.value === 'custom' && overrideCount > 0
                        ? `Custom · ${overrideCount} ${
                            overrideCount === 1 ? 'rule' : 'rules'
                          }`
                        : preset.label,
                    help: preset.help,
                    icon: <PolicyGlyph value={preset.value} size={13} />,
                    separatorBefore: preset.separatorBefore,
                    disabled:
                      preset.disabled ||
                      (preset.value === 'ask_writes' && toolsState.status !== 'ready'),
                  }))}
                  onChange={(nextVal) => handleSelectPreset(nextVal)}
                />
              </div>
            </div>
          </div>

          {/* Stranded Hidden Tool Permissions Repair Banner */}
          {strandedByFilter.length > 0 && (
            <div className="ag-mcp-notice ag-mcp-notice--warning">
              <WarningGlyph size={15} />
              <div className="ag-mcp-notice__body">
                <span>
                  {strandedByFilter.length} hidden{' '}
                  {strandedByFilter.length === 1 ? 'tool holds' : 'tools hold'} a custom
                  permission ({strandedByFilter.join(', ')}). Clear them so the agent can run.
                </span>
                <button
                  type="button"
                  className="ag-mcp-text-link"
                  onClick={handleClearStrandedPermissions}
                >
                  Clear hidden tool permissions
                </button>
              </div>
            </div>
          )}

          {/* 4. Live Tools Catalogue (`listMcpTools`) */}
          <div className="ag-mcp-tools-section">
            <div className="ag-mcp-tools-section__header">
              <span className="ag-mcp-tools-section__title">Tools</span>
              {toolsState.status === 'ready' && toolsState.tools.length > 0 && (
                <div className="ag-mcp-search-box ag-mcp-search-box--sm">
                  <SearchGlyph size={13} />
                  <input
                    type="text"
                    className="ag-mcp-search-box__input"
                    placeholder="Filter tools…"
                    value={toolSearch}
                    onChange={(e) => setToolSearch(e.target.value)}
                  />
                </div>
              )}
            </div>

            {toolsState.status === 'loading' && (
              <div className="ag-mcp-tools-state">
                <span>Discovering tools via MCP JSON-RPC handshake…</span>
              </div>
            )}

            {toolsState.status === 'failed' && (
              <div className="ag-mcp-tools-state ag-mcp-tools-state--error">
                <span>{toolsState.error}</span>
                {toolsState.needsAuth && onReconnect ? (
                  <button
                    type="button"
                    className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                    onClick={onReconnect}
                  >
                    Connect
                  </button>
                ) : toolsState.retryable ? (
                  <button
                    type="button"
                    className="ag-spec-inline-form__btn"
                    onClick={() => void loadTools()}
                  >
                    Retry
                  </button>
                ) : null}
              </div>
            )}

            {toolsState.status === 'ready' && toolsState.tools.length === 0 && (
              <div className="ag-mcp-tools-state">
                <span>This server did not advertise any tools.</span>
              </div>
            )}

            {toolsState.status === 'ready' && toolsState.tools.length > 0 && (
              <div className="ag-mcp-tool-groups">
                {readOnlyTools.length > 0 && (
                  <div className="ag-mcp-tool-group">
                    <button
                      type="button"
                      className="ag-mcp-tool-group__header"
                      aria-expanded={expandedGroups.readOnly !== false}
                      onClick={() =>
                        setExpandedGroups((prev) => ({
                          ...prev,
                          readOnly: prev.readOnly === false,
                        }))
                      }
                    >
                      <span className="ag-mcp-tool-group__header-left">
                        <span
                          className={`ag-mcp-tool-group__caret ${
                            expandedGroups.readOnly === false ? 'is-collapsed' : ''
                          }`}
                        >
                          <CaretDownGlyph size={12} />
                        </span>
                        <span className="ag-mcp-tool-group__title">
                          Read-only tools ({readOnlyTools.length})
                        </span>
                      </span>
                    </button>
                    {expandedGroups.readOnly !== false && (
                      <div className="ag-mcp-tool-group__list">
                        {readOnlyTools.map(renderToolRow)}
                      </div>
                    )}
                  </div>
                )}

                {writeTools.length > 0 && (
                  <div className="ag-mcp-tool-group">
                    <button
                      type="button"
                      className="ag-mcp-tool-group__header"
                      aria-expanded={expandedGroups.write !== false}
                      onClick={() =>
                        setExpandedGroups((prev) => ({
                          ...prev,
                          write: prev.write === false,
                        }))
                      }
                    >
                      <span className="ag-mcp-tool-group__header-left">
                        <span
                          className={`ag-mcp-tool-group__caret ${
                            expandedGroups.write === false ? 'is-collapsed' : ''
                          }`}
                        >
                          <CaretDownGlyph size={12} />
                        </span>
                        <span className="ag-mcp-tool-group__title">
                          Write &amp; action tools ({writeTools.length})
                        </span>
                      </span>
                    </button>
                    {expandedGroups.write !== false && (
                      <div className="ag-mcp-tool-group__list">
                        {writeTools.map(renderToolRow)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer: Remove from agent + Done */}
        <div className="ag-mcp-perm-footer">
          {onRemove ? (
            confirmRemove ? (
              <div className="ag-mcp-inline-confirm">
                <span className="ag-mcp-inline-confirm__text">
                  Remove {name} from this agent? The connection stays in the project.
                </span>
                <button
                  type="button"
                  className="ag-spec-inline-form__btn ag-mcp-btn--danger"
                  onClick={onRemove}
                >
                  Remove
                </button>
                <button
                  type="button"
                  className="ag-spec-inline-form__btn"
                  onClick={() => setConfirmRemove(false)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="ag-mcp-remove-agent-btn"
                onClick={() => setConfirmRemove(true)}
              >
                <TrashGlyph size={13} />
                <span>Remove from agent</span>
              </button>
            )
          ) : (
            <span />
          )}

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
   8. Component 5: McpRepairDrawer (`ConfigItemDrawer` + `McpServerFormView`)
      Exact port of `McpServerFormView.tsx` & `McpServerItemControl.tsx`
   ========================================================================== */

export function McpRepairDrawer({
  open,
  item,
  endpoints = [],
  onClose,
  onConnectNew,
  onReconnect,
  onOpenPermissions,
  onRemove,
  onSave,
}) {
  const [draft, setDraft] = useState(() => item || {});
  const [tab, setTab] = useState('form'); // 'form' | 'json'
  const [jsonText, setJsonText] = useState(() => JSON.stringify(item || {}, null, 2));
  const [jsonInvalid, setJsonInvalid] = useState(false);

  useEffect(() => {
    setDraft(item || {});
    setJsonText(JSON.stringify(item || {}, null, 2));
    setJsonInvalid(false);
  }, [item]);

  if (!open) return null;

  const selectedSlug = readMcpConnectionSlug(draft);
  const selected = endpoints.find((ep) => ep.slug === selectedSlug);
  const legacy = isLegacyMcpItem(draft);
  const prefix = typeof draft?.name === 'string' ? draft.name : '';
  const state = selected ? getMcpConnectionState(selected) : null;

  const chooseConnection = (endpoint) => {
    if (!endpoint?.slug) return;
    const label = endpoint.name || endpoint.slug;
    const next = {
      ...draft,
      name: toolPrefixFromName(label) ?? endpoint.slug,
      connection: buildMcpConnectionRef(endpoint.slug),
      policy: draft.policy || { tools: { mode: 'all' } },
    };
    delete next.url;
    setDraft(next);
    setJsonText(JSON.stringify(next, null, 2));
    setJsonInvalid(false);
  };

  return (
    <div className="ag-inst-drawer-backdrop" onClick={onClose}>
      <div
        className="ag-inst-drawer ag-mcp-drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Edit MCP server"
      >
        <div className="ag-inst-drawer__header">
          <div className="ag-mcp-perm-header__left">
            <span className="ag-mcp-conn-row__tile">
              <PlugsGlyph size={15} />
            </span>
            <span className="ag-inst-drawer__filename" style={{ fontFamily: 'inherit' }}>
              {selected?.name || prefix || 'MCP server'}
            </span>
          </div>

          <div className="ag-mcp-drawer__header-actions">
            <div className="ag-mcp-segmented ag-mcp-segmented--sm">
              <button
                type="button"
                className={`ag-mcp-segmented__btn ${tab === 'form' ? 'is-active' : ''}`}
                onClick={() => setTab('form')}
              >
                Form
              </button>
              <button
                type="button"
                className={`ag-mcp-segmented__btn ${tab === 'json' ? 'is-active' : ''}`}
                onClick={() => setTab('json')}
              >
                JSON
              </button>
            </div>
            <button
              type="button"
              className="ag-inst-drawer__close-btn"
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </div>

        <div className="ag-mcp-drawer__body">
          {tab === 'form' ? (
            <div className="ag-mcp-config-card">
              <div className="ag-mcp-config-row">
                <span className="ag-mcp-config-row__label">Connection</span>
                <div className="ag-mcp-config-row__control-col">
                  <PermissionPolicySelect
                    value={selectedSlug && selected ? selectedSlug : ''}
                    ariaLabel="Connection"
                    options={[
                      {
                        value: '',
                        title:
                          selectedSlug && !selected
                            ? 'This connection is no longer available'
                            : 'Select a connection…',
                        disabled: true,
                      },
                      ...endpoints.map((ep) => ({
                        value: ep.slug,
                        title: ep.name || ep.slug,
                        help: hostnameLabel(ep.data?.route?.base_url || ''),
                      })),
                      {
                        value: '__connect_new__',
                        title: '+ Connect MCP…',
                        separatorBefore: endpoints.length > 0,
                      },
                    ]}
                    onChange={(nextVal) => {
                      if (nextVal === '__connect_new__') {
                        onConnectNew?.();
                        return;
                      }
                      const ep = endpoints.find((row) => row.slug === nextVal);
                      if (ep) chooseConnection(ep);
                    }}
                  />
                </div>
              </div>

              {selected && (
                <div className="ag-mcp-config-row">
                  <span className="ag-mcp-config-row__label">Status</span>
                  <div className="ag-mcp-config-row__control-col ag-mcp-status-row">
                    <span
                      className={`ag-mcp-status-tag ${
                        state === 'ready'
                          ? 'ag-mcp-status-tag--success'
                          : 'ag-mcp-status-tag--warning'
                      }`}
                    >
                      {getMcpConnectionStateLabel(state)}
                    </span>
                    <span className="ag-mcp-status-row__url">
                      {selected.data?.route?.base_url}
                    </span>
                    {state !== 'ready' && (
                      <button
                        type="button"
                        className="ag-mcp-text-link"
                        onClick={() => onReconnect?.(selected)}
                      >
                        Reconnect
                      </button>
                    )}
                  </div>
                </div>
              )}

              {prefix && (
                <div className="ag-mcp-config-row">
                  <span className="ag-mcp-config-row__label">Tool prefix</span>
                  <div className="ag-mcp-config-row__control-col">
                    <code className="ag-mcp-inline-code">{prefix}</code>
                  </div>
                </div>
              )}

              <div className="ag-mcp-config-row">
                <span className="ag-mcp-config-row__label">Permissions</span>
                <div className="ag-mcp-config-row__control-col">
                  <button
                    type="button"
                    className="ag-spec-inline-form__btn"
                    disabled={!selected?.slug}
                    onClick={onOpenPermissions}
                  >
                    Set permissions
                  </button>
                </div>
              </div>

              {legacy && (
                <div className="ag-mcp-notice ag-mcp-notice--warning">
                  <WarningGlyph size={15} />
                  <span>
                    This server was configured before connections were shared across agents.
                    Select it again above to link it to a connection.
                  </span>
                </div>
              )}

              {prefix === RESERVED_TOOL_PREFIX && (
                <div className="ag-mcp-notice ag-mcp-notice--error">
                  <WarningGlyph size={15} />
                  <span>
                    That prefix is reserved. Rename the connection and select it again.
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className="ag-sub-json-editor-wrap">
              <textarea
                rows={14}
                className={`ag-spec-modal__textarea ag-sub-json-textarea ${
                  jsonInvalid ? 'is-invalid' : ''
                }`}
                value={jsonText}
                onChange={(e) => {
                  const val = e.target.value;
                  setJsonText(val);
                  try {
                    const parsed = JSON.parse(val);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                      setDraft(parsed);
                      setJsonInvalid(false);
                    } else {
                      setJsonInvalid(true);
                    }
                  } catch {
                    setJsonInvalid(true);
                  }
                }}
              />
              {jsonInvalid && (
                <span className="ag-sub-json-error">
                  Invalid JSON object — fix syntax before saving.
                </span>
              )}
            </div>
          )}
        </div>

        <div className="ag-mcp-perm-footer">
          <button
            type="button"
            className="ag-mcp-remove-agent-btn"
            onClick={onRemove}
          >
            <TrashGlyph size={13} />
            <span>Remove</span>
          </button>
          <div className="ag-sub-footer-actions">
            <button
              type="button"
              className="ag-spec-inline-form__btn"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
              disabled={jsonInvalid || prefix === RESERVED_TOOL_PREFIX}
              onClick={() => onSave?.(draft)}
            >
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
