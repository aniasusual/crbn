import { useState, useEffect, useRef, useMemo, useCallback } from 'react';

/* ==========================================================================
   1. Agenta Permission Policy Constants & Pure Helpers
      Exact port of:
      - `@agenta/shared/utils/permissionPolicy.ts`
      - `@agenta/entity-ui/src/DrillInView/SchemaControls/permissionPolicy.ts`
      - `@agenta/entity-ui/src/DrillInView/SchemaControls/agentConfigPatch.ts`
      - `@agenta/entity-ui/src/DrillInView/SchemaControls/piPermissions.ts`
      - `@agenta/entity-ui/src/DrillInView/SchemaControls/toolPermission.ts`
      - `services/runner/src/permission-plan.ts`
   ========================================================================== */

/**
 * The four runner permission policies, in the exact order Agenta's selector shows them.
 * `help` is the second line under each label in the dropdown menu.
 */
export const PERMISSION_POLICY_OPTIONS = [
  {
    value: 'allow_reads',
    label: 'Allow reads',
    title: 'Allow reads',
    help: 'Reads run, writes ask',
  },
  {
    value: 'allow',
    label: 'Allow all',
    title: 'Allow all',
    help: 'Every tool runs without asking',
  },
  {
    value: 'ask',
    label: 'Ask',
    title: 'Ask',
    help: 'A human approves every tool call',
  },
  {
    value: 'deny',
    label: 'Deny all',
    title: 'Deny all',
    help: 'Every tool call is refused',
  },
];

/**
 * What the runner applies, and what selectors display, when the config names no policy.
 * (While a new agent created from standard template writes `allow`.)
 */
export const DEFAULT_PERMISSION_POLICY = 'allow_reads';

const PERMISSION_POLICY_VALUES = new Set(
  PERMISSION_POLICY_OPTIONS.map((option) => option.value)
);

const isRecord = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));

export function isPermissionPolicy(value) {
  return typeof value === 'string' && PERMISSION_POLICY_VALUES.has(value);
}

export function permissionPolicyLabel(value) {
  return PERMISSION_POLICY_OPTIONS.find((option) => option.value === value)?.label;
}

/** The options a schema `enum` permits, or all four when it names none. */
export function permissionPolicyOptionsForEnum(values) {
  if (!Array.isArray(values)) return PERMISSION_POLICY_OPTIONS;
  const allowed = new Set(values.filter(isPermissionPolicy));
  return PERMISSION_POLICY_OPTIONS.filter((option) => allowed.has(option.value));
}

/**
 * The `runner.permissions.default` node of a PARAMETERS schema, tolerating the `agent` wrapper
 * the same way `locateTemplate` does.
 */
export function permissionPolicySchema(schema) {
  const props = (node) => (isRecord(node) && isRecord(node.properties) ? node.properties : null);
  const root = props(schema);
  if (!root) return null;
  const template = props(root.agent) ?? root;
  const runner = props(template.runner);
  const permissions = runner ? props(runner.permissions) : null;
  return permissions && isRecord(permissions.default) ? permissions.default : null;
}

export function permissionPolicyOptionsForSchema(schema) {
  return permissionPolicyOptionsForEnum(permissionPolicySchema(schema)?.enum);
}

/**
 * Header summary string for the Permissions accordion section:
 * e.g. `Policy · Allow all`, `Policy · Allow reads`, `Policy · Ask`, `Policy · Deny all`.
 */
export function formatRunnerPermissionSummary(policyValue) {
  const resolved = isPermissionPolicy(policyValue) ? policyValue : DEFAULT_PERMISSION_POLICY;
  const label = permissionPolicyLabel(resolved) || 'Allow reads';
  return `Policy · ${label}`;
}

/**
 * The agent template lives at `parameters.agent` (the playground shape) or IS the parameters.
 */
