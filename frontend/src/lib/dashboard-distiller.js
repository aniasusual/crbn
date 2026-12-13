/**
 * Human-first sanitization and distillation utilities for Department Dashboards.
 * Strips raw LLM/system noise (UUIDs, correlation IDs, commit hashes, HTML entities,
 * sidecar manifests, and repetitive boilerplate) while preserving every actionable fact.
 */

const HTML_ENTITY_MAP = {
  '&amp;': '&',
  '&#x27;': "'",
  '&#39;': "'",
  '&apos;': "'",
  '&quot;': '"',
  '&lt;': '<',
  '&gt;': '>',
  '&nbsp;': ' ',
  '&rarr;': '→',
  '&mdash;': '—',
  '&ndash;': '–',
};

const HTML_ENTITY_RE = /&(amp|#x27|#39|apos|quot|lt|gt|nbsp|rarr|mdash|ndash);/gi;

export function decodeHtmlEntities(input) {
  if (typeof input !== 'string' || !input) return '';
  return input.replace(HTML_ENTITY_RE, (match) => {
    const lower = match.toLowerCase();
    return HTML_ENTITY_MAP[lower] ?? match;
  });
}

// Matches UUIDs, correlation tokens, session tokens, and hex task refs
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const CORR_TOKEN_RE = /\b(?:corr|sess|wf|req)_[a-z0-9_-]{6,}\b/gi;
const HASH_REF_RE = /#01[a-z0-9-]{6,}\b/gi;
const BRACKET_BACKLOG_RE = /\[(?:ENG|PRD|GM|SO|CS|FIN)?\s*Backlog[^\]]*\]\s*/gi;

/**
 * Preserves user and domain terminology verbatim without hardcoded acronym/word replacements.
 */
export function simplifyPlainLanguage(rawText) {
  if (typeof rawText !== 'string' || !rawText) return '';
  return rawText;
}

/**
 * Filters out structurally empty/placeholder KPI cards and duplicate Finance header spend cards.
 */
export function isNoiseDashboardKpi(kpi, department = '') {
  if (!kpi || !kpi.label) return true;
  const rawVal = String(kpi.value || '').trim();
  if (!rawVal || /^(?:—|-|n\/a|none|tbd)$/i.test(rawVal)) {
    return true;
  }
  if (department === 'finance' && kpi.id === 'spend-cap') {
    // Finance already renders the dedicated Daily Spend Ledger card above the KPI strip
    return true;
  }
  return false;
}

export function cleanHumanText(raw) {
  if (raw === null || raw === undefined) return '';
  let text = decodeHtmlEntities(String(raw));

  // Remove bracketed backlog tags like "[ENG Backlog #01a21e70-81a1] "
  text = text.replace(BRACKET_BACKLOG_RE, '');

  // Remove parentheticals containing Blackboard/Approval/Task/Commit/CLI refs
  text = text.replace(
    /\(\s*(?:Blackboard\s+Artifact|Approval|Tasks?|Commit|Ref|Correlation|Session|ID)\b[^)]*\)/gi,
    ''
  );
  text = text.replace(/\(\s*crbn-[a-z0-9_-]+\s*\)/gi, '');

  // Strip standalone UUIDs, correlation tokens, and hex task refs
  text = text
    .replace(/\b(?:Blackboard\s+Artifact|Approval|Task|Artifact|Session|Correlation)\s+[`']?#?[0-9a-f]{8}-[0-9a-f-]{27}[`']?/gi, '')
    .replace(UUID_RE, '')
    .replace(CORR_TOKEN_RE, '')
    .replace(HASH_REF_RE, '');

  // Clean up leftover empty parens, empty quotes/backticks, or awkward separators
  text = text
    .replace(/[`']{2}/g, '')
    .replace(/\(\s*[·,;:|-]*\s*\)/g, '')
    .replace(/\(\s*[·,;:|-]+\s*/g, '(')
    .replace(/\s*[·,;:|-]+\s*\)/g, ')');

  // Replace raw ASCII arrows and translate technical acronyms into everyday English
  text = simplifyPlainLanguage(text.replace(/\s*->\s*/g, ' → '));
  // Normalize whitespace and trailing punctuation clutter
  text = text
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/[·—–-]\s*$/g, '')
    .trim();

  return text;
}

/**
 * Cleans a section or table header title (strips markdown backticks, commit hashes, URLs, and CLI tool tags).
 */
export function cleanSectionTitle(rawTitle) {
  let text = cleanHumanText(rawTitle || '');
  if (!text) return '';
  // Remove backticks
  text = text.replace(/`/g, '');
  // Remove parentheticals containing URLs, git commit hashes, or route arrows
  text = text.replace(/\([^)]*(?:https?:\/\/|→|\b[0-9a-f]{7,10}\b)[^)]*\)/gi, '');
  // Strip trailing " — v0.x..." or keep concise
  return text.replace(/\s{2,}/g, ' ').replace(/[·—–-]\s*$/, '').trim();
}

