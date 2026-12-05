import { useState, useEffect, useMemo, useCallback } from 'react';
import { PermissionPolicySelect, PolicyGlyph } from './AgentaPermissionsSection';

/* ==========================================================================
   1. Agenta Advanced Section Constants, Catalogs & Pure Helpers
      Exact port of:
      - `@agenta/entity-ui/src/DrillInView/SchemaControls/agentTemplate/useModelHarness.tsx`
      - `@agenta/entity-ui/src/DrillInView/SchemaControls/agentTemplate/AgentSecretsSection.tsx`
      - `@agenta/entity-ui/src/secret/AgentSecretAttachmentModal.tsx`
      - `@agenta/entity-ui/src/DrillInView/SchemaControls/agentTemplate/AgentaToolsSection.tsx`
      - `@agenta/entity-ui/src/DrillInView/SchemaControls/agentTemplate/BuildKitSection.tsx`
      - `@agenta/entity-ui/src/DrillInView/SchemaControls/agentTemplate/useBuildKit.tsx`
      - `@agenta/entity-ui/src/DrillInView/SchemaControls/agentTemplate/buildKitDescriptors.tsx`
      - `@agenta/entities/src/workflow/agentaTools.ts`
      - `@agenta/entities/src/workflow/buildKitPolicy.ts`
   ========================================================================== */

const isRecord = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));

export const SANDBOX_OPTIONS = [
  {
    value: 'inprocess',
    label: 'In-process (Pi)',
    description: 'Runs directly inside the local Pi harness process.',
  },
  {
    value: 'daytona',
    label: 'Daytona',
    description: 'Runs inside an isolated Daytona container sandbox.',
  },
  {
    value: 'local',
    label: 'Local workspace',
    description: 'Executes in the local project workspace directory.',
  },
];

export function formatAdvancedSummary(sandboxKind) {
  const kind = typeof sandboxKind === 'string' && sandboxKind.trim() ? sandboxKind.trim() : 'inprocess';
  return `Sandbox: ${kind}`;
}

/* --------------------------------------------------------------------------
   Agenta Tools (`{ type: "agenta_tools", tools: Record<string, "allow" | "ask"> }`)
   -------------------------------------------------------------------------- */

export const DEFAULT_AGENTA_TOOLS = {
  get_current_session: 'allow',
  rename_session: 'allow',
};

const isAgentaToolsEntry = (tool) => isRecord(tool) && tool.type === 'agenta_tools';

export function readAgentaTools(tools) {
  const entry = Array.isArray(tools) ? tools.find(isAgentaToolsEntry) : undefined;
  if (!entry) return null;
  const rawTools = isRecord(entry.tools) ? entry.tools : {};
  return Object.fromEntries(
    Object.entries(rawTools).filter(([, v]) => v === 'allow' || v === 'ask')
  );
}

export function writeAgentaTools(tools, map) {
  const list = Array.isArray(tools) ? tools : [];
  const entry = { type: 'agenta_tools', tools: map };
  return list.some(isAgentaToolsEntry)
    ? list.map((tool) => (isAgentaToolsEntry(tool) ? entry : tool))
    : [...list, entry];
}

export function ensureAgentaToolsMap(tools) {
  const existing = readAgentaTools(tools);
  return existing !== null ? existing : { ...DEFAULT_AGENTA_TOOLS };
}

/**
 * Canonical 16 Agenta Tools (`AGENTA_TOOLS` in `agenta/sdk/agents/tools/models.py`)
 * with exact user-facing copy from `AgentaToolsSection.tsx` & `buildKitDescriptors.tsx`
 * and `read_only` flags from `agenta/sdk/agents/platform/op_catalog.py`.
 */
export const AGENTA_TOOLS_CATALOG = [
  // Read-only (7)
  {
    key: 'get_current_session',
    name: 'Get the link to this chat',
    description: "Gets this chat's name and a link to open it in Agenta.",
    readOnly: true,
  },
  {
    key: 'read_config',
    name: "Read the agent's setup",
    description: 'Reads how this agent is configured right now.',
    readOnly: true,
  },
  {
    key: 'check_skill_updates',
    name: 'Check skill updates',
    description: "Checks whether this agent's skills have newer versions.",
    readOnly: true,
  },
  {
    key: 'discover_triggers',
    name: 'Find triggers',
    description: 'Searches connected apps for events that could run this agent.',
    readOnly: true,
  },
  {
    key: 'list_schedules',
    name: 'Check schedules',
    description: 'Lists the schedules set up for this project.',
    readOnly: true,
  },
  {
    key: 'list_subscriptions',
    name: 'List triggers',
    description: 'Lists the triggers set up for this project.',
    readOnly: true,
  },
  {
    key: 'list_deliveries',
    name: 'Check trigger history',
    description: 'Lists recent trigger runs and tests.',
    readOnly: true,
  },
  // Write (9)
  {
    key: 'rename_session',
    name: 'Rename this chat',
    description: 'Gives this chat a name and a recap so it is easy to find later.',
    readOnly: false,
  },
  {
    key: 'rename_agent',
    name: 'Rename the agent',
    description: 'Gives this agent a name and a description.',
    readOnly: false,
  },
  {
    key: 'commit_revision',
    name: 'Save changes',
    description: "Saves an edit to this agent's setup as a new version.",
    readOnly: false,
  },
  {
    key: 'apply_skill_update',
    name: 'Apply a skill update',
    description: "Updates one of this agent's skills to its newer version.",
    readOnly: false,
  },
  {
    key: 'create_schedule',
    name: 'Add a schedule',
    description: 'Sets this agent to run on a repeating schedule.',
    readOnly: false,
  },
  {
    key: 'create_subscription',
    name: 'Add a trigger',
    description: 'Sets this agent to run when an event happens in a connected app.',
    readOnly: false,
  },
  {
    key: 'test_subscription',
    name: 'Test a trigger',
    description: 'Waits for one real event to confirm a trigger is wired up correctly.',
    readOnly: false,
  },
  {
    key: 'remove_schedule',
    name: 'Remove a schedule',
    description: "Deletes one of this agent's schedules.",
    readOnly: false,
  },
  {
    key: 'remove_subscription',
    name: 'Remove a trigger',
    description: "Deletes one of this agent's triggers.",
    readOnly: false,
  },
];