export function locateTemplate(parameters) {
  if (isRecord(parameters) && isRecord(parameters.agent)) {
    const agent = parameters.agent;
    return {
      template: agent,
      wrap: (next) => ({ ...parameters, agent: next }),
    };
  }
  const bare = isRecord(parameters) ? parameters : {};
  return {
    template: bare,
    wrap: (next) => next,
  };
}

/**
 * Set `agent.runner.permissions.default`, preserving sibling keys on `runner` and
 * `runner.permissions` (notably `rules`).
 */
export function withRunnerPermission(parameters, policy) {
  if (!isRecord(parameters) || !isPermissionPolicy(policy)) return null;
  const { template, wrap } = locateTemplate(parameters);
  const runner = isRecord(template.runner) ? template.runner : {};
  const permissions = isRecord(runner.permissions) ? runner.permissions : {};
  return wrap({
    ...template,
    runner: {
      ...runner,
      permissions: {
        ...permissions,
        default: policy,
      },
    },
  });
}

/** The stored default policy from `runner.permissions.default`, or null when unset/invalid. */
export function readRunnerPermission(parameters) {
  if (!isRecord(parameters)) return null;
  const runner = locateTemplate(parameters).template.runner;
  if (!isRecord(runner) || !isRecord(runner.permissions)) return null;
  const stored = runner.permissions.default;
  return isPermissionPolicy(stored) ? stored : null;
}

/* ==========================================================================
   2. Harness Built-In Permission Rules & Runner Effective-Permission Compiler
      Exact port of `piPermissions.ts`, `toolPermission.ts`, and `permission-plan.ts`
   ========================================================================== */

export const PI_BUILTIN_RULE_NAMES = [
  'Read',
  'Bash',
  'Edit',
  'Write',
  'Grep',
  'Find',
  'Ls',
];

export const PI_BUILTIN_TOOL_IDENTITY = {
  read: { ruleName: 'Read', readOnly: true },
  bash: { ruleName: 'Bash', readOnly: false },
  edit: { ruleName: 'Edit', readOnly: false },
  write: { ruleName: 'Write', readOnly: false },
  grep: { ruleName: 'Grep', readOnly: true },
  find: { ruleName: 'Find', readOnly: true },
  ls: { ruleName: 'Ls', readOnly: true },
};

const PI_BUILTIN_CANONICAL_MAP = new Map(
  Object.entries(PI_BUILTIN_TOOL_IDENTITY).flatMap(([toolName, identity]) => [
    [toolName.toLowerCase(), { toolName, ...identity }],
    [identity.ruleName.toLowerCase(), { toolName, ...identity }],
  ])
);

export function piBuiltinIdentity(toolName) {
  if (typeof toolName !== 'string' || !toolName.trim()) return undefined;
  return PI_BUILTIN_CANONICAL_MAP.get(toolName.trim().toLowerCase());
}

function readStringList(source, key) {
  if (!isRecord(source)) return [];
  const raw = source[key];
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry) => typeof entry === 'string');
}

export function readPiPermissionRules(value) {
  const source = isRecord(value) ? value : {};
  return {
    allow: readStringList(source, 'allow'),
    ask: readStringList(source, 'ask'),
    deny: readStringList(source, 'deny'),
  };
}

export function writePiPermissionRules(value, list, rules) {
  const base = isRecord(value) ? value : {};
  const current = readPiPermissionRules(base);
  const cleanRules = Array.isArray(rules)
    ? rules.map((r) => String(r).trim()).filter(Boolean)
    : [];
  return {
    ...base,
    allow: current.allow,
    ask: current.ask,
    deny: current.deny,
    [list]: cleanRules,
  };
}

/**
 * Compile authored `harness.permissions` (`{ allow, ask, deny }`) into runner wire rules,
 * excluding `mcp__` patterns (which are governed per-MCP-server).
 */
export function wireAuthorPermissionRules(harnessPermissions) {
  const parsed = readPiPermissionRules(harnessPermissions);
  const rules = [];
  for (const permission of ['deny', 'ask', 'allow']) {
    for (const pattern of parsed[permission]) {
      if (pattern.startsWith('mcp__')) continue;
      rules.push({ pattern, permission });
    }
  }
  return rules;
}