/**
 * Splits a verbose agent summary into a crisp lead sentence and optional extra detail.
 */
export function distillSummary(rawSummary) {
  const cleaned = cleanHumanText(rawSummary);
  if (!cleaned) return { lead: '', extra: '' };

  // Strip verbose technical parentheticals (HTTP 200, /api/... route lists, commit SHAs, testids)
  const tightened = cleaned
    .replace(/\bemails_sent_over_wire:\s*\d+\s*/gi, '')
    .replace(/\([^)]*(?:\/api\/|HTTP\s*200|@vercel\/|pricing-email-form|broadcast-alert-btn|\b[0-9a-f]{7,8}\b)[^)]*\)/gi, '')
    .replace(/\bc1c5383e\b|\b[0-9a-f]{8}\b/gi, '')
    .replace(/\bcommit\s+(?=at\b|on\b)/gi, 'deployment ')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .trim();

  if (tightened.length <= 165) {
    return { lead: tightened, extra: '' };
  }
  // Prefer splitting at the first sentence boundary or semicolon after ~65 chars
  const semiIdx = tightened.indexOf('; ');
  const dotMatch = tightened.slice(55).match(/\.\s+(?=[A-Z0-9])/);
  const dotIdx = dotMatch ? 55 + dotMatch.index + 1 : -1;

  let cutIdx = -1;
  if (semiIdx >= 55 && (dotIdx === -1 || semiIdx < dotIdx)) {
    cutIdx = semiIdx;
  } else if (dotIdx >= 55) {
    cutIdx = dotIdx;
  }

  if (cutIdx > 0 && cutIdx < tightened.length - 20) {
    const lead = tightened.slice(0, cutIdx).replace(/[;.]$/, '').trim() + '.';
    const extra = tightened.slice(cutIdx + 1).replace(/^[;\s]+/, '').trim();
    return { lead, extra };
  }

  return {
    lead: tightened.slice(0, 180).replace(/\s+\S*$/, '').trim() + '…',
    extra: tightened,
  };
}

/**
 * Cleans KPI values so long parenthetical route/status strings don't wrap into 3 giant lines.
 * Returns { value, subNote }.
 */
export function distillKpiValue(rawValue, rawMeta = '') {
  const cleaned = cleanHumanText(rawValue || '—');
  if (cleaned.length <= 16) {
    return { value: cleaned, subNote: cleanHumanText(rawMeta) };
  }

  // Extract trailing parenthetical into subNote when main value is long
  const parenMatch = cleaned.match(/^(.+?)\s*\(([^)]+)\)$/);
  if (parenMatch) {
    const main = parenMatch[1].trim();
    const note = parenMatch[2].trim();
    const isRouteNoise = /^\/?api\/|^http\s*200$|^200$/i.test(note);
    return {
      value: main,
      subNote: isRouteNoise ? cleanHumanText(rawMeta) : cleanHumanText(rawMeta || note),
    };
  }

  // Split "A · B" when overly long
  if (cleaned.includes(' · ') && cleaned.length > 20) {
    const [first, ...rest] = cleaned.split(' · ');
    return {
      value: first.trim(),
      subNote: cleanHumanText(rawMeta || rest.join(' · ').trim()),
    };
  }

  return { value: cleaned, subNote: cleanHumanText(rawMeta) };
}

