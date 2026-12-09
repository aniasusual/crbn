import React, { useEffect, useRef } from 'react';
import './EngineeringComposerAutocomplete.css';

export const DEFAULT_ENGINEERING_COMMANDS = [
  {
    name: 'model',
    aliases: ['models', 'switch'],
    description: 'Switch active model or open the Models Studio',
    hint: '[provider/model]',
    source: 'studio',
  },
  {
    name: 'plan',
    description: 'Switch to read-only Plan mode (or plan a prompt directly)',
    hint: '[prompt]',
    source: 'studio',
  },
  {
    name: 'build',
    aliases: ['code'],
    description: 'Switch to Build mode with full file write & tool access',
    source: 'studio',
  },
  {
    name: 'deploy',
    aliases: ['redeploy', 'domain'],
    description: 'Deploy frontend, backend, database, or connect a custom domain',
    hint: '[redeploy | reconfigure | domain <hostname>]',
    source: 'studio',
  },
  {
    name: 'compact',
    description: 'Summarize and compact conversation context to free tokens',
    hint: '[instructions]',
    source: 'builtin',
  },
  {
    name: 'context',
    description: 'Inspect session context token breakdown and usage',
    source: 'builtin',
  },
  {
    name: 'clear',
    description: 'Clear conversation context and start fresh (with Undo)',
    source: 'studio',
  },
  {
    name: 'new',
    description: 'Create a new conversation session in this project',
    source: 'studio',
  },
  {
    name: 'effort',
    description: 'Set or inspect model reasoning effort level',
    hint: '[off|minimal|low|medium|high|xhigh|max]',
    subcommands: [
      { name: 'low', description: 'Fast, light reasoning' },
      { name: 'medium', description: 'Balanced reasoning speed and depth' },
      { name: 'high', description: 'Deep multi-step reasoning' },
      { name: 'xhigh', description: 'Extended deep reasoning' },
      { name: 'max', description: 'Maximum reasoning budget' },
      { name: 'off', description: 'Disable extended thinking' },
    ],
    source: 'builtin',
  },
  {
    name: 'mcp',
    description: 'Manage MCP servers or open the MCP Studio modal',
    hint: '[list|tools|resources|prompts|test|reauth]',
    subcommands: [
      { name: 'list', description: 'List configured user & project MCP servers' },
      { name: 'tools', description: 'List tools exposed by connected MCP servers' },
      { name: 'resources', description: 'List resources exposed by connected MCP servers' },
      { name: 'prompts', description: 'List MCP prompt templates' },
      { name: 'test', description: 'Test connection to an MCP server', usage: '<name>' },
      { name: 'reauth', description: 'Re-authenticate an OAuth MCP server', usage: '<name>' },
    ],
    source: 'builtin',
  },
  {
    name: 'plugins',
    aliases: ['marketplace', 'plugin'],
    description: 'Open Plugins & Marketplace modal or run plugin commands',
    source: 'studio',
  },
  {
    name: 'skills',
    description: 'List active omp skills loaded in this workspace',
    source: 'builtin',
  },
  {
    name: 'todo',
    description: 'Show active structured task checklist',
    source: 'builtin',
  },
  {
    name: 'jobs',
    description: 'Show running background processes and services',
    source: 'builtin',
  },
  {
    name: 'usage',
    description: 'Inspect token usage and provider rate-limit status',
    source: 'builtin',
  },
  {
    name: 'retry',
    description: 'Retry the previous agent turn',
    source: 'builtin',
  },
  {
    name: 'tree',
    aliases: ['branches'],
    description: 'Open visual Branch & Checkpoint Tree',
    source: 'studio',
  },
  {
    name: 'branch',
    aliases: ['fork'],
    description: 'Switch or create a conversation branch',
    hint: '<branch-name>',
    source: 'studio',
  },
  {
    name: 'push',
    aliases: ['sync', 'github'],
    description: 'Open GitHub Sync & Push modal',
    source: 'studio',
  },
  {
    name: 'sessions',
    description: 'Toggle the left Sessions drawer',
    source: 'studio',
  },
  {
    name: 'name',
    aliases: ['rename'],
    description: 'Rename the active conversation session',
    hint: '<title>',
    source: 'builtin',
  },
  {
    name: 'dirs',
    description: 'Show active workspace directories',
    source: 'builtin',
  },
  {
    name: 'add-dir',
    description: 'Add an additional directory to session workspace scope',
    hint: '<path>',
    source: 'builtin',
  },
];