/* --------------------------------------------------------------------------
   Playground Build Kit (`BuildKitUiState` in `buildKitPolicy.ts` & `build_kit.py`)
   -------------------------------------------------------------------------- */

export const UNSUPPORTED_SHARED_WORKSPACE_OPS = [
  'create_app',
  'list_starters',
  'validate_template',
];

export const DEFAULT_BUILD_KIT_UI_STATE = {
  enabled: false,
  disabledOps: [...UNSUPPORTED_SHARED_WORKSPACE_OPS],
};

export function normalizeBuildKitState(entry) {
  if (!isRecord(entry)) {
    return {
      enabled: DEFAULT_BUILD_KIT_UI_STATE.enabled,
      disabledOps: [...DEFAULT_BUILD_KIT_UI_STATE.disabledOps],
    };
  }
  const { enabled, disabledOps, permissionDefault, permissionOverrides } = entry;
  const normalizedDisabled = Array.isArray(disabledOps)
    ? Array.from(
        new Set([
          ...disabledOps.filter((op) => typeof op === 'string'),
          ...UNSUPPORTED_SHARED_WORKSPACE_OPS,
        ])
      )
    : [...UNSUPPORTED_SHARED_WORKSPACE_OPS];
  return {
    enabled: typeof enabled === 'boolean' ? enabled : DEFAULT_BUILD_KIT_UI_STATE.enabled,
    disabledOps: normalizedDisabled,
    ...(permissionDefault === 'allow' ||
    permissionDefault === 'ask' ||
    permissionDefault === 'allow_reads'
      ? { permissionDefault }
      : {}),
    ...(isRecord(permissionOverrides)
      ? {
          permissionOverrides: Object.fromEntries(
            Object.entries(permissionOverrides).filter(
              ([, v]) => v === 'allow' || v === 'ask'
            )
          ),
        }
      : {}),
  };
}

export function buildKitDefaultPermission(state, readOnly) {
  return state?.permissionDefault === 'ask' ||
    (state?.permissionDefault === 'allow_reads' && !readOnly)
    ? 'ask'
    : 'allow';
}

/**
 * Canonical 22 Build Kit Platform Tools (`DEFAULT_BUILD_KIT_OPS` in `build_kit.py`).
 */
export const BUILD_KIT_TOOLS_CATALOG = [
  ...AGENTA_TOOLS_CATALOG,
  {
    key: 'discover_tools',
    name: 'Find tools',
    description: "Searches Agenta's catalog for apps and actions this agent could use.",
    readOnly: true,
  },
  {
    key: 'search_skills',
    name: 'Search skills',
    description: 'Searches the skill registry for skills this agent can install.',
    readOnly: true,
  },
  {
    key: 'list_starters',
    name: 'List starters',
    description: 'Lists starter templates for previewable HTML apps.',
    readOnly: true,
  },
  {
    key: 'validate_template',
    name: 'Validate template',
    description: 'Checks the zip package built by the create-template skill.',
    readOnly: true,
  },
  {
    key: 'test_run',
    name: 'Test the agent',
    description: 'Runs this agent once against test messages and reports the result.',
    readOnly: false,
  },
  {
    key: 'create_app',
    name: 'Create app',
    description: 'Creates a previewable HTML application in the agent workspace.',
    readOnly: false,
  },
];

export const BUILD_KIT_INCLUDED_EMBEDS = [
  {
    key: '__ag__request_connection',
    name: 'Ask you to connect an app',
    description: 'Prompts you to connect an app when the agent needs access to one.',
  },
  {
    key: '__ag__request_input',
    name: 'Ask you a question',
    description: 'Prompts you for details the agent needs before it can continue.',
  },
  {
    key: '__ag__request_secret',
    name: 'Ask you for a secret',
    description: 'Prompts you to set up a credential the agent needs, never pasted in chat.',
  },
  {
    key: '__ag__build_an_agent',
    name: 'Guide to building agents',
    description: "Agenta's instructions for setting up and configuring an agent.",
  },
];

export const TOOL_PRESET_OPTIONS = [
  { value: 'allow_all', label: 'Allow all', help: 'Tools run without asking.' },
  { value: 'always_ask', label: 'Ask all', help: 'Ask before each tool runs.' },
  { value: 'ask_writes', label: 'Allow reads', help: 'Read-only tools run; write tools ask.' },
  { value: 'deny_all', label: 'Deactivate', help: 'Turn every tool in this set off.' },
  {
    value: 'custom',
    label: 'Custom',
    help: 'Per-tool choices below.',
    disabled: true,
  },
];

export const PER_TOOL_OPTIONS = [
  { value: 'allow', label: 'Allow', help: 'Run without asking.' },
  { value: 'ask', label: 'Ask', help: 'Ask before running.' },
  { value: 'deny', label: 'Deactivate', help: 'Remove this tool from the run.' },
];

/* --------------------------------------------------------------------------
   Custom Secrets Helpers (`AgentSecretBinding` & `toEnvVarName`)
   -------------------------------------------------------------------------- */

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function toEnvVarName(name) {
  if (!name || typeof name !== 'string') return '';
  const cleaned = name
    .trim()
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  if (!cleaned) return '';
  return /^[0-9]/.test(cleaned) ? `SECRET_${cleaned}` : cleaned;
}

export function slugifySecretName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function isUserSecretBinding(binding) {
  return Boolean(isRecord(binding) && isRecord(binding.secret) && binding.secret.account_source === 'user');
}

export function normalizeSecretBindings(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item) => {
    if (!isRecord(item) || !isRecord(item.secret) || !isRecord(item.binding)) return false;
    const hasSecretSource =
      typeof item.secret.slug === 'string' || item.secret.account_source === 'user';
    return hasSecretSource && item.binding.type === 'env' && typeof item.binding.name === 'string';
  });
}

/* ==========================================================================
   2. Authored SVG Icons for the 4 Advanced Rail Panels
   ========================================================================== */

const CubeIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M223.68,66.15,135.68,18a15.88,15.88,0,0,0-15.36,0l-88,48.17a16,16,0,0,0-8.32,14v95.64a16,16,0,0,0,8.32,14l88,48.17a15.88,15.88,0,0,0,15.36,0l88-48.17a16,16,0,0,0,8.32-14V80.18A16,16,0,0,0,223.68,66.15ZM128,32l80.34,44L128,120,47.66,76ZM40,90l80,43.78v85.79L40,175.82Zm96,129.57V133.82L216,90v85.78Z" />
  </svg>
);

const VaultIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M216,40H40A16,16,0,0,0,24,56V192a16,16,0,0,0,16,16H56v16a8,8,0,0,0,16,0V208H184v16a8,8,0,0,0,16,0V208h16a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40Zm0,152H40V56H216V192Zm-32-80a8,8,0,0,1-8,8H158.63a24,24,0,1,1,0-16H176A8,8,0,0,1,184,112Zm-48,8a8,8,0,1,0-8-8A8,8,0,0,0,136,120Z" />
  </svg>
);

const ToolboxIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M224,64H176V56a24,24,0,0,0-24-24H104A24,24,0,0,0,80,56v8H32A16,16,0,0,0,16,80V192a16,16,0,0,0,16,16H224a16,16,0,0,0,16-16V80A16,16,0,0,0,224,64ZM96,56a8,8,0,0,1,8-8h48a8,8,0,0,1,8,8v8H96ZM224,80v32H192v-8a8,8,0,0,0-16,0v8H80v-8a8,8,0,0,0-16,0v8H32V80Zm0,112H32V128H64v8a8,8,0,0,0,16,0v-8h96v8a8,8,0,0,0,16,0v-8h32v64Z" />
  </svg>
);

const HammerIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M245.66,90.34,209,53.66a16,16,0,0,0-22.63,0L173.66,66.34,142.34,35a8,8,0,0,0-11.31,0L104.34,61.66A8,8,0,0,0,115.66,73L136.69,52l25.65,25.66L42.34,197.66a16,16,0,0,0,0,22.63l13.37,13.37a16,16,0,0,0,22.63,0l120-120,13.66,13.68a8,8,0,0,0,11.31-11.31l-13.65-13.69,12.68-12.68A16,16,0,0,0,245.66,90.34ZM67,222.34,53.66,209,173.66,89,187,102.34Zm131-125L185,84.34,197.66,71.66,210.69,84.7Z" />
  </svg>
);

const KeyIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M216.57,39.43A80,80,0,0,0,83.91,120.78L28.69,176A15.86,15.86,0,0,0,24,187.31V216a16,16,0,0,0,16,16H72a8,8,0,0,0,8-8V208H96a8,8,0,0,0,8-8V184h16a8,8,0,0,0,5.66-2.34l9.56-9.57A79.73,79.73,0,0,0,160,176h.1A80,80,0,0,0,216.57,39.43ZM205.25,141.25A64,64,0,0,1,160,160a63.38,63.38,0,0,1-23.82-4.63,8,8,0,0,0-8.69,1.77L116.69,168H96a8,8,0,0,0-8,8v16H72a8,8,0,0,0-8,8v16H40V187.31l58.83-58.82a8,8,0,0,0,1.77-8.69A64,64,0,1,1,205.25,141.25ZM192,76a12,12,0,1,1-12-12A12,12,0,0,1,192,76Z" />
  </svg>
);

const PencilIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
  </svg>
);

const TrashIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);