/**
 * Shortens verbose agent role titles into crisp department/role tags.
 */
export function distillOwnerLabel(rawOwner) {
  if (!rawOwner) return '';
  const raw = cleanHumanText(rawOwner);
  if (!raw) return '';

  const exactMap = {
    'sales, prospecting & proposals lead': 'Sales',
    'growth, seo & ads lead': 'Growth',
    'product, research & prd lead': 'Product',
    'support & bug triage lead': 'Support',
    'finance, billing & legal ops lead': 'Finance',
    'chief of staff': 'HQ',
    'demo video & ad creative producer': 'Creative',
    'social & lifecycle copywriter': 'Copywriter',
    'engineering agent': 'Engineering',
  };

  const lower = raw.toLowerCase();
  if (exactMap[lower]) return exactMap[lower];

  if (raw.includes('/')) {
    return raw
      .split('/')
      .map((part) => distillOwnerLabel(part.trim()))
      .filter(Boolean)
      .slice(0, 2)
      .join(' · ');
  }

  if (raw.length > 18) {
    return raw.split(/[,&]/)[0].trim().slice(0, 18);
  }
  return raw;
}

const SEED_PLACEHOLDER_PATHS = new Set([
  'artifacts/product/next-milestone-prd.md',
  'artifacts/growth/launch-post.md',
  'artifacts/growth/seo-plan.md',
  'artifacts/sales/outbound-sequence.md',
  'artifacts/support/faq.md',
  'artifacts/finance/pricing-model.md',
  'artifacts/finance/compliance-checklist.md',
]);

/**
 * Prevents showing a broken "Read deliverable" button on pending seed items
 * whose placeholder file has not been generated yet.
 */
export function canOpenChecklistArtifact(item) {
  if (!item?.artifactPath) return false;
  const norm = String(item.artifactPath).trim().replace(/^\/+/, '');
  if (!norm) return false;
  if (item.status === 'pending' && SEED_PLACEHOLDER_PATHS.has(norm)) {
    return false;
  }
  // Source code files like src/App.jsx aren't prose deliverables
  if (/^(?:src|server|app|components)\//i.test(norm) && /\.[jt]sx?$/i.test(norm)) {
    return false;
  }
  return true;
}

/**
 * Identifies machine sidecar manifests (.json, .csv, .srt, .vtt, PRODUCT_TRUTH.json)
 * so human deliverables lead by default.
 */
export function isMachineSidecarArtifact(pathOrItem) {
  const path =
    typeof pathOrItem === 'string'
      ? pathOrItem
      : pathOrItem?.path || pathOrItem?.artifactPath || '';
  const kind = typeof pathOrItem === 'object' ? String(pathOrItem?.kind || '') : '';
  const lower = String(path).trim().toLowerCase();
  if (!lower) return false;
  if (lower.endsWith('.json') || lower.endsWith('.srt') || lower.endsWith('.vtt') || lower.endsWith('.csv')) {
    return true;
  }
  if (/manifest/i.test(kind) && !/\.(?:md|html|pdf|mp4|webm|png|webp)$/i.test(lower)) {
    return true;
  }
  return false;
}

/**
 * Cleans an artifact title by stripping trailing em-dash summaries or raw file extensions.
 */
export function distillArtifactTitle(rawTitle, rawPath = '') {
  let cleaned = cleanHumanText(rawTitle || '');
  if (!cleaned && rawPath) {
    cleaned = String(rawPath).split('/').pop() || rawPath;
  }
  // Split "Title — Long 25-word subtitle..." into concise title + optional subtitle
  const dashIdx = cleaned.indexOf(' — ');
  if (dashIdx > 10) {
    const main = cleaned.slice(0, dashIdx).trim();
    const sub = cleaned.slice(dashIdx + 3).trim();
    return { title: main, subtitle: sub };
  }
  return { title: cleaned, subtitle: '' };
}

