/**
 * Agenta Tool Display, Verb Conjugation, Reference Skin & Approval Describer Engine.
 */

import { normalizeChatFilePath } from './agenta-chat-links';

const SANDBOX_ROOT_RE =
  /(?:\/var\/lib|\/home\/sandbox|\/tmp)\/agenta[\w-]*\/(?:mounts\/)?(?:(?=[\w-]*\d)[\w-]{8,}\/)*/g;
const LEADING_CD_RE = /^cd\s+\S+\s*&&\s*/;

export const CLIENT_TOOL_NAMES = new Set([
  'request_input',
  'request_connection',
  'request_secret',
  'ask_user',
  'ask',
]);

export const HOUSEKEEPING_TOOLS = new Set(['rename_session', 'rename_agent']);

const BUILTIN_DISPLAY = {
  read: {
    icon: 'file',
    active: (target) => (target ? `Reading ${target}` : 'Reading file'),
    done: (target) => (target ? `Read ${target}` : 'Read file'),
    extractFile: true,
  },
  read_file: {
    icon: 'file',
    active: (target) => (target ? `Reading ${target}` : 'Reading file'),
    done: (target) => (target ? `Read ${target}` : 'Read file'),
    extractFile: true,
  },
  write: {
    icon: 'file',
    active: (target) => (target ? `Writing ${target}` : 'Writing file'),
    done: (target) => (target ? `Wrote ${target}` : 'Wrote file'),
    extractFile: true,
    writesFile: true,
  },
  write_file: {
    icon: 'file',
    active: (target) => (target ? `Writing ${target}` : 'Writing file'),
    done: (target) => (target ? `Wrote ${target}` : 'Wrote file'),
    extractFile: true,
    writesFile: true,
  },
  create_file: {
    icon: 'file',
    active: (target) => (target ? `Creating ${target}` : 'Creating file'),
    done: (target) => (target ? `Created ${target}` : 'Created file'),
    extractFile: true,
    writesFile: true,
  },
  save_file: {
    icon: 'file',
    active: (target) => (target ? `Saving ${target}` : 'Saving file'),
    done: (target) => (target ? `Saved ${target}` : 'Saved file'),
    extractFile: true,
    writesFile: true,
  },
  put_file: {
    icon: 'file',
    active: (target) => (target ? `Writing ${target}` : 'Writing file'),
    done: (target) => (target ? `Wrote ${target}` : 'Wrote file'),
    extractFile: true,
    writesFile: true,
  },
  edit: {
    icon: 'file',
    active: (target) => (target ? `Editing ${target}` : 'Editing file'),
    done: (target) => (target ? `Edited ${target}` : 'Edited file'),
    extractFile: true,
    writesFile: true,
  },
  edit_file: {
    icon: 'file',
    active: (target) => (target ? `Editing ${target}` : 'Editing file'),
    done: (target) => (target ? `Edited ${target}` : 'Edited file'),
    extractFile: true,
    writesFile: true,
  },
  multiedit: {
    icon: 'file',
    active: (target) => (target ? `Editing ${target}` : 'Editing file'),
    done: (target) => (target ? `Edited ${target}` : 'Edited file'),
    extractFile: true,
    writesFile: true,
  },
  multi_edit: {
    icon: 'file',
    active: (target) => (target ? `Editing ${target}` : 'Editing file'),
    done: (target) => (target ? `Edited ${target}` : 'Edited file'),
    extractFile: true,
    writesFile: true,
  },
  str_replace: {
    icon: 'file',
    active: (target) => (target ? `Editing ${target}` : 'Editing file'),
    done: (target) => (target ? `Edited ${target}` : 'Edited file'),
    extractFile: true,
    writesFile: true,
  },
  str_replace_editor: {
    icon: 'file',
    active: (target) => (target ? `Editing ${target}` : 'Editing file'),
    done: (target) => (target ? `Edited ${target}` : 'Edited file'),
    extractFile: true,
    writesFile: true,
  },
  apply_patch: {
    icon: 'file',
    active: (target) => (target ? `Patching ${target}` : 'Patching file'),
    done: (target) => (target ? `Patched ${target}` : 'Patched file'),
    extractFile: true,
    writesFile: true,
  },
  search_replace: {
    icon: 'file',
    active: (target) => (target ? `Editing ${target}` : 'Editing file'),
    done: (target) => (target ? `Edited ${target}` : 'Edited file'),
    extractFile: true,
    writesFile: true,
  },
  bash: {
    icon: 'shell',
    active: (cmd) => (cmd ? `Running \`${cmd}\`` : 'Running command'),
    done: (cmd) => (cmd ? `Ran \`${cmd}\`` : 'Ran command'),
    extractCommand: true,
  },
  grep: {
    icon: 'search',
    active: (q) => (q ? `Searching for "${q}"` : 'Searching files'),
    done: (q) => (q ? `Searched for "${q}"` : 'Searched files'),
  },
  glob: {
    icon: 'search',
    active: (p) => (p ? `Listing ${p}` : 'Listing files'),
    done: (p) => (p ? `Listed ${p}` : 'Listed files'),
  },
  find: {
    icon: 'search',
    active: (p) => (p ? `Finding files in ${p}` : 'Finding files'),
    done: (p) => (p ? `Found files in ${p}` : 'Found files'),
  },
  ls: {
    icon: 'search',
    active: (p) => (p ? `Listing ${p}` : 'Listing directory'),
    done: (p) => (p ? `Listed ${p}` : 'Listed directory'),
  },
  web_search: {
    icon: 'search',
    active: (q) => (q ? `Searching web for "${q}"` : 'Searching the web'),
    done: (q) => (q ? `Searched web for "${q}"` : 'Searched the web'),
  },
  web_fetch: {
    icon: 'search',
    active: (u) => (u ? `Fetching ${u}` : 'Fetching web page'),
    done: (u) => (u ? `Fetched ${u}` : 'Fetched web page'),
  },
  get_current_session: {
    icon: 'platform',
    active: () => 'Reading session context',
    done: () => 'Read session context',
  },
  read_config: {
    icon: 'platform',
    active: () => 'Reading agent configuration',
    done: () => 'Read agent configuration',
  },
  commit_revision: {
    icon: 'platform',
    active: () => 'Saving new agent version',
    done: () => 'Saved new agent version',
  },
  search_skills: {
    icon: 'platform',
    active: (q) => (q ? `Searching skills for "${q}"` : 'Searching skills'),
    done: (q) => (q ? `Searched skills for "${q}"` : 'Searched skills'),
  },
  check_skill_updates: {
    icon: 'platform',
    active: () => 'Checking skill updates',
    done: () => 'Checked skill updates',
  },
  apply_skill_update: {
    icon: 'platform',
    active: () => 'Applying skill update',
    done: () => 'Applied skill update',
  },
  create_skill: {
    icon: 'platform',
    active: (n) => (n ? `Creating skill ${n}` : 'Creating skill'),
    done: (n) => (n ? `Created skill ${n}` : 'Created skill'),
  },
  update_skill: {
    icon: 'platform',
    active: (n) => (n ? `Updating skill ${n}` : 'Updating skill'),
    done: (n) => (n ? `Updated skill ${n}` : 'Updated skill'),
  },
  discover_integrations: {
    icon: 'gateway',
    active: (q) => (q ? `Searching integrations for "${q}"` : 'Discovering integrations'),
    done: (q) => (q ? `Searched integrations for "${q}"` : 'Discovered integrations'),
  },
  discover_tools: {
    icon: 'gateway',
    active: (q) => (q ? `Discovering ${q} tools` : 'Discovering tools'),
    done: (q) => (q ? `Discovered ${q} tools` : 'Discovered tools'),
  },
  search_tools: {
    icon: 'gateway',
    active: (q) => (q ? `Searching tools for "${q}"` : 'Searching tools'),
    done: (q) => (q ? `Searched tools for "${q}"` : 'Searched tools'),
  },
  call_tool: {
    icon: 'gateway',
    active: (q) => (q ? `Calling ${q}` : 'Calling integration tool'),
    done: (q) => (q ? `Called ${q}` : 'Called integration tool'),
  },
  run_tool: {
    icon: 'gateway',
    active: (q) => (q ? `Running ${q}` : 'Running integration tool'),
    done: (q) => (q ? `Ran ${q}` : 'Ran integration tool'),
  },
  create_schedule: {
    icon: 'platform',
    active: (n) => (n ? `Creating schedule "${n}"` : 'Creating schedule'),
    done: (n) => (n ? `Created schedule "${n}"` : 'Created schedule'),
  },
  update_schedule: {
    icon: 'platform',
    active: () => 'Updating schedule',
    done: () => 'Updated schedule',
  },
  delete_schedule: {
    icon: 'platform',
    active: () => 'Deleting schedule',
    done: () => 'Deleted schedule',
  },
  remove_schedule: {
    icon: 'platform',
    active: () => 'Removing schedule',
    done: () => 'Removed schedule',
  },
  list_schedules: {
    icon: 'platform',
    active: () => 'Checking schedules',
    done: () => 'Checked schedules',
  },
  discover_triggers: {
    icon: 'platform',
    active: () => 'Discovering event triggers',
    done: () => 'Discovered event triggers',
  },
  list_subscriptions: {
    icon: 'platform',
    active: () => 'Listing triggers',
    done: () => 'Listed triggers',
  },
  create_subscription: {
    icon: 'platform',
    active: () => 'Creating trigger subscription',
    done: () => 'Created trigger subscription',
  },
  delete_subscription: {
    icon: 'platform',
    active: () => 'Deleting trigger',
    done: () => 'Deleted trigger',
  },
  remove_subscription: {
    icon: 'platform',
    active: () => 'Removing trigger',
    done: () => 'Removed trigger',
  },
  list_deliveries: {
    icon: 'platform',
    active: () => 'Checking trigger run history',
    done: () => 'Checked trigger run history',
  },
  create_app: {
    icon: 'agent',
    active: (n) => (n ? `Creating app "${n}"` : 'Creating app'),
    done: (n) => (n ? `Created app "${n}"` : 'Created app'),
  },
  request_input: {
    icon: 'client',
    active: () => 'Asking a question',
    done: () => 'Answered question',
  },
  request_connection: {
    icon: 'gateway',
    active: (i) => (i ? `Requesting ${i} connection` : 'Requesting connection'),
    done: (i) => (i ? `Connected ${i}` : 'Connection settled'),
  },
  request_secret: {
    icon: 'secret',
    active: (s) => (s ? `Requesting secret ${s}` : 'Requesting secret'),
    done: (s) => (s ? `Provided secret ${s}` : 'Secret settled'),
  },
};