function subsequenceScore(query, target) {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  if (t === q) return 120;
  if (t.startsWith(q)) return 95;
  const strippedSkill = t.startsWith('skill:') ? t.slice(6) : t;
  if (strippedSkill === q) return 110;
  if (strippedSkill.startsWith(q)) return 88;
  if (t.includes(q)) return 68;

  let qi = 0;
  let gaps = 0;
  let last = -1;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (q[qi] === t[ti]) {
      if (last >= 0 && ti - last > 1) gaps++;
      last = ti;
      qi++;
    }
  }
  if (qi !== q.length) return 0;
  return Math.max(1, 42 - gaps * 4);
}

/**
 * Detect active `/`, `@`, or `^` autocomplete trigger at `cursorIndex`.
 */
export function detectEngineeringTrigger(text, cursorIndex) {
  if (typeof text !== 'string') return null;
  const pos = typeof cursorIndex === 'number' ? cursorIndex : text.length;
  const before = text.slice(0, pos);

  // 1. Check `@"quoted path` before cursor
  const unclosedAtQuote = /(?:^|\s)(@"[^"]*)$/.exec(before);
  if (unclosedAtQuote) {
    const token = unclosedAtQuote[1];
    const start = pos - token.length;
    return {
      type: 'at',
      query: token.slice(2),
      quoted: true,
      start,
      end: pos,
    };
  }

  // 2. Check `@path` token immediately before cursor
  const atMatch = /(?:^|\s)@([^\s"'`]*)$/.exec(before);
  if (atMatch) {
    const rawQuery = atMatch[1];
    const start = pos - rawQuery.length - 1;
    return {
      type: 'at',
      query: rawQuery,
      quoted: false,
      start,
      end: pos,
    };
  }

  // 3. Check `^model` mention token immediately before cursor
  const caretMatch = /(?:^|\s)\^([^\s^]*)$/.exec(before);
  if (caretMatch) {
    const rawQuery = caretMatch[1];
    const start = pos - rawQuery.length - 1;
    return {
      type: 'caret',
      query: rawQuery,
      start,
      end: pos,
    };
  }

  // 4. Check leading `/` slash command (or `/command <subcommand>`)
  const leadingTrimmed = before.trimStart();
  const leadingOffset = before.length - leadingTrimmed.length;
  if (leadingTrimmed.startsWith('/') && !leadingTrimmed.includes('\n')) {
    const withoutSlash = leadingTrimmed.slice(1);
    const spaceIdx = withoutSlash.indexOf(' ');
    if (spaceIdx === -1) {
      return {
        type: 'slash',
        query: withoutSlash,
        subcommandFor: null,
        argQuery: '',
        start: leadingOffset,
        end: pos,
      };
    }
    const cmdName = withoutSlash.slice(0, spaceIdx);
    const argRest = withoutSlash.slice(spaceIdx + 1);
    // Offer subcommand / argument completion only on the first argument token
    if (!argRest.includes(' ')) {
      return {
        type: 'slash_arg',
        commandName: cmdName.toLowerCase(),
        query: argRest,
        start: leadingOffset + 1 + cmdName.length + 1,
        end: pos,
      };
    }
  }

  // 5. Inline `/skill:<query>` mid-sentence
  const inlineSkill = /(?:^|\s)\/(skill:[^\s]*)$/.exec(before);
  if (inlineSkill) {
    const token = inlineSkill[1];
    return {
      type: 'slash',
      query: token,
      subcommandFor: null,
      argQuery: '',
      start: pos - token.length - 1,
      end: pos,
    };
  }

  return null;
}

const SOURCE_BADGE_LABELS = {
  studio: 'Studio',
  builtin: 'omp',
  skill: 'Skill',
  extension: 'Ext',
  custom: 'Cmd',
  mcp_prompt: 'MCP',
  file: 'Prompt',
};

export function buildTriggerSuggestions({
  trigger,
  commands = [],
  atItems = [],
  models = [],
}) {
  if (!trigger) return [];

  if (trigger.type === 'slash') {
    const q = (trigger.query || '').trim();
    const merged = commands.length > 0 ? commands : DEFAULT_ENGINEERING_COMMANDS;
    const scored = [];
    for (const cmd of merged) {
      let best = subsequenceScore(q, cmd.name);
      if (Array.isArray(cmd.aliases)) {
        for (const al of cmd.aliases) {
          best = Math.max(best, subsequenceScore(q, al));
        }
      }
      if (best > 0) {
        // Slightly prioritize core studio & builtin commands over 60+ skills when query is empty
        const boost = !q ? (cmd.source === 'studio' ? 20 : cmd.source === 'builtin' ? 15 : 0) : 0;
        const isSkill = cmd.source === 'skill' || cmd.name.startsWith('skill:');
        scored.push({
          id: `slash:${cmd.name}`,
          kind: isSkill ? 'skill' : 'slash',
          commandName: cmd.name,
          insertText: `/${cmd.name}`,
          label: `/${cmd.name}`,
          hint: cmd.hint || (cmd.aliases?.length ? `(${cmd.aliases.map((a) => `/${a}`).join(', ')})` : ''),
          description: cmd.description || '',
          badge: SOURCE_BADGE_LABELS[cmd.source] || 'omp',
          hasRequiredArgs: Boolean(cmd.hint && cmd.hint.startsWith('<')),
          isSkill,
          subcommands: cmd.subcommands,
          score: best + boost,
        });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
    return scored.slice(0, 40);
  }

  if (trigger.type === 'slash_arg') {
    const merged = commands.length > 0 ? commands : DEFAULT_ENGINEERING_COMMANDS;
    const cmd = merged.find(
      (c) =>
        c.name.toLowerCase() === trigger.commandName ||
        (Array.isArray(c.aliases) && c.aliases.some((a) => a.toLowerCase() === trigger.commandName))
    );
    const q = (trigger.query || '').toLowerCase();

    if (cmd && (cmd.name === 'model' || trigger.commandName === 'models' || trigger.commandName === 'switch')) {
      return models
        .filter((m) => Boolean(m.has_auth || m.installed))
        .map((m) => {
          const id = m.canonical_id || `${m.provider}/${m.id}`;
          const score = Math.max(subsequenceScore(q, id), subsequenceScore(q, m.name || ''));
          return {
            id: `arg-model:${id}`,
            kind: 'model',
            commandName: 'model',
            argValue: id,
            insertText: id,
            label: id,
            hint: m.name || '',
            description: `${m.provider} · Switch active model`,
            badge: 'Model',
            score,
          };
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 25);
    }

    if (cmd && Array.isArray(cmd.subcommands) && cmd.subcommands.length > 0) {
      return cmd.subcommands
        .map((sub) => ({
          id: `sub:${cmd.name}:${sub.name}`,
          kind: 'subcommand',
          commandName: cmd.name,
          argValue: sub.name,
          insertText: sub.name,
          label: sub.name,
          hint: sub.usage || '',
          description: sub.description || '',
          badge: `/${cmd.name}`,
          hasRequiredArgs: Boolean(sub.usage && sub.usage.startsWith('<')),
          score: subsequenceScore(q, sub.name),
        }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score);
    }

    return [];
  }

  if (trigger.type === 'at') {
    return atItems.map((item) => {
      const needsQuotes = trigger.quoted || item.value.includes(' ');
      const formatted = needsQuotes
        ? `@"${item.value}${item.isDirectory ? '' : '"'}`
        : `@${item.value}`;
      return {
        id: `at:${item.value}`,
        kind: item.kind || (item.isDirectory ? 'folder' : 'file'),
        insertText: formatted,
        label: item.label,
        hint: item.description || '',
        description: item.kind === 'uri' || item.kind === 'skill' ? item.description : '',
        badge: item.isDirectory ? 'Folder' : item.kind === 'uri' ? 'URI' : item.kind === 'skill' ? 'Skill' : 'File',
        isDirectory: Boolean(item.isDirectory),
      };
    });
  }

  if (trigger.type === 'caret') {
    const q = (trigger.query || '').toLowerCase();
    return models
      .filter((m) => Boolean(m.has_auth || m.installed))
      .map((m) => {
        const selector = m.canonical_id || `${m.provider}/${m.id}`;
        const score = Math.max(subsequenceScore(q, selector), subsequenceScore(q, m.name || ''));
        return {
          id: `caret:${selector}`,
          kind: 'model',
          insertText: `^${selector}`,
          label: `^${selector}`,
          hint: m.name || '',
          description: 'Tag model for omp subagent delegation',
          badge: 'Model',
          score,
        };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 25);
  }

  return [];
}

function GlyphForKind({ kind }) {
  if (kind === 'folder') {
    return (
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
      </svg>
    );
  }
  if (kind === 'file') {
    return (
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
      </svg>
    );
  }
  if (kind === 'skill') {
    return <span>✦</span>;
  }
  if (kind === 'uri') {
    return <span>@</span>;
  }
  if (kind === 'model') {
    return <span>^</span>;
  }
  return <span>/</span>;
}

export default function EngineeringComposerAutocomplete({
  trigger,
  items,
  selectedIndex,
  onHoverIndex,
  onSelectItem,
}) {
  const listRef = useRef(null);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const activeEl = container.querySelector('[data-ac-active="true"]');
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex, items.length]);

  if (!trigger || !items || items.length === 0) return null;

  const headerTitle =
    trigger.type === 'at'
      ? 'Workspace Files, Folders & URIs (@)'
      : trigger.type === 'caret'
      ? 'Subagent Model Mention (^)'
      : trigger.type === 'slash_arg'
      ? `/${trigger.commandName} Options`
      : 'Slash Commands & Skills (/)';

  return (
    <div className="eng-ac" role="listbox" aria-label={headerTitle}>
      <div className="eng-ac__header">
        <span className="eng-ac__header-title">{headerTitle}</span>
        <span className="eng-ac__header-hints">
          <span><kbd className="eng-ac__kbd">↑↓</kbd> navigate</span>
          <span><kbd className="eng-ac__kbd">Tab</kbd> complete</span>
          <span><kbd className="eng-ac__kbd">↵</kbd> select</span>
        </span>
      </div>

      <div className="eng-ac__list" ref={listRef}>
        {items.map((item, idx) => {
          const active = idx === selectedIndex;
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={active}
              data-ac-active={active ? 'true' : 'false'}
              className={`eng-ac__item ${active ? 'eng-ac__item--active' : ''}`}
              onMouseEnter={() => onHoverIndex?.(idx)}
              onMouseDown={(e) => {
                // Keep focus inside textarea when clicking an autocomplete row
                e.preventDefault();
                onSelectItem?.(item, 'click');
              }}
            >
              <div className="eng-ac__item-left">
                <span className="eng-ac__glyph">
                  <GlyphForKind kind={item.kind} />
                </span>
                <div className="eng-ac__item-main">
                  <div className="eng-ac__title-row">
                    <span className="eng-ac__label">{item.label}</span>
                    {item.hint && <span className="eng-ac__hint">{item.hint}</span>}
                  </div>
                  {item.description && (
                    <div className="eng-ac__desc">{item.description}</div>
                  )}
                </div>
              </div>
              {item.badge && <span className="eng-ac__badge">{item.badge}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