/**
 * Parses verbose table Status / Stage cells into a compact semantic badge + short detail note.
 */
export function parseStatusCell(rawCell) {
  const cleaned = cleanHumanText(rawCell).replace(/`/g, '');
  if (!cleaned) return { badge: '—', tone: 'neutral', detail: '' };

  // 1. Check em-dash / hyphen status headers FIRST ("LIVE (100/100) — details...", "READY FOR ... — details...")
  if (/\s+[—–]\s+/.test(cleaned)) {
    const dashParts = cleaned.split(/\s+[—–]\s+/);
    const head = dashParts[0].trim();
    const tail = dashParts.slice(1).join(' — ').trim();

    if (/^live\b|^verified live|^done\b|^synced\b|^active\b/i.test(head)) {
      const label = /^synced/i.test(head)
        ? 'Synced'
        : /^done/i.test(head)
        ? 'Done'
        : 'Live';
      const scoreMatch = head.match(/\((\d+\/\d+)\)/);
      const badgeText = scoreMatch ? `${label} · ${scoreMatch[1]}` : label;
      return { badge: badgeText, tone: 'success', detail: truncateNote(tail) };
    }

    if (/^ready\b|ready for|ready to/i.test(head)) {
      return {
        badge: 'Ready',
        tone: 'info',
        detail: truncateNote(tail || head.replace(/^ready\s+(?:for|to)\s+/i, '')),
      };
    }

    if (/held at \$0|paused|blocked/i.test(head)) {
      return {
        badge: /\$0/.test(head) ? 'Paused · $0' : 'Paused',
        tone: 'neutral',
        detail: truncateNote(tail),
      };
    }
  }

  // 2. Handle "Plan ($99/mo) · Approved & Staged (Email)" compact dot-separated cells in Sales
  if (cleaned.includes(' · ') && cleaned.length <= 90 && /approved|staged|contacted|queued|live/i.test(cleaned)) {
    const parts = cleaned.split(' · ').map((p) => p.trim()).filter(Boolean);
    const statusPart =
      parts.find((p) => /approved|staged|contacted|queued|live/i.test(p)) ||
      parts[parts.length - 1];
    const otherPart = parts.filter((p) => p !== statusPart).join(' · ');
    const channelMatch = statusPart.match(/\((Email|DM|LinkedIn|X)\)/i);
    const shortBadge = /contacted/i.test(statusPart)
      ? 'Contacted'
      : /staged/i.test(statusPart)
      ? channelMatch
        ? `Staged · ${channelMatch[1]}`
        : 'Staged'
      : /queued/i.test(statusPart)
      ? 'Queued'
      : statusPart.slice(0, 20);
    const tone = /contacted|live/i.test(shortBadge)
      ? 'success'
      : /staged|ready/i.test(shortBadge)
      ? 'info'
      : 'warning';
    return { badge: shortBadge, tone, detail: truncateNote(otherPart) };
  }

  // 3. Single-phrase status cells
  const head = cleaned;
  const tail = '';

  if (/^live\b|^verified live|^done\b|^synced\b|^active\b/i.test(head)) {
    const label = /^synced/i.test(head)
      ? 'Synced'
      : /^done/i.test(head)
      ? 'Done'
      : 'Live';
    const extra = head
      .replace(/^(?:live|verified live|done|synced)\s*/i, '')
      .replace(/^\(|\)$/g, '')
      .trim();
    return { badge: label, tone: 'success', detail: truncateNote(extra) };
  }

  if (/^ready\b|ready for|ready to/i.test(head)) {
    const extra = head.length > 18 ? head.replace(/^ready\s+(?:for|to)\s+/i, '') : '';
    return {
      badge: 'Ready',
      tone: 'info',
      detail: truncateNote(extra),
    };
  }
  if (/held at \$0|paused|blocked/i.test(head)) {
    return {
      badge: /\$0/.test(head) ? 'Paused · $0' : 'Paused',
      tone: 'neutral',
      detail: truncateNote(tail),
    };
  }

  if (/queued|pending|awaiting|next:/i.test(head)) {
    return {
      badge: /^next:/i.test(head) ? 'Planned' : 'Queued',
      tone: 'warning',
      detail: truncateNote(tail || head.replace(/^next:\s*/i, '')),
    };
  }

  if (cleaned.length <= 24) {
    const tone = /contacted|won|qualified/i.test(cleaned)
      ? 'success'
      : /new|enriched|backlog/i.test(cleaned)
      ? 'neutral'
      : 'info';
    return { badge: capitalizeFirst(cleaned), tone, detail: '' };
  }

  return { badge: '', tone: 'neutral', detail: truncateNote(cleaned, 68) };
}

function truncateNote(str, max = 56) {
  if (!str) return '';
  const clean = str
    .replace(/\$0 billed[^.;)]*/gi, '')
    .replace(/Canonical URL & (?:conversion )?pixel gates cleared on https?:\/\/\S+/gi, 'URL & pixel verified')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max).replace(/\s+\S*$/, '').trim() + '…';
}

function capitalizeFirst(s) {
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Cleans scraped HN/generic company names like "Show HN" using the lead's domain.
 */
export function cleanLeadCompanyName(rawCompany, rawDomain) {
  const company = cleanHumanText(rawCompany);
  const domain = String(rawDomain || '').trim().replace(/^https?:\/\/(?:www\.)?/, '').split('/')[0];

  if (
    (!company || /^(?:show hn|launch hn|ask hn|tell hn|untitled)$/i.test(company)) &&
    domain
  ) {
    const stem = domain.split('.')[0] || domain;
    return stem.charAt(0).toUpperCase() + stem.slice(1);
  }
  return company || domain || 'Account';
}

const ACTION_TYPE_HUMAN = {
  send_campaign: 'Email Campaign',
  publish_post: 'Social Post',
  launch_ad_campaign: 'Paid Ad Campaign',
  ad_spend_change: 'Ad Budget Change',
  publish_release: 'Release Publish',
  send_proposal: 'Deal Proposal',
  refund: 'Billing / Refund',
};

export function humanizeActionType(rawAction) {
  const key = String(rawAction || '').trim().toLowerCase();
  if (!key) return 'Action Request';
  if (ACTION_TYPE_HUMAN[key]) return ACTION_TYPE_HUMAN[key];
  if (key.startsWith('--')) return `CLI Test (${key})`;
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Extracts clean founder-facing summary fields from a Blackboard approval payload
 * so raw JSON never needs to be dumped onto the main card.
 */
export function summarizeApprovalPayload(item) {
  const payload = item?.payload && typeof item.payload === 'object' ? item.payload : {};
  const actionLabel = humanizeActionType(item?.action_type);

  const rawTitle =
    payload.title ||
    payload.campaign_name ||
    payload.name ||
    payload.subject ||
    payload.headline ||
    actionLabel;

  const title = cleanHumanText(rawTitle) || actionLabel;

  const details = [];
  if (payload.subject && cleanHumanText(payload.subject) !== title) {
    details.push({ label: 'Subject', value: cleanHumanText(payload.subject) });
  }
  if (payload.audience || payload.segment || payload.recipient_count) {
    const aud = payload.audience || payload.segment || `${payload.recipient_count} recipients`;
    details.push({ label: 'Audience', value: cleanHumanText(aud) });
  }
  const channel = payload.platform || payload.channel || payload.channels;
  if (channel) {
    const chVal = Array.isArray(channel) ? channel.join(', ') : String(channel).replace(/_/g, ' ');
    details.push({ label: 'Channel', value: cleanHumanText(chVal) });
  }
  const url = payload.destination_url || payload.live_url || payload.url;
  if (url && typeof url === 'string') {
    details.push({ label: 'Link', value: url.trim() });
  }
  const summaryText = payload.summary || payload.body_preview || payload.copy || payload.message;
  const snippet =
    typeof summaryText === 'string' && summaryText.trim()
      ? cleanHumanText(summaryText).slice(0, 180)
      : '';

  return {
    actionLabel,
    title,
    details: details.slice(0, 4),
    snippet,
  };
}
