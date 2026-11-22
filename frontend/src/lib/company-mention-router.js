const DEPARTMENT_MENTION_ALIASES = {
  hq: 'hq',
  cos: 'hq',
  ops: 'hq',
  engineering: 'engineering',
  eng: 'engineering',
  dev: 'engineering',
  product: 'product',
  prod: 'product',
  growth: 'growth',
  marketing: 'growth',
  sales: 'sales',
  support: 'support',
  customer: 'support',
  finance: 'finance',
};

/**
 * Parses a leading `@Department` tag from user input.
 * - "@Growth draft ProductHunt launch post" -> { targetDept: 'growth', cleanText: 'draft ProductHunt launch post' }
 * - "@Engineering build pricing table" -> { targetDept: 'engineering', cleanText: 'build pricing table' }
 * - "Summarize company status" -> { targetDept: null, cleanText: 'Summarize company status' }
 */
export function parseLeadingDepartmentMention(rawText) {
  const trimmed = String(rawText || '').trim();
  const match = trimmed.match(/^@([a-zA-Z0-9_-]+)\s*([\s\S]*)$/);
  if (!match) {
    return { targetDept: null, cleanText: trimmed };
  }
  const tag = match[1].toLowerCase();
  const remainder = (match[2] || '').trim();
  const resolved = DEPARTMENT_MENTION_ALIASES[tag] || null;
  if (!resolved) {
    return { targetDept: null, cleanText: trimmed };
  }
  return {
    targetDept: resolved,
    cleanText: remainder || trimmed,
  };
}