const CaretDownSmallIcon = ({ size = 11 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const WrenchFillIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M226.76,69a8,8,0,0,0-12.84-2.88l-40.3,37.19-17.23-3.7-3.7-17.23,37.19-40.3A8,8,0,0,0,187,29.24,72,72,0,0,0,88,96,72.34,72.34,0,0,0,94,124.94L33.79,177c-.15.12-.29.26-.43.39a32,32,0,0,0,45.26,45.26c.13-.14.27-.28.39-.43L131.06,162A72,72,0,0,0,232,96,71.56,71.56,0,0,0,226.76,69Z" />
  </svg>
);

/* ==========================================================================
   3. Shared Tool Permission Matrix (`PermissionDrawerBody` for Agenta Tools & Build Kit)
   ========================================================================== */

function computeGroupRollup(groupRows, permissionsByOp) {
  if (groupRows.length === 0) return '';
  const values = groupRows.map((r) => permissionsByOp[r.key] || 'deny');
  const first = values[0];
  const allSame = values.every((v) => v === first);
  if (allSame) {
    if (first === 'allow') return 'Runs automatically';
    if (first === 'ask') return 'Asks first';
    return 'Deactivated';
  }
  const activeCount = values.filter((v) => v !== 'deny').length;
  return `Custom · ${activeCount}/${groupRows.length} active`;
}

function AgentaPermissionToolsMatrix({
  rows,
  permissionsByOp,
  presetValue,
  overrideCount = 0,
  onSelectPreset,
  onChangeToolPermission,
  disabled = false,
  lockedReason = null,
  banner = null,
  footNote = null,
}) {
  const [search, setSearch] = useState('');
  const [readGroupOpen, setReadGroupOpen] = useState(true);
  const [writeGroupOpen, setWriteGroupOpen] = useState(true);

  const q = search.trim().toLowerCase();
  const matches = useCallback(
    (row) => {
      if (!q) return true;
      return `${row.key} ${row.name} ${row.description}`.toLowerCase().includes(q);
    },
    [q]
  );

  const readOnlyRows = useMemo(() => rows.filter((r) => r.readOnly), [rows]);
  const writeRows = useMemo(() => rows.filter((r) => !r.readOnly), [rows]);

  const filteredReadRows = useMemo(
    () => readOnlyRows.filter(matches),
    [readOnlyRows, matches]
  );
  const filteredWriteRows = useMemo(
    () => writeRows.filter(matches),
    [writeRows, matches]
  );

  const readRollup = useMemo(
    () => computeGroupRollup(readOnlyRows, permissionsByOp),
    [readOnlyRows, permissionsByOp]
  );
  const writeRollup = useMemo(
    () => computeGroupRollup(writeRows, permissionsByOp),
    [writeRows, permissionsByOp]
  );

  const presetSelectOptions = useMemo(
    () =>
      TOOL_PRESET_OPTIONS.map((opt) => ({
        value: opt.value,
        title:
          opt.value === 'custom' && overrideCount > 0
            ? `Custom · ${overrideCount} ${overrideCount === 1 ? 'override' : 'overrides'}`
            : opt.label,
        help: opt.help,
        icon: <PolicyGlyph value={opt.value} size={13} />,
        separatorBefore: opt.value === 'custom',
        disabled: opt.disabled,
      })),
    [overrideCount]
  );

  const perToolSelectOptions = useMemo(
    () =>
      PER_TOOL_OPTIONS.map((opt) => ({
        value: opt.value,
        title: opt.label,
        help: opt.help,
        icon: <PolicyGlyph value={opt.value} size={12} />,
      })),
    []
  );

  return (
    <div className="ag-adv-tools-matrix">
      {banner && <div className="ag-adv-banner">{banner}</div>}

      <div className={`ag-adv-tools-matrix__controls ${lockedReason ? 'is-locked' : ''}`}>
        {/* Default permission preset select */}
        <div className="ag-adv-field">
          <label className="ag-adv-field__label">Default permission</label>
          <PermissionPolicySelect
            value={presetValue}
            onChange={onSelectPreset}
            options={presetSelectOptions}
            disabled={disabled}
            ariaLabel="Default permission"
          />
        </div>
        {/* Search input */}
        <input
          type="text"
          className="ag-adv-search-input"
          placeholder={`Search ${rows.length} tools…`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        {/* Read-only group */}
        {readOnlyRows.length > 0 && (
          <div className="ag-adv-tool-group">
            <button
              type="button"
              className="ag-adv-tool-group__header"
              onClick={() => setReadGroupOpen((v) => !v)}
              aria-expanded={readGroupOpen}
            >
              <span
                className={`ag-adv-tool-group__caret ${!readGroupOpen ? 'is-collapsed' : ''}`}
              >
                <CaretDownSmallIcon size={11} />
              </span>
              <span className="ag-adv-tool-group__title">
                Read-only · {readOnlyRows.length}
              </span>
              <span className="ag-adv-tool-group__rollup">{readRollup}</span>
            </button>

            {readGroupOpen && (
              <div className="ag-adv-tool-group__body">
                {filteredReadRows.length === 0 ? (
                  <span className="ag-adv-tool-group__empty">No matches in this group.</span>
                ) : (
                  filteredReadRows.map((row) => {
                    const perm = permissionsByOp[row.key] || 'deny';
                    return (
                      <div key={row.key} className="ag-adv-tool-row">
                        <div className="ag-adv-tool-row__info">
                          <span className="ag-adv-tool-row__name">{row.name}</span>
                          <span className="ag-adv-tool-row__desc">
                            {lockedReason || row.description}
                          </span>
                        </div>
                        <div className="ag-adv-tool-row__select-wrap">
                          <PermissionPolicySelect
                            value={perm}
                            onChange={(nextVal) => onChangeToolPermission(row.key, nextVal)}
                            options={perToolSelectOptions}
                            disabled={disabled || Boolean(lockedReason)}
                            size="sm"
                            align="end"
                            ariaLabel={`Permission for ${row.name}`}
                          />
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}

        {/* Write group */}
        {writeRows.length > 0 && (
          <div className="ag-adv-tool-group">
            <button
              type="button"
              className="ag-adv-tool-group__header"
              onClick={() => setWriteGroupOpen((v) => !v)}
              aria-expanded={writeGroupOpen}
            >
              <span
                className={`ag-adv-tool-group__caret ${!writeGroupOpen ? 'is-collapsed' : ''}`}
              >
                <CaretDownSmallIcon size={11} />
              </span>
              <span className="ag-adv-tool-group__title">Write · {writeRows.length}</span>
              <span className="ag-adv-tool-group__rollup">{writeRollup}</span>
            </button>

            {writeGroupOpen && (
              <div className="ag-adv-tool-group__body">
                {filteredWriteRows.length === 0 ? (
                  <span className="ag-adv-tool-group__empty">No matches in this group.</span>
                ) : (
                  filteredWriteRows.map((row) => {
                    const perm = permissionsByOp[row.key] || 'deny';
                    return (
                      <div key={row.key} className="ag-adv-tool-row">
                        <div className="ag-adv-tool-row__info">
                          <span className="ag-adv-tool-row__name">{row.name}</span>
                          <span className="ag-adv-tool-row__desc">
                            {lockedReason || row.description}
                          </span>
                        </div>
                        <div className="ag-adv-tool-row__select-wrap">
                          <PermissionPolicySelect
                            value={perm}
                            onChange={(nextVal) => onChangeToolPermission(row.key, nextVal)}
                            options={perToolSelectOptions}
                            disabled={disabled || Boolean(lockedReason)}
                            size="sm"
                            align="end"
                            ariaLabel={`Permission for ${row.name}`}
                          />
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}

        {footNote && <div className="ag-adv-footnote">{footNote}</div>}
      </div>
    </div>
  );
}

/* ==========================================================================
   4. Main Advanced Drawer Component (`AgentaAdvancedDrawer`)
   ========================================================================== */

export function AgentaAdvancedDrawer({
  open,
  onClose,
  agent,
  currentSpec,
  onSaveAdvanced,
  onCommitSecretsImmediate,
}) {
  const [activeTab, setActiveTab] = useState('execution'); // 'execution' | 'secrets' | 'agenta-tools' | 'build-kit'

  // Draft state inside SectionDrawer (committed on Save, restored on Cancel)
  const [draftSandboxKind, setDraftSandboxKind] = useState('inprocess');
  const [draftAgentaTools, setDraftAgentaTools] = useState(() => ({ ...DEFAULT_AGENTA_TOOLS }));
  const [draftBuildKit, setDraftBuildKit] = useState(() => ({ ...DEFAULT_BUILD_KIT_UI_STATE }));
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  // Custom secrets modal & delete confirmation state
  const [secretModalOpen, setSecretModalOpen] = useState(false);
  const [editingSecretIdx, setEditingSecretIdx] = useState(null);
  const [selectedSecretSlug, setSelectedSecretSlug] = useState('__new__');
  const [newSecretName, setNewSecretName] = useState('');
  const [newSecretValue, setNewSecretValue] = useState('');
  const [newSecretOwner, setNewSecretOwner] = useState('project');
  const [envVarInput, setEnvVarInput] = useState('');
  const [envVarTouched, setEnvVarTouched] = useState(false);
  const [secretModalError, setSecretModalError] = useState('');
  const [removeSecretIdx, setRemoveSecretIdx] = useState(null);

  const committedSandboxKind = currentSpec?.sandboxKind || 'inprocess';
  const committedAgentaTools = useMemo(
    () => ensureAgentaToolsMap(currentSpec?.tools),
    [currentSpec?.tools]
  );
  const committedBuildKit = useMemo(
    () => normalizeBuildKitState(currentSpec?.buildKit),
    [currentSpec?.buildKit]
  );
  const secretBindings = useMemo(
    () => normalizeSecretBindings(currentSpec?.customSecrets),
    [currentSpec?.customSecrets]
  );
  const vaultSecrets = useMemo(() => {
    const list = Array.isArray(currentSpec?.vaultSecrets) ? currentSpec.vaultSecrets : [];
    return list;
  }, [currentSpec?.vaultSecrets]);

  // Snapshot on open
  useEffect(() => {
    if (!open) return;
    setDraftSandboxKind(committedSandboxKind);
    setDraftAgentaTools(committedAgentaTools);
    setDraftBuildKit(committedBuildKit);
    setConfirmDiscardOpen(false);
  }, [open, committedSandboxKind, committedAgentaTools, committedBuildKit]);

  const sandboxDirty = draftSandboxKind !== committedSandboxKind;
  const agentaToolsDirty =
    JSON.stringify(draftAgentaTools) !== JSON.stringify(committedAgentaTools);
  const buildKitDirty =
    JSON.stringify(draftBuildKit) !== JSON.stringify(committedBuildKit);
  const sectionDirty = sandboxDirty || agentaToolsDirty || buildKitDirty;

  // Build kit active ops set (for Agenta tools overlap note)
  const activeBuildKitOps = useMemo(() => {
    if (!draftBuildKit.enabled) return new Set();
    return new Set(
      BUILD_KIT_TOOLS_CATALOG.map((t) => t.key).filter(
        (op) => !draftBuildKit.disabledOps.includes(op)
      )
    );
  }, [draftBuildKit]);

  // Agenta Tools rows & preset calculation
  const agentaToolsRows = useMemo(
    () =>
      AGENTA_TOOLS_CATALOG.map((item) => ({
        ...item,
        description: activeBuildKitOps.has(item.key)
          ? `${item.description} In the playground, the Build kit setting applies.`
          : item.description,
      })),
    [activeBuildKitOps]
  );

  const agentaToolsPreset = useMemo(() => {
    const presetTarget = (preset, readOnly) => {
      if (preset === 'allow_all') return 'allow';
      if (preset === 'always_ask') return 'ask';
      if (preset === 'ask_writes') return readOnly ? 'allow' : 'ask';
      return undefined;
    };
    const match = ['deny_all', 'allow_all', 'always_ask', 'ask_writes'].find((p) =>
      agentaToolsRows.every((r) => draftAgentaTools[r.key] === presetTarget(p, r.readOnly))
    );
    return match || 'custom';
  }, [agentaToolsRows, draftAgentaTools]);

  // Build Kit permissions & preset calculation
  const buildKitPermissionsByOp = useMemo(() => {
    if (!draftBuildKit.enabled) {
      return Object.fromEntries(BUILD_KIT_TOOLS_CATALOG.map((t) => [t.key, 'deny']));
    }
    return Object.fromEntries(
      BUILD_KIT_TOOLS_CATALOG.map((t) => [
        t.key,
        draftBuildKit.disabledOps.includes(t.key)
          ? 'deny'
          : draftBuildKit.permissionOverrides?.[t.key] ??
            buildKitDefaultPermission(draftBuildKit, t.readOnly),
      ])
    );
  }, [draftBuildKit]);

  const buildKitOverrideCount = useMemo(() => {
    if (!draftBuildKit.enabled) return 0;
    return BUILD_KIT_TOOLS_CATALOG.filter(
      (t) =>
        buildKitPermissionsByOp[t.key] !==
        buildKitDefaultPermission(draftBuildKit, t.readOnly)
    ).length;
  }, [draftBuildKit, buildKitPermissionsByOp]);

  const buildKitPreset = useMemo(() => {
    if (!draftBuildKit.enabled) return 'deny_all';
    if (buildKitOverrideCount > 0) return 'custom';
    if (draftBuildKit.permissionDefault === 'ask') return 'always_ask';
    if (draftBuildKit.permissionDefault === 'allow_reads') return 'ask_writes';
    return 'allow_all';
  }, [draftBuildKit, buildKitOverrideCount]);

  // Save & Cancel handlers
  const handleSave = () => {
    const nextTools = writeAgentaTools(currentSpec?.tools || [], draftAgentaTools);
    try {
      const bkRaw = localStorage.getItem('agenta:playground:build-kit:agents');
      const bkMap = bkRaw ? JSON.parse(bkRaw) : {};
      bkMap[`agent:${agent?.id || 'ops'}`] = draftBuildKit;
      localStorage.setItem('agenta:playground:build-kit:agents', JSON.stringify(bkMap));
    } catch {}

    onSaveAdvanced({
      sandboxKind: draftSandboxKind,
      tools: nextTools,
      buildKit: draftBuildKit,
    });
    onClose();
  };

  const handleRequestClose = () => {
    if (sectionDirty) {
      setConfirmDiscardOpen(true);
    } else {
      onClose();
    }
  };

  // Custom Secret Modal handlers
  const openAttachSecretModal = (editIdx = null) => {
    setSecretModalError('');
    setEditingSecretIdx(editIdx);
    if (editIdx !== null && secretBindings[editIdx]) {
      const target = secretBindings[editIdx];
      const slug = isUserSecretBinding(target) ? '__personal__' : target.secret.slug;
      setSelectedSecretSlug(slug);
      setEnvVarInput(target.binding.name);
      setEnvVarTouched(true);
      setNewSecretName('');
      setNewSecretValue('');
    } else {
      setSelectedSecretSlug(vaultSecrets.length > 0 ? vaultSecrets[0].slug : '__new__');
      const firstEnv =
        vaultSecrets.length > 0
          ? vaultSecrets[0].defaultEnvVar || toEnvVarName(vaultSecrets[0].name)
          : '';
      setEnvVarInput(firstEnv);
      setEnvVarTouched(false);
      setNewSecretName('');
      setNewSecretValue('');
      setNewSecretOwner('project');
    }
    setSecretModalOpen(true);
  };

  const handleConfirmAttachSecret = (e) => {
    e.preventDefault();
    const trimmedEnv = envVarInput.trim();
    if (!trimmedEnv || !ENV_NAME_RE.test(trimmedEnv)) {
      setSecretModalError(
        'Enter a valid environment variable name (letters, digits, underscores, not starting with a digit).'
      );
      return;
    }
    const duplicate = secretBindings.some(
      (b, idx) => idx !== editingSecretIdx && b.binding.name === trimmedEnv
    );
    if (duplicate) {
      setSecretModalError(`Environment variable "${trimmedEnv}" is already attached to this agent.`);
      return;
    }

    let secretRef;
    let newVaultSecret = null;

    if (selectedSecretSlug === '__personal__') {
      secretRef = { account_source: 'user' };
    } else if (selectedSecretSlug === '__new__') {
      if (!newSecretName.trim()) {
        setSecretModalError('Enter a name for the new secret.');
        return;
      }
      if (!newSecretValue.trim()) {
        setSecretModalError('Enter a secret value.');
        return;
      }
      const slug = slugifySecretName(newSecretName) || `secret-${Date.now().toString(36)}`;
      secretRef =
        newSecretOwner === 'user' ? { account_source: 'user' } : { slug };
      newVaultSecret = {
        slug,
        name: newSecretName.trim(),
        value: newSecretValue.trim(),
        defaultEnvVar: trimmedEnv,
        owner: newSecretOwner,
        createdAt: new Date().toISOString(),
      };
    } else {
      secretRef = { slug: selectedSecretSlug };
    }

    const credential = {
      secret: secretRef,
      binding: { type: 'env', name: trimmedEnv },
    };
    const nextBindings = [...secretBindings];
    if (editingSecretIdx === null) {
      nextBindings.push(credential);
    } else {
      nextBindings[editingSecretIdx] = credential;
    }

    onCommitSecretsImmediate(nextBindings, newVaultSecret);
    setSecretModalOpen(false);
  };

  const handleConfirmRemoveSecret = () => {
    if (removeSecretIdx === null) return;
    const nextBindings = secretBindings.filter((_, idx) => idx !== removeSecretIdx);
    onCommitSecretsImmediate(nextBindings, null);
    setRemoveSecretIdx(null);
  };

  if (!open) return null;

  const secretsSummary =
    secretBindings.length > 0 ? `${secretBindings.length} attached` : 'None attached';

  const namesBySlug = new Map(vaultSecrets.map((s) => [s.slug, s.name]));

  return (
    <div className="ag-spec-modal-backdrop" onClick={handleRequestClose}>
      <div
        className="ag-adv-drawer"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Advanced Configuration"
      >
        {/* Drawer Header */}
        <div className="ag-adv-drawer__header">
          <div className="ag-adv-drawer__header-title">
            <span>Advanced</span>
            {agent?.name && (
              <span className="ag-adv-drawer__header-agent">· {agent.name}</span>
            )}
          </div>
          <button
            type="button"
            className="ag-spec-modal__close"
            onClick={handleRequestClose}
            aria-label="Close Advanced"
          >
            ×
          </button>
        </div>

        {/* 2-Column Body: [SectionRail | Active Panel] */}
        <div className="ag-adv-drawer__body">
          {/* Left SectionRail */}
          <nav className="ag-adv-rail" aria-label="Advanced sections">
            <button
              type="button"
              className={`ag-adv-rail__item ${activeTab === 'execution' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('execution')}
            >
              <CubeIcon size={14} />
              <span>Execution</span>
              {sandboxDirty && <span className="ag-adv-rail__dot" />}
            </button>

            <button
              type="button"
              className={`ag-adv-rail__item ${activeTab === 'secrets' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('secrets')}
            >
              <VaultIcon size={14} />
              <span>Custom secrets</span>
              {secretBindings.length > 0 && (
                <span className="ag-adv-rail__count">{secretBindings.length}</span>
              )}
            </button>

            <button
              type="button"
              className={`ag-adv-rail__item ${activeTab === 'agenta-tools' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('agenta-tools')}
            >
              <ToolboxIcon size={14} />
              <span>Agenta tools</span>
              {agentaToolsDirty && <span className="ag-adv-rail__dot" />}
            </button>

            <button
              type="button"
              className={`ag-adv-rail__item ${activeTab === 'build-kit' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('build-kit')}
            >
              <HammerIcon size={14} />
              <span>Build kit</span>
              {buildKitDirty && <span className="ag-adv-rail__dot" />}
            </button>
          </nav>

          {/* Right Panel Content */}
          <div className="ag-adv-panel">
            {activeTab === 'execution' && (
              <div className="ag-adv-panel__inner">
                <div className="ag-adv-panel__header">
                  <div>
                    <h4 className="ag-adv-panel__title">Execution environment</h4>
                    <p className="ag-adv-panel__caption">
                      Where the agent&apos;s tools and code run, and what that sandbox may touch.
                    </p>
                  </div>
                  {sandboxDirty && (
                    <button
                      type="button"
                      className="ag-adv-revert-btn"
                      onClick={() => setDraftSandboxKind(committedSandboxKind)}
                    >
                      Revert
                    </button>
                  )}
                </div>

                <div className="ag-adv-field">
                  <label className="ag-adv-field__label">Sandbox</label>
                  <PermissionPolicySelect
                    value={draftSandboxKind}
                    onChange={setDraftSandboxKind}
                    options={SANDBOX_OPTIONS.map((opt) => ({
                      value: opt.value,
                      title: opt.label,
                      help: opt.description,
                    }))}
                    ariaLabel="Sandbox"
                  />
                </div>
              </div>
            )}

            {activeTab === 'secrets' && (
              <div className="ag-adv-panel__inner">
                <div className="ag-adv-panel__header">
                  <div>
                    <h4 className="ag-adv-panel__title">Custom secrets</h4>
                    <p className="ag-adv-panel__caption">
                      Credentials this agent can use while it works. {secretsSummary}.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="ag-spec-inline-form__btn"
                    disabled={sectionDirty}
                    onClick={() => openAttachSecretModal(null)}
                  >
                    + Attach
                  </button>
                </div>

                {sectionDirty && (
                  <div className="ag-adv-banner">
                    Save or discard the current agent changes before changing secret attachments.
                  </div>
                )}

                {secretBindings.length === 0 ? (
                  <div className="ag-adv-secrets-empty">No custom secrets attached.</div>
                ) : (
                  <div className="ag-adv-secrets-list">
                    {secretBindings.map((binding, idx) => {
                      const personal = isUserSecretBinding(binding);
                      const secretLabel = personal
                        ? "Each person's own secret"
                        : namesBySlug.get(binding.secret.slug) || binding.secret.slug;
                      return (
                        <div
                          key={`${binding.secret.slug || 'user'}-${binding.binding.name}`}
                          className="ag-adv-secret-row"
                        >
                          <span className="ag-adv-secret-row__icon">
                            <KeyIcon size={15} />
                          </span>
                          <div className="ag-adv-secret-row__info">
                            <span className="ag-adv-secret-row__env">{binding.binding.name}</span>
                            <span className="ag-adv-secret-row__source">{secretLabel}</span>
                          </div>
                          <div className="ag-adv-secret-row__actions">
                            <button
                              type="button"
                              className="ag-adv-secret-row__btn"
                              disabled={sectionDirty}
                              onClick={() => openAttachSecretModal(idx)}
                              title={`Edit ${binding.binding.name}`}
                            >
                              <PencilIcon size={13} />
                            </button>
                            <button
                              type="button"
                              className="ag-adv-secret-row__btn ag-adv-secret-row__btn--danger"
                              disabled={sectionDirty}
                              onClick={() => setRemoveSecretIdx(idx)}
                              title={`Remove ${binding.binding.name}`}
                            >
                              <TrashIcon size={13} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'agenta-tools' && (
              <div className="ag-adv-panel__inner">
                <div className="ag-adv-panel__header">
                  <div>
                    <h4 className="ag-adv-panel__title">Agenta tools</h4>
                    <p className="ag-adv-panel__caption">
                      Tools your agent can use wherever it runs: the playground, the API, Slack,
                      Telegram, WhatsApp and automations. Saved with the agent.
                    </p>
                  </div>
                </div>

                <AgentaPermissionToolsMatrix
                  rows={agentaToolsRows}
                  permissionsByOp={draftAgentaTools}
                  presetValue={agentaToolsPreset}
                  onSelectPreset={(preset) => {
                    if (preset === 'custom') return;
                    const next = {};
                    if (preset !== 'deny_all') {
                      for (const row of agentaToolsRows) {
                        next[row.key] =
                          preset === 'allow_all'
                            ? 'allow'
                            : preset === 'always_ask'
                            ? 'ask'
                            : row.readOnly
                            ? 'allow'
                            : 'ask';
                      }
                    }
                    setDraftAgentaTools(next);
                  }}
                  onChangeToolPermission={(op, permission) => {
                    setDraftAgentaTools((prev) => {
                      const next = { ...prev };
                      delete next[op];
                      if (permission === 'allow' || permission === 'ask') {
                        next[op] = permission;
                      }
                      return next;
                    });
                  }}
                />
              </div>
            )}

            {activeTab === 'build-kit' && (
              <div className="ag-adv-panel__inner">
                <div className="ag-adv-panel__header">
                  <div>
                    <h4 className="ag-adv-panel__title">Playground build kit</h4>
                    <p className="ag-adv-panel__caption">
                      Tools the assistant uses only while you build in the playground. They are not
                      available in Slack, Telegram, WhatsApp, automations or the API. Saved in this
                      browser.
                    </p>
                  </div>
                </div>

                <AgentaPermissionToolsMatrix
                  rows={BUILD_KIT_TOOLS_CATALOG}
                  permissionsByOp={buildKitPermissionsByOp}
                  presetValue={buildKitPreset}
                  overrideCount={buildKitOverrideCount}
                  lockedReason={
                    draftBuildKit.enabled ? null : 'The build kit is deactivated.'
                  }
                  banner={
                    !draftBuildKit.enabled
                      ? "The build kit is off. Its tools, skills and sandbox permissions will not be added to the next run. The agent's own tools remain available."
                      : null
                  }
                  onSelectPreset={(preset) => {
                    if (preset === 'custom') return;
                    if (preset === 'deny_all') {
                      setDraftBuildKit((prev) => ({ ...prev, enabled: false }));
                      return;
                    }
                    setDraftBuildKit({
                      enabled: true,
                      disabledOps: [...UNSUPPORTED_SHARED_WORKSPACE_OPS],
                      permissionOverrides: {},
                      permissionDefault:
                        preset === 'always_ask'
                          ? 'ask'
                          : preset === 'ask_writes'
                          ? 'allow_reads'
                          : 'allow',
                    });
                  }}
                  onChangeToolPermission={(op, permission) => {
                    setDraftBuildKit((prev) => {
                      const overrides = { ...(prev.permissionOverrides || {}) };
                      delete overrides[op];
                      if (permission === 'allow' || permission === 'ask') {
                        overrides[op] = permission;
                      }
                      const disabledOps = [
                        ...(prev.disabledOps || []).filter((k) => k !== op),
                        ...(permission === 'deny' ? [op] : []),
                      ];
                      return {
                        ...prev,
                        disabledOps,
                        permissionOverrides: overrides,
                      };
                    });
                  }}
                  footNote={
                    <div className="ag-adv-embed-section">
                      <span className="ag-adv-embed-section__label">
                        Included while the build kit is active
                      </span>
                      <div className="ag-adv-embed-section__list">
                        {BUILD_KIT_INCLUDED_EMBEDS.map((emb) => (
                          <div key={emb.key} className="ag-adv-embed-row">
                            <span className="ag-adv-embed-row__avatar">
                              <WrenchFillIcon size={13} />
                            </span>
                            <div className="ag-adv-embed-row__info">
                              <span className="ag-adv-embed-row__name">{emb.name}</span>
                              <span className="ag-adv-embed-row__desc">{emb.description}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  }
                />
              </div>
            )}
          </div>
        </div>

        {/* Drawer Footer */}
        <div className="ag-adv-drawer__footer">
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
            disabled={!sectionDirty}
            onClick={handleSave}
          >
            Save
          </button>
        </div>

        {/* Unsaved Changes Confirmation Dialog */}
        {confirmDiscardOpen && (
          <div className="ag-adv-submodal-backdrop" onClick={() => setConfirmDiscardOpen(false)}>
            <div className="ag-adv-submodal" onClick={(e) => e.stopPropagation()}>
              <h5 className="ag-adv-submodal__title">You have unsaved changes</h5>
              <p className="ag-adv-submodal__desc">
                Save your changes to this agent draft, or discard them?
              </p>
              <div className="ag-adv-submodal__actions">
                <button
                  type="button"
                  className="ag-spec-inline-form__btn"
                  onClick={() => setConfirmDiscardOpen(false)}
                >
                  Keep editing
                </button>
                <button
                  type="button"
                  className="ag-spec-inline-form__btn ag-adv-submodal__btn--danger"
                  onClick={() => {
                    setConfirmDiscardOpen(false);
                    onClose();
                  }}
                >
                  Discard
                </button>
                <button
                  type="button"
                  className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                  onClick={() => {
                    setConfirmDiscardOpen(false);
                    handleSave();
                  }}
                >
                  Save changes
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Attach / Edit Secret Modal (`AgentSecretAttachmentModal`) */}
        {secretModalOpen && (
          <div className="ag-adv-submodal-backdrop" onClick={() => setSecretModalOpen(false)}>
            <form
              className="ag-adv-submodal"
              onClick={(e) => e.stopPropagation()}
              onSubmit={handleConfirmAttachSecret}
            >
              <h5 className="ag-adv-submodal__title">
                {editingSecretIdx === null ? 'Attach secret' : 'Edit secret attachment'}
              </h5>
              <p className="ag-adv-submodal__desc">
                Expose a project vault secret or personal credential to{' '}
                <strong>{agent?.name || 'this agent'}</strong> as an environment variable.
              </p>

              <div className="ag-adv-field">
                <label className="ag-adv-field__label">Secret</label>
                <PermissionPolicySelect
                  value={selectedSecretSlug}
                  onChange={(nextSlug) => {
                    setSelectedSecretSlug(nextSlug);
                    if (!envVarTouched) {
                      const found = vaultSecrets.find((s) => s.slug === nextSlug);
                      if (found) {
                        setEnvVarInput(found.defaultEnvVar || toEnvVarName(found.name));
                      } else if (nextSlug === '__personal__') {
                        setEnvVarInput('USER_API_KEY');
                      }
                    }
                  }}
                  options={[
                    ...vaultSecrets.map((sec) => ({
                      value: sec.slug,
                      title: sec.name,
                      help: `Project vault secret · ${sec.slug}`,
                    })),
                    {
                      value: '__personal__',
                      title: "Each person's own secret",
                      help: 'Each user supplies their own credential at runtime.',
                      separatorBefore: vaultSecrets.length > 0,
                    },
                    {
                      value: '__new__',
                      title: '+ Create new secret…',
                      help: 'Create and store a new secret in the vault.',
                    },
                  ]}
                  ariaLabel="Secret"
                />
              </div>

              {selectedSecretSlug === '__new__' && (
                <div className="ag-adv-new-secret-fields">
                  <div className="ag-adv-field">
                    <label className="ag-adv-field__label">Secret name</label>
                    <input
                      type="text"
                      className="ag-spec-inline-form__input"
                      placeholder="e.g. Stripe API Key"
                      value={newSecretName}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNewSecretName(val);
                        if (!envVarTouched) {
                          setEnvVarInput(toEnvVarName(val));
                        }
                      }}
                    />
                  </div>
                  <div className="ag-adv-field">
                    <label className="ag-adv-field__label">Secret value</label>
                    <input
                      type="password"
                      className="ag-spec-inline-form__input"
                      placeholder="sk_live_..."
                      value={newSecretValue}
                      onChange={(e) => setNewSecretValue(e.target.value)}
                    />
                  </div>
                  <div className="ag-adv-field">
                    <label className="ag-adv-field__label">Owner</label>
                    <div className="ag-adv-owner-radios">
                      <label className="ag-adv-owner-radio">
                        <input
                          type="radio"
                          name="secretOwner"
                          value="project"
                          checked={newSecretOwner === 'project'}
                          onChange={() => setNewSecretOwner('project')}
                        />
                        <span>Project vault (shared)</span>
                      </label>
                      <label className="ag-adv-owner-radio">
                        <input
                          type="radio"
                          name="secretOwner"
                          value="user"
                          checked={newSecretOwner === 'user'}
                          onChange={() => setNewSecretOwner('user')}
                        />
                        <span>Personal secret</span>
                      </label>
                    </div>
                  </div>
                </div>
              )}

              <div className="ag-adv-field">
                <label className="ag-adv-field__label">Environment variable name</label>
                <input
                  type="text"
                  className="ag-spec-inline-form__input ag-adv-mono-input"
                  placeholder="STRIPE_API_KEY"
                  value={envVarInput}
                  onChange={(e) => {
                    setEnvVarInput(e.target.value);
                    setEnvVarTouched(true);
                  }}
                />
              </div>

              {secretModalError && (
                <div className="ag-adv-error-msg" role="alert">
                  {secretModalError}
                </div>
              )}

              <div className="ag-adv-submodal__actions">
                <button
                  type="button"
                  className="ag-spec-inline-form__btn"
                  onClick={() => setSecretModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                >
                  {editingSecretIdx === null ? 'Attach' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Remove Secret Confirmation Dialog */}
        {removeSecretIdx !== null && (
          <div className="ag-adv-submodal-backdrop" onClick={() => setRemoveSecretIdx(null)}>
            <div className="ag-adv-submodal" onClick={(e) => e.stopPropagation()}>
              <h5 className="ag-adv-submodal__title">Remove this secret attachment?</h5>
              <p className="ag-adv-submodal__desc">
                The agent will lose access to this variable. The secret stays in the project vault.
              </p>
              <div className="ag-adv-submodal__actions">
                <button
                  type="button"
                  className="ag-spec-inline-form__btn"
                  onClick={() => setRemoveSecretIdx(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="ag-spec-inline-form__btn ag-adv-submodal__btn--danger"
                  onClick={handleConfirmRemoveSecret}
                >
                  Remove
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