const RULE_RANK = {
  allow: 0,
  ask: 1,
  deny: 2,
};

function parsePrefixPattern(pattern) {
  if (typeof pattern !== 'string') return undefined;
  const open = pattern.indexOf('(');
  if (open <= 0 || !pattern.endsWith(':*)')) return undefined;
  return {
    toolName: pattern.slice(0, open),
    prefix: pattern.slice(open + 1, -3),
  };
}

function toolNamesMatch(ruleToolName, gateToolName) {
  const ruleIdentity = piBuiltinIdentity(ruleToolName);
  const gateIdentity = piBuiltinIdentity(gateToolName);
  if (ruleIdentity && gateIdentity) {
    return ruleIdentity.toolName === gateIdentity.toolName;
  }
  return ruleToolName === gateToolName;
}

function firstStringArgument(args) {
  if (typeof args === 'string') return args;
  if (Array.isArray(args)) {
    return args.find((v) => typeof v === 'string');
  }
  if (!isRecord(args)) return undefined;
  return Object.values(args).find((v) => typeof v === 'string');
}

function ruleMatches(gate, pattern) {
  if (!gate?.toolName) return false;
  const prefixPattern = parsePrefixPattern(pattern);
  const ruleToolName = prefixPattern ? prefixPattern.toolName : pattern;
  if (!toolNamesMatch(ruleToolName, gate.toolName)) return false;
  if (!prefixPattern) return true;
  const firstArg = firstStringArgument(gate.args);
  return typeof firstArg === 'string' && firstArg.startsWith(prefixPattern.prefix);
}

/**
 * Exact port of Agenta runner's `effectivePermission(gate, plan)` (`permission-plan.ts`).
 */
export function effectivePermission(gate, plan) {
  if (gate?.specPermission) return gate.specPermission;
  if (gate?.serverPermission) return gate.serverPermission;

  const rules = Array.isArray(plan?.rules) ? plan.rules : [];
  let bestRulePermission;
  for (const rule of rules) {
    if (!ruleMatches(gate, rule.pattern)) continue;
    if (
      bestRulePermission === undefined ||
      RULE_RANK[rule.permission] > RULE_RANK[bestRulePermission]
    ) {
      bestRulePermission = rule.permission;
    }
  }
  if (bestRulePermission !== undefined) return bestRulePermission;

  const mode = isPermissionPolicy(plan?.default) ? plan.default : DEFAULT_PERMISSION_POLICY;
  if (mode === 'allow_reads') {
    const builtin = gate?.toolName ? piBuiltinIdentity(gate.toolName) : undefined;
    const isRead = gate?.readOnlyHint === true || builtin?.readOnly === true;
    return isRead ? 'allow' : 'ask';
  }
  return mode;
}

/* ==========================================================================
   3. PermissionGlyph & PermissionPolicySelect (80degrees Native UI)
      Exact functional port of:
      - `SchemaControls/agentTemplate/PermissionGlyph.tsx`
      - `SchemaControls/agentTemplate/PermissionPolicySelect.tsx`
   ========================================================================== */

const BellGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M221.8,175.94C216.25,166.38,208,139.33,208,104a80,80,0,1,0-160,0c0,35.34-8.26,62.38-13.81,71.94A16,16,0,0,0,48,200H88.81a40,40,0,0,0,78.38,0H208a16,16,0,0,0,13.8-24.06ZM128,216a24,24,0,0,1-22.62-16h45.24A24,24,0,0,1,128,216ZM48,184c7.7-13.24,16-43.92,16-80a64,64,0,1,1,128,0c0,36.05,8.28,66.73,16,80Z" />
  </svg>
);

const PencilLineGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M227.32,73.37,182.63,28.69a16,16,0,0,0-22.63,0L36.69,152A15.86,15.86,0,0,0,32,163.31V208a16,16,0,0,0,16,16H216a8,8,0,0,0,0-16H115.32l112-112A16,16,0,0,0,227.32,73.37ZM92.69,208H48V163.31l88-88L180.69,120ZM192,108.69,147.32,64l24-24L216,84.69Z" />
  </svg>
);

const CheckCircleGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M173.66,98.34a8,8,0,0,1,0,11.32l-56,56a8,8,0,0,1-11.32,0l-24-24a8,8,0,0,1,11.32-11.32L112,148.69l50.34-50.35A8,8,0,0,1,173.66,98.34ZM232,128A104,104,0,1,1,128,24,104.11,104.11,0,0,1,232,128Zm-16,0a88,88,0,1,0-88,88A88.1,88.1,0,0,0,216,128Z" />
  </svg>
);

const ProhibitGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm88,104a87.56,87.56,0,0,1-20.41,56.28L71.72,60.41A88,88,0,0,1,216,128ZM40,128A87.56,87.56,0,0,1,60.41,71.72L184.28,195.59A88,88,0,0,1,40,128Z" />
  </svg>
);

const RobotGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M200,48H136V16a8,8,0,0,0-16,0V48H56A32,32,0,0,0,24,80V192a32,32,0,0,0,32,32H200a32,32,0,0,0,32-32V80A32,32,0,0,0,200,48Zm16,144a16,16,0,0,1-16,16H56a16,16,0,0,1-16-16V80A16,16,0,0,1,56,64H200a16,16,0,0,1,16,16Z" />
  </svg>
);

const SlidersGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M40,88H73a32,32,0,0,0,62,0h81a8,8,0,0,0,0-16H135a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16Zm64-24A16,16,0,1,1,88,80,16,16,0,0,1,104,64ZM216,168H199a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16h97a32,32,0,0,0,62,0h17a8,8,0,0,0,0-16Zm-48,24a16,16,0,1,1,16-16A16,16,0,0,1,168,192Z" />
  </svg>
);

const CheckMarkIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z" />
  </svg>
);

const CaretDownSmall = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M213.66,101.66l-80,80a8,8,0,0,1-11.32,0l-80-80A8,8,0,0,1,53.66,90.34L128,164.69l74.34-74.35a8,8,0,0,1,11.32,11.32Z" />
  </svg>
);

export function PolicyGlyph({ value, size = 13 }) {
  let Glyph = CheckCircleGlyph;
  if (value === 'always_ask' || value === 'ask') Glyph = BellGlyph;
  else if (value === 'ask_writes' || value === 'allow_reads') Glyph = PencilLineGlyph;
  else if (value === 'inherit' || value === 'follow_agent') Glyph = RobotGlyph;
  else if (value === 'allow_all' || value === 'allow') Glyph = CheckCircleGlyph;
  else if (value === 'deny_all' || value === 'deny') Glyph = ProhibitGlyph;
  else if (value === 'custom') Glyph = SlidersGlyph;

  return (
    <span
      className={`ag-perm-glyph ${value === 'custom' ? 'ag-perm-glyph--custom' : ''}`}
    >
      <Glyph size={size} />
    </span>
  );
}

/**
 * PermissionPolicySelect — Agenta's two-line dropdown select (`optionLabelProp="title"`).
 * Shows only the bare `title` in the closed trigger button, and renders `title` + `help`
 * sub-line + checkmark in the open dropdown menu.
 */