function isObj(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function clampText(str, max = 52) {
  const clean = String(str || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function canonicalToolName(raw = '') {
  return String(raw || '')
    .replace(/^tool-/, '')
    .replace(/^(?:mcp__agenta[-_]tools__|mcp\.agenta[-_]tools\.|__ag__)/i, '')
    .trim();
}

export function extractFilePathFromInput(input) {
  if (!isObj(input)) return null;
  const candidate =
    input.path ||
    input.file_path ||
    input.filePath ||
    input.notebook_path ||
    input.filename ||
    input.target_file;
  if (typeof candidate === 'string' && candidate.trim()) {
    const first = candidate.split(';')[0].split(':')[0].trim();
    if (!first) return null;
    return normalizeChatFilePath(first) || null;
  }
  if (typeof input.input === 'string' && input.input.includes('[')) {
    const match = input.input.match(/\[([^#\]\r\n]+)(?:#[0-9a-fA-F]+)?\]/);
    if (match?.[1]) {
      const raw = match[1].trim();
      return normalizeChatFilePath(raw) || null;
    }
  }
  return null;
}

function basenameOf(filePath) {
  if (!filePath) return '';
  const parts = String(filePath).split('/').filter(Boolean);
  const last = parts[parts.length - 1] || filePath;
  if (last.toLowerCase() === 'skill.md' && parts.length >= 2) {
    return `${parts[parts.length - 2]}/${last}`;
  }
  return last;
}

function shortShellCommand(rawCommand) {
  if (typeof rawCommand !== 'string') return '';
  const unwrapped = rawCommand
    .replace(/^\/bin\/(?:ba)?sh\s+-l?c\s+['"]?/, '')
    .replace(/['"]$/, '')
    .replace(LEADING_CD_RE, '')
    .replace(SANDBOX_ROOT_RE, '')
    .trim();

  const bbMatch = unwrapped.match(/\.tools\/bin\/blackboard\s+([a-z-]+)(?:\s+(.*))?/i);
  if (bbMatch) {
    return `blackboard ${bbMatch[1]}`;
  }
  const relMatch = unwrapped.match(/\.tools\/bin\/crbn-release(?:\s+([a-z-]+))?/i);
  if (relMatch) {
    return `crbn-release ${relMatch[1] || 'context'}`;
  }
  const gitMatch = unwrapped.match(/^git(?:\s+--no-pager)?\s+([a-z-]+)(?:\s+(.*))?/i);
  if (gitMatch) {
    const arg = (gitMatch[2] || '').trim().split(/\s+/)[0] || '';
    return clampText(`git ${gitMatch[1]}${arg ? ` ${arg}` : ''}`, 42);
  }

  return clampText(unwrapped, 48);
}

function humanizeIdentifier(raw) {
  return String(raw || '')
    .replace(/[_.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolves full display metadata for any Built-in, Platform, Gateway, MCP, Subagent, or Client tool call.
 */
export function resolveToolDisplay(rawName, input = {}, roster = []) {
  const safeInput = isObj(input) ? input : {};
  const canonical = canonicalToolName(rawName);
  const lower = canonical.toLowerCase();

  // 1. Attached Subagent reference
  const matchedSubagent = Array.isArray(roster)
    ? roster.find(
        (ag) =>
          ag &&
          (ag.id?.toLowerCase() === lower ||
            ag.slug?.toLowerCase() === lower ||
            (ag.slug && lower.startsWith(ag.slug.toLowerCase())))
      )
    : null;

  if (matchedSubagent) {
    return {
      canonicalName: canonical,
      icon: 'agent',
      agentColor: matchedSubagent.color,
      agentInitials: matchedSubagent.initials,
      activeVerb: 'Delegating to',
      doneVerb: 'Delegated to',
      objectText: matchedSubagent.name,
      activeSentence: `Delegating to ${matchedSubagent.name}`,
      doneSentence: `Delegated to ${matchedSubagent.name}`,
      filePath: null,
      writesFile: false,
    };
  }

  // 2. MCP server tools (`mcp__<server>__<tool>`)
  const mcpMatch = canonical.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/i);
  if (mcpMatch) {
    const serverLabel = humanizeIdentifier(mcpMatch[1]);
    const actionLabel = humanizeIdentifier(mcpMatch[2]);
    return {
      canonicalName: canonical,
      icon: 'mcp',
      appName: serverLabel,
      activeVerb: `Calling ${serverLabel}`,
      doneVerb: `Called ${serverLabel}`,
      objectText: actionLabel,
      activeSentence: `Calling ${serverLabel} · ${actionLabel}`,
      doneSentence: `Called ${serverLabel} · ${actionLabel}`,
      filePath: null,
      writesFile: false,
    };
  }

  // 3. Gateway integration tools (`tools__<prov>__<integ>__<action>` or `run_tool` / `call_tool` with `{ integration, tool }`)
  const gwMatch = canonical.match(/^tools__[^_]+__([^_]+)__(.+)$/i);
  if (gwMatch) {
    const integName = gwMatch[1].charAt(0).toUpperCase() + gwMatch[1].slice(1);
    const actName =
      typeof safeInput.action === 'string' && safeInput.action
        ? humanizeIdentifier(safeInput.action.toLowerCase())
        : humanizeIdentifier(gwMatch[2].toLowerCase());
    return {
      canonicalName: canonical,
      icon: 'gateway',
      appName: integName,
      activeVerb: `Running ${integName}`,
      doneVerb: `Ran ${integName}`,
      objectText: actName,
      activeSentence: `Running ${integName} · ${actName}`,
      doneSentence: `Ran ${integName} · ${actName}`,
      filePath: null,
      writesFile: false,
    };
  }

  if (
    (lower === 'run_tool' || lower === 'call_tool') &&
    typeof safeInput.integration === 'string' &&
    safeInput.integration
  ) {
    const integName =
      safeInput.integration.charAt(0).toUpperCase() + safeInput.integration.slice(1);
    const rawAction = safeInput.tool || safeInput.action || '';
    const actName = rawAction ? humanizeIdentifier(String(rawAction).toLowerCase()) : '';
    const targetLabel = actName ? `${integName} · ${actName}` : integName;
    return {
      canonicalName: lower,
      icon: 'gateway',
      appName: integName,
      activeVerb: `Running ${integName}`,
      doneVerb: `Ran ${integName}`,
      objectText: actName || integName,
      activeSentence: `Running ${targetLabel}`,
      doneSentence: `Ran ${targetLabel}`,
      filePath: null,
      writesFile: false,
    };
  }

  // 4. Built-in & Platform Catalog
  const builtin = BUILTIN_DISPLAY[lower];
  if (builtin) {
    const filePath = builtin.extractFile ? extractFilePathFromInput(safeInput) : null;
    const fileShort = filePath ? basenameOf(filePath) : '';
    const cmdShort = builtin.extractCommand
      ? shortShellCommand(safeInput.command || safeInput.cmd || '')
      : '';
    const detailArg =
      fileShort ||
      cmdShort ||
      (typeof safeInput.integration === 'string' ? safeInput.integration : '') ||
      (typeof safeInput.action === 'string' ? safeInput.action : '') ||
      (typeof safeInput.name === 'string' ? safeInput.name : '') ||
      (typeof safeInput.pattern === 'string' ? clampText(safeInput.pattern, 32) : '') ||
      (typeof safeInput.query === 'string' ? clampText(safeInput.query, 32) : '') ||
      (typeof safeInput.search === 'string' ? clampText(safeInput.search, 32) : '') ||
      (typeof safeInput.url === 'string' ? clampText(safeInput.url, 38) : '');

    return {
      canonicalName: lower,
      icon: builtin.icon,
      activeSentence: builtin.active(detailArg),
      doneSentence: builtin.done(detailArg),
      objectText: fileShort || cmdShort || detailArg || null,
      detail:
        typeof safeInput.description === 'string'
          ? clampText(safeInput.description, 80)
          : null,
      filePath,
      writesFile: Boolean(builtin.writesFile && filePath),
    };
  }

  // 5. Generic fallback
  const label = humanizeIdentifier(canonical) || 'tool';
  return {
    canonicalName: canonical,
    icon: 'tool',
    activeSentence: `Running ${label}`,
    doneSentence: `Ran ${label}`,
    objectText: label,
    filePath: null,
    writesFile: false,
  };
}

/**
 * Formats plain-English approval ask & collapsible parameter preview (`ApprovalCard` parity).
 */
export function describeApproval(approval, roster = []) {
  const rawName = approval?.toolName || 'tool';
  const input = isObj(approval?.input) ? approval.input : {};
  const display = resolveToolDisplay(rawName, input, roster);
  const canonical = display.canonicalName;

  let eyebrow = 'Tool permission';
  let sentence = `Allow ${display.activeSentence.charAt(0).toLowerCase()}${display.activeSentence.slice(1)}?`;

  if (canonical === 'bash') {
    eyebrow = 'Shell command';
    const cmd = typeof input.command === 'string' ? clampText(input.command, 72) : '';
    sentence = cmd ? `Allow running \`${cmd}\`?` : 'Allow running this shell command?';
  } else if (canonical === 'write' || canonical === 'edit') {
    eyebrow = 'Workspace file write';
    const fp = extractFilePathFromInput(input);
    sentence = fp ? `Allow modifying ${fp}?` : 'Allow modifying workspace files?';
  } else if (canonical === 'commit_revision') {
    eyebrow = 'Agent configuration';
    sentence = 'Allow saving changes to this agent’s configuration?';
  } else if (display.icon === 'gateway') {
    eyebrow = display.appName ? `${display.appName} integration` : 'Integration action';
  } else if (display.icon === 'mcp') {
    eyebrow = display.appName ? `${display.appName} MCP` : 'MCP server tool';
  }

  const items = [];
  for (const [k, v] of Object.entries(input)) {
    if (v === null || v === undefined || v === '') continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      items.push({
        label: k,
        value: clampText(String(v), 180),
      });
    }
  }

  return {
    eyebrow,
    sentence,
    toolName: canonical,
    rawToolName: rawName,
    items,
  };
}

export function describeBatchApprovals(approvals = [], roster = []) {
  return approvals.map((a) => {
    const desc = describeApproval(a, roster);
    return {
      approvalId: a.approvalId,
      label: desc.eyebrow,
      value: desc.sentence,
    };
  });
}

export function formatToolPayloadValue(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        return value;
      }
    }
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