export function PermissionPolicySelect({
  value,
  onChange,
  options = PERMISSION_POLICY_OPTIONS,
  disabled = false,
  ariaLabel = 'Policy',
  triggerTitle,
  size = 'default',
  align = 'start',
}) {
  const [open, setOpen] = useState(false);
  const [flipUp, setFlipUp] = useState(false);
  const containerRef = useRef(null);
  const normalizedOptions = useMemo(
    () =>
      options.map((opt) => ({
        ...opt,
        title: opt.title || opt.label || opt.value,
      })),
    [options]
  );

  const selected =
    normalizedOptions.find((opt) => opt.value === value) ||
    normalizedOptions.find((opt) => opt.value === DEFAULT_PERMISSION_POLICY) ||
    normalizedOptions[0];

  useEffect(() => {
    if (!open) return;
    const handleOutsideClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleSelect = useCallback(
    (opt) => {
      if (opt.disabled || disabled) return;
      onChange?.(opt.value);
      setOpen(false);
    },
    [onChange, disabled]
  );

  const isDeny = value === 'deny' || value === 'deny_all';

  return (
    <div
      ref={containerRef}
      className={`ag-perm-select ${size === 'sm' ? 'ag-perm-select--sm' : ''} ${
        open ? 'is-open' : ''
      } ${disabled ? 'is-disabled' : ''}`}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        className={`ag-perm-select__trigger ${open ? 'is-open' : ''} ${
          isDeny ? 'is-deny' : ''
        }`}
        onClick={() => {
          if (disabled) return;
          setOpen((v) => {
            const next = !v;
            if (next && containerRef.current && typeof window !== 'undefined') {
              const rect = containerRef.current.getBoundingClientRect();
              const spaceBelow = window.innerHeight - rect.bottom;
              setFlipUp(spaceBelow < 230 && rect.top > 240);
            }
            return next;
          });
        }}
      >
        <span className="ag-perm-select__trigger-content">
          {selected?.icon ? (
            <span className="ag-perm-select__trigger-icon">{selected.icon}</span>
          ) : null}
          <span className="ag-perm-select__trigger-text">
            {triggerTitle ?? selected?.title}
          </span>
        </span>
        <span className={`ag-perm-select__trigger-caret ${open ? 'is-open' : ''}`}>
          <CaretDownSmall size={13} />
        </span>
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className={`ag-perm-select__menu ${
            align === 'end' ? 'ag-perm-select__menu--end' : ''
          } ${flipUp ? 'ag-perm-select__menu--up' : ''}`}
        >
          {normalizedOptions.map((option) => {
            const isChecked = option.value === selected?.value;
            return (
              <div key={option.value} className="ag-perm-select__option-wrap">
                {option.separatorBefore && <div className="ag-perm-select__separator" />}
                <button
                  type="button"
                  role="option"
                  aria-selected={isChecked}
                  disabled={option.disabled}
                  className={`ag-perm-select__option ${isChecked ? 'is-selected' : ''} ${
                    option.disabled ? 'is-disabled' : ''
                  }`}
                  onClick={() => handleSelect(option)}
                >
                  <span className="ag-perm-select__option-main">
                    {option.icon ? (
                      <span className="ag-perm-select__option-icon">{option.icon}</span>
                    ) : null}
                    <span className="ag-perm-select__option-copy">
                      <span className="ag-perm-select__option-title">{option.title}</span>
                      {option.help ? (
                        <span className="ag-perm-select__option-help">{option.help}</span>
                      ) : null}
                    </span>
                  </span>
                  <span
                    className={`ag-perm-select__option-check ${
                      isChecked ? 'is-visible' : ''
                    }`}
                  >
                    <CheckMarkIcon size={13} />
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ==========================================================================
   4. AgentaPermissionsSection (`useModelHarness.tsx` permissionsBody port)
   ========================================================================== */

export function AgentaPermissionsSection({
  permissionPolicy,
  runner,
  schema,
  disabled = false,
  onChangePolicy,
  workspaceTools = null,
  workspaceToolsCatalog = null,
  onChangeWorkspaceTools = null,
}) {
  const [showCapabilities, setShowCapabilities] = useState(false);
  const runnerPermissionSchema = useMemo(
    () => permissionPolicySchema(schema),
    [schema]
  );

  const runnerPermissionOptions = useMemo(
    () =>
      permissionPolicyOptionsForEnum(runnerPermissionSchema?.enum).map((option) => ({
        value: option.value,
        title: option.label,
        help: option.help,
      })),
    [runnerPermissionSchema]
  );

  const storedRunnerDefault = isRecord(runner?.permissions)
    ? runner.permissions.default
    : undefined;

  const currentRunnerPermission = isPermissionPolicy(permissionPolicy)
    ? permissionPolicy
    : isPermissionPolicy(storedRunnerDefault)
    ? storedRunnerDefault
    : DEFAULT_PERMISSION_POLICY;

  const handleSelectPolicy = useCallback(
    (nextPolicy) => {
      if (!isPermissionPolicy(nextPolicy)) return;
      const baseRunner = isRecord(runner) ? runner : {};
      const basePerms = isRecord(baseRunner.permissions) ? baseRunner.permissions : {};
      const nextRunner = {
        ...baseRunner,
        permissions: {
          ...basePerms,
          default: nextPolicy,
        },
      };
      onChangePolicy?.(nextPolicy, nextRunner);
    },
    [runner, onChangePolicy]
  );

  const toggleableCatalog = useMemo(() => {
    if (!Array.isArray(workspaceToolsCatalog)) return [];
    return workspaceToolsCatalog.filter(
      (item) => item && !item.alwaysOn && item.id !== 'blackboard'
    );
  }, [workspaceToolsCatalog]);

  const enabledSet = useMemo(
    () => new Set(['blackboard', ...(Array.isArray(workspaceTools) ? workspaceTools : [])]),
    [workspaceTools]
  );

  const activeToggleCount = useMemo(
    () => toggleableCatalog.filter((item) => enabledSet.has(item.id)).length,
    [toggleableCatalog, enabledSet]
  );

  const handleToggleCapability = useCallback(
    (toolId) => {
      if (disabled || typeof onChangeWorkspaceTools !== 'function') return;
      const nextSet = new Set(enabledSet);
      if (nextSet.has(toolId)) nextSet.delete(toolId);
      else nextSet.add(toolId);
      nextSet.add('blackboard');
      const fullCatalog = Array.isArray(workspaceToolsCatalog) ? workspaceToolsCatalog : [];
      const orderedNext = fullCatalog
        .map((item) => item.id)
        .filter((id) => nextSet.has(id));
      if (!orderedNext.includes('blackboard')) orderedNext.unshift('blackboard');
      onChangeWorkspaceTools(orderedNext);
    },
    [disabled, enabledSet, workspaceToolsCatalog, onChangeWorkspaceTools]
  );

  return (
    <div className="ag-perm-body">
      <PermissionPolicySelect
        value={currentRunnerPermission}
        onChange={handleSelectPolicy}
        options={runnerPermissionOptions}
        disabled={disabled}
        ariaLabel="Policy"
      />

      {toggleableCatalog.length > 0 && typeof onChangeWorkspaceTools === 'function' ? (
        <div className="ag-perm-caps">
          <button
            type="button"
            className="ag-perm-caps__toggle"
            onClick={() => setShowCapabilities((v) => !v)}
            aria-expanded={showCapabilities}
          >
            <span className="ag-perm-caps__toggle-label">Built-in capabilities</span>
            <span className="ag-perm-caps__toggle-right">
              <span className="ag-perm-caps__toggle-count">
                {activeToggleCount} enabled
              </span>
              <span className={`ag-perm-caps__caret ${showCapabilities ? 'is-open' : ''}`}>
                <CaretDownSmall size={11} />
              </span>
            </span>
          </button>

          {showCapabilities ? (
            <div className="ag-perm-caps__list">
              {toggleableCatalog.map((item) => {
                const isOn = enabledSet.has(item.id);
                return (
                  <div key={item.id} className="ag-perm-caps__row">
                    <span className="ag-perm-caps__label">{item.label}</span>
                    <button
                      type="button"
                      role="switch"
                      disabled={disabled}
                      aria-checked={isOn}
                      aria-label={`Toggle ${item.label}`}
                      className={`ag-ws-tool-switch ${isOn ? 'is-on' : ''}`}
                      onClick={() => handleToggleCapability(item.id)}
                    >
                      <span className="ag-ws-tool-switch__thumb" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default AgentaPermissionsSection;
