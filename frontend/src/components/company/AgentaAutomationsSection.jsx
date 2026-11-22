import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { API_BASE_URL } from '../../config';

/* ==========================================================================
   1. Agenta Cron & Schedule Builder Engine
      Exact port of:
      - `@agenta/entities/src/gatewayTrigger/core/cron.ts`
      - `@agenta/entities/src/gatewayTrigger/core/scheduleBuilder.ts`
   ========================================================================== */

const FIELD_BOUNDS = [
  { min: 0, max: 59 }, // minute
  { min: 0, max: 23 }, // hour
  { min: 1, max: 31 }, // day of month
  { min: 1, max: 12 }, // month
  { min: 0, max: 6 }, // day of week (0 = Sunday)
];

const FIELD_NAMES = ['minute', 'hour', 'day-of-month', 'month', 'day-of-week'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const MIN_CRON_INTERVAL_MINUTES = 15;
export const DEFAULT_CRON = '0 9 * * 1,2,3,4,5';
export const SCHEDULE_EVENT_KEY = 'schedule.tick';

function inBounds(value, bounds) {
  return Number.isInteger(value) && value >= bounds.min && value <= bounds.max;
}

function validateField(field, bounds) {
  for (const part of field.split(',')) {
    const [range, stepRaw] = part.split('/');
    if (stepRaw !== undefined) {
      const step = Number(stepRaw);
      if (!Number.isInteger(step) || step <= 0) return `bad step "${stepRaw}"`;
    }
    if (range === '*') continue;
    if (range.includes('-')) {
      const [a, b] = range.split('-');
      const lo = Number(a);
      const hi = Number(b);
      if (!inBounds(lo, bounds) || !inBounds(hi, bounds) || lo > hi) {
        return `bad range "${range}"`;
      }
      continue;
    }
    const value = Number(range);
    if (!inBounds(value, bounds)) return `"${range}" out of ${bounds.min}-${bounds.max}`;
  }
  return null;
}

export function validateCron(expression) {
  const trimmed = String(expression || '').trim();
  if (!trimmed) return { valid: false, error: 'Cron expression is required' };
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return {
      valid: false,
      error: `Expected 5 fields (minute hour day month weekday), got ${fields.length}`,
    };
  }
  for (let i = 0; i < fields.length; i++) {
    const fieldError = validateField(fields[i], FIELD_BOUNDS[i]);
    if (fieldError) return { valid: false, error: `Invalid ${FIELD_NAMES[i]}: ${fieldError}` };
  }
  return { valid: true };
}

function matchField(value, field, bounds) {
  for (const part of field.split(',')) {
    const [range, stepRaw] = part.split('/');
    const step = stepRaw !== undefined ? Number(stepRaw) : 1;
    let lo = bounds.min;
    let hi = bounds.max;
    if (range !== '*') {
      if (range.includes('-')) {
        const [a, b] = range.split('-');
        lo = Number(a);
        hi = Number(b);
      } else {
        lo = Number(range);
        hi = Number(range);
      }
    }
    if (value < lo || value > hi) continue;
    if ((value - lo) % step === 0) return true;
  }
  return false;
}

export function nextCronRuns(expression, count = 3, from = new Date()) {
  if (!validateCron(expression).valid) return [];
  const [minute, hour, dom, month, dow] = expression.trim().split(/\s+/);
  const runs = [];
  const cursor = new Date(from);
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);

  const domRestricted = dom !== '*';
  const dowRestricted = dow !== '*';
  const MAX_STEPS = 45 * 24 * 60; // 45 days lookahead for fast UI responsiveness
  for (let step = 0; step < MAX_STEPS && runs.length < count; step++) {
    const domHit = matchField(cursor.getUTCDate(), dom, FIELD_BOUNDS[2]);
    const dowHit = matchField(cursor.getUTCDay(), dow, FIELD_BOUNDS[4]);
    const dayHit = domRestricted && dowRestricted ? domHit || dowHit : domHit && dowHit;
    if (
      matchField(cursor.getUTCMinutes(), minute, FIELD_BOUNDS[0]) &&
      matchField(cursor.getUTCHours(), hour, FIELD_BOUNDS[1]) &&
      matchField(cursor.getUTCMonth() + 1, month, FIELD_BOUNDS[3]) &&
      dayHit
    ) {
      runs.push(new Date(cursor));
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }
  return runs;
}

export function smallestCronGapMinutes(expression) {
  const runs = nextCronRuns(expression, 12);
  if (runs.length < 2) return null;
  let smallest = Infinity;
  for (let i = 1; i < runs.length; i++) {
    smallest = Math.min(smallest, (runs[i].getTime() - runs[i - 1].getTime()) / 60000);
  }
  return Number.isFinite(smallest) ? smallest : null;
}

export function validateSchedule(expression, floorMinutes = MIN_CRON_INTERVAL_MINUTES) {
  const shape = validateCron(expression);
  if (!shape.valid) return shape;
  const gap = smallestCronGapMinutes(expression);
  if (gap !== null && gap < floorMinutes) {
    const label =
      gap >= 60 && gap % 60 === 0
        ? `${gap / 60} ${gap / 60 === 1 ? 'hour' : 'hours'}`
        : `${Math.round(gap)} ${Math.round(gap) === 1 ? 'minute' : 'minutes'}`;
    return {
      valid: false,
      error: `A schedule may run at most once every ${floorMinutes} minutes. This one runs every ${label}.`,
    };
  }
  return { valid: true };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function expandDayList(dow) {
  const days = new Set();
  for (const part of dow.split(',')) {
    const range = part.match(/^(\d)-(\d)$/);
    if (range) {
      for (let d = Number(range[1]); d <= Number(range[2]); d += 1) days.add(d % 7);
      continue;
    }
    if (/^\d$/.test(part)) days.add(Number(part));
    else return [];
  }
  return [...days].sort((a, b) => a - b);
}

export function describeCron(expression) {
  if (!validateCron(expression).valid) return expression;
  const [minute, hour, dom, month, dow] = expression.trim().split(/\s+/);
  if (minute === '*' && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    return 'Every minute (UTC)';
  }
  const stepMatch = minute.match(/^\*\/(\d+)$/);
  if (stepMatch && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    return `Every ${stepMatch[1]} minutes (UTC)`;
  }
  if (minute === '0' && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    return 'Every hour (UTC)';
  }
  if (/^\d+$/.test(minute) && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    return `Every hour at :${pad2(minute)} (UTC)`;
  }
  const hourStep = hour.match(/^\*\/(\d+)$/);
  if (/^\d+$/.test(minute) && hourStep && dom === '*' && month === '*' && dow === '*') {
    return `Every ${hourStep[1]}h at :${pad2(minute)} UTC`;
  }
  const isTime = /^\d+$/.test(minute) && /^\d+$/.test(hour);
  if (isTime && dom === '*' && month === '*') {
    const time = `${pad2(hour)}:${pad2(minute)} UTC`;
    if (dow === '*') return `Daily at ${time}`;
    if (dow === '1,2,3,4,5' || dow === '1-5') return `Weekdays at ${time}`;
    if (dow === '0,6' || dow === '6,0') return `Weekends at ${time}`;
    if (/^\d$/.test(dow)) return `Every ${DAY_NAMES[Number(dow)]} at ${time}`;
    if (/^[\d,-]+$/.test(dow)) {
      const days = expandDayList(dow);
      if (days.length) return `${days.map((d) => DAY_ABBR[d]).join(', ')} at ${time}`;
    }
  }
  return `${expression} (UTC)`;
}

export function defaultBuilderState(cadence = 'weekly') {
  return {
    cadence,
    everyNHours: 1,
    times: [{ hour: 9, minute: 0 }],
    weekdays: [1, 2, 3, 4, 5],
    daysOfMonth: [1],
    cron: DEFAULT_CRON,
  };
}

function sortedUnique(nums) {
  return Array.from(new Set(nums)).sort((a, b) => a - b);
}

function plainIntList(field) {
  const out = [];
  for (const part of String(field || '').split(',')) {
    if (!/^\d+$/.test(part)) return null;
    out.push(Number(part));
  }
  return sortedUnique(out);
}

function stepOfStar(field) {
  const m = String(field || '').match(/^\*\/(\d+)$/);
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

export function builderToCron(state) {
  const mins = sortedUnique((state.times || []).map((t) => t.minute));
  const hrs = sortedUnique((state.times || []).map((t) => t.hour));
  const minField = mins.length ? mins.join(',') : '0';
  const hrField = hrs.length ? hrs.join(',') : '9';

  switch (state.cadence) {
    case 'custom':
      return String(state.cron || '').trim();
    case 'hourly': {
      const n = Math.min(23, Math.max(1, Math.round(state.everyNHours || 1)));
      const minute = state.times?.[0]?.minute ?? 0;
      return `${minute} ${n <= 1 ? '*' : `*/${n}`} * * *`;
    }
    case 'daily':
      return `${minField} ${hrField} * * *`;
    case 'weekly': {
      const wd = sortedUnique(state.weekdays || []);
      return `${minField} ${hrField} * * ${wd.length ? wd.join(',') : '1'}`;
    }
    case 'monthly': {
      const dom = sortedUnique(state.daysOfMonth || []);
      return `${minField} ${hrField} ${dom.length ? dom.join(',') : '1'} * *`;
    }
    default:
      return DEFAULT_CRON;
  }
}

export function cronToBuilder(cron) {
  const raw = String(cron || '').trim();
  const custom = () => ({
    state: { ...defaultBuilderState('custom'), cron: raw },
    representable: false,
  });
  if (!validateCron(raw).valid) return custom();
  const [minute, hour, dom, month, dow] = raw.split(/\s+/);
  if (month !== '*') return custom();

  const minutes = plainIntList(minute);
  if (dom === '*' && dow === '*' && minutes?.length === 1) {
    const step = hour === '*' ? 1 : stepOfStar(hour);
    if (step !== null) {
      return {
        state: {
          ...defaultBuilderState('hourly'),
          everyNHours: step,
          times: [{ hour: 0, minute: minutes[0] }],
        },
        representable: true,
      };
    }
  }

  const hours = plainIntList(hour);
  if (!minutes || !hours) return custom();
  const times = [];
  for (const h of hours) {
    for (const m of minutes) times.push({ hour: h, minute: m });
  }

  if (dom === '*' && dow === '*') {
    return { state: { ...defaultBuilderState('daily'), times }, representable: true };
  }
  if (dom === '*' && dow !== '*') {
    const weekdays = plainIntList(dow);
    if (!weekdays) return custom();
    return { state: { ...defaultBuilderState('weekly'), weekdays, times }, representable: true };
  }
  if (dom !== '*' && dow === '*') {
    const daysOfMonth = plainIntList(dom);
    if (!daysOfMonth) return custom();
    return {
      state: { ...defaultBuilderState('monthly'), daysOfMonth, times },
      representable: true,
    };
  }
  return custom();
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function daysPhrase(weekdays) {
  const sorted = sortedUnique(weekdays || []);
  const key = sorted.join(',');
  if (key === '0,1,2,3,4,5,6') return 'Daily';
  if (key === '1,2,3,4,5') return 'Weekdays';
  if (key === '0,6') return 'Weekends';
  if (sorted.length === 1) return `${DAY_NAMES[sorted[0]]}s`;
  return sorted.map((d) => DAY_ABBR[d]).join(', ');
}

function timesPhrase(times) {
  const list = (times || []).map((t) => `${pad2(t.hour)}:${pad2(t.minute)}`);
  return list.length ? list.join(', ') : '09:00';
}

export function summarizeSchedule(state) {
  if (!state) return 'No schedule set';
  if (state.cadence === 'custom') return state.cron?.trim() || describeCron(state.cron);
  if (state.cadence === 'hourly') {
    const n = Math.min(23, Math.max(1, Math.round(state.everyNHours || 1)));
    return `Every ${n}h at :${pad2(state.times?.[0]?.minute ?? 0)} UTC`;
  }
  const cadenceLabel =
    state.cadence === 'daily'
      ? 'Daily'
      : state.cadence === 'weekly'
      ? daysPhrase(state.weekdays)
      : `Monthly on ${(state.daysOfMonth || [1]).map(ordinal).join(', ')}`;
  return `${cadenceLabel} at ${timesPhrase(state.times)} UTC`;
}

export function formatCountdown(cron) {
  if (!cron) return null;
  const [next] = nextCronRuns(cron, 1);
  if (!next) return null;
  const mins = Math.floor((next.getTime() - Date.now()) / 60000);
  if (mins <= 0) return null;
  if (mins < 60) return `next in ${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `next in ${hours}h`;
  return `next in ${Math.floor(hours / 24)}d`;
}

export function formatNextRun(cron, state) {
  const [next] = nextCronRuns(cron, 1);
  if (!next) return '';
  const when = `${DAY_ABBR[next.getUTCDay()]} ${next.getUTCDate()} ${MONTH_ABBR[next.getUTCMonth()]}`;
  const time = `${pad2(next.getUTCHours())}:${pad2(next.getUTCMinutes())}`;
  const countdown = formatCountdown(cron);
  let line = `Next run ${when}, ${time} UTC${countdown ? ` · ${countdown.replace('next ', '')}` : ''}`;
  if (state?.cadence === 'hourly') {
    const perDay = Math.ceil(24 / Math.max(1, state.everyNHours || 1));
    line += ` · ${perDay} ${perDay === 1 ? 'run' : 'runs'} a day`;
  }
  return line;
}

/* ==========================================================================
   2. Message Inputs & Event Template Engine
      Exact port of:
      - `@agenta/entities/src/gatewayTrigger/core/messageInputs.ts`
      - `@agenta/entities/src/gatewayTrigger/core/eventMessageTemplate.ts`
      - `@agenta/entities/src/gatewayTrigger/core/eventFields.ts`
   ========================================================================== */

export function messageContentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (part && typeof part === 'object' && 'text' in part) {
          const raw = String(part.text ?? '');
          return raw.startsWith('$.') ? `{{${raw.slice(2)}}}` : raw;
        }
        return typeof part === 'string' ? part : '';
      })
      .join('');
  }
  return '';
}

export function getScheduleMessagePreview(inputsFields) {
  if (!inputsFields || typeof inputsFields !== 'object' || Array.isArray(inputsFields)) return '';
  if (Array.isArray(inputsFields.messages)) {
    const userMsg =
      inputsFields.messages.find((m) => m && typeof m === 'object' && m.role === 'user') ||
      inputsFields.messages[0];
    return messageContentText(userMsg?.content);
  }
  for (const val of Object.values(inputsFields)) {
    if (typeof val === 'string' && val.trim()) return val;
  }
  return '';
}

export function buildInputsFieldsFromTemplate(templateText, isEvent = false) {
  const trimmed = String(templateText || '').trim();
  if (!trimmed) return {};
  if (!isEvent || !trimmed.includes('{{')) {
    return {
      messages: [{ role: 'user', content: trimmed }],
    };
  }
  // Compile {{event.attributes.foo}} tokens into Agenta text part segments
  const parts = [];
  const regex = /\{\{([^{}]+)\}\}/g;
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(templateText)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: 'text', text: templateText.slice(lastIndex, match.index) });
    }
    const token = match[1].trim();
    if (token) {
      const selector = token.startsWith('$') ? token : `$.${token}`;
      parts.push({ type: 'text', text: selector });
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < templateText.length) {
    parts.push({ type: 'text', text: templateText.slice(lastIndex) });
  }
  return {
    messages: [{ role: 'user', content: parts }],
  };
}

export function eventFieldsFromSchema(payloadSchema) {
  if (!payloadSchema || typeof payloadSchema !== 'object') return [];
  const props = payloadSchema.properties;
  if (!props || typeof props !== 'object') return [];
  return Object.entries(props).map(([key, prop]) => ({
    key,
    selector: `event.attributes.${key}`,
    label: key.replace(/_/g, ' '),
    description: typeof prop?.description === 'string' ? prop.description : null,
  }));
}

export function renderEventMessagePreview(templateText, sampleEvent, includeEvent = true) {
  const attrs = sampleEvent?.attributes || {};
  let rendered = String(templateText || '').replace(/\{\{([^{}]+)\}\}/g, (_full, rawPath) => {
    const clean = String(rawPath || '')
      .trim()
      .replace(/^\$\.?/, '')
      .replace(/^event\.attributes\./, '');
    return attrs[clean] !== undefined ? String(attrs[clean]) : `<${clean}>`;
  });
  if (includeEvent && sampleEvent) {
    rendered = `${rendered ? `${rendered}\n\n` : ''}[Attached Event · ${
      sampleEvent.event_type || 'event'
    }]\n${JSON.stringify(attrs, null, 2)}`;
  }
  return rendered;
}

export function prettifyEventKey(key) {
  if (!key) return '';
  const parts = String(key).split('_');
  const filtered = parts.filter((p, idx) => !(idx === parts.length - 1 && p.toUpperCase() === 'EVENT'));
  const body = (filtered.length > 1 ? filtered.slice(1) : filtered).join(' ').toLowerCase().trim();
  return body ? body.charAt(0).toUpperCase() + body.slice(1) : key;
}

export function eventPhrase(eventKey) {
  const parts = String(eventKey || '')
    .trim()
    .split(/[_\s./-]+/)
    .filter(Boolean);
  if (!parts.length) return 'When its event arrives';
  const words = parts.map((p) => p.toLowerCase());
  if (words.length > 1 && words[words.length - 1] === 'event') words.pop();
  const [app, ...rest] = words;
  const capApp = app ? app.charAt(0).toUpperCase() + app.slice(1) : 'App';
  if (!rest.length) return `When ${capApp}`;
  return `When ${rest.join(' ')} in ${capApp}`;
}

export function isEntityActive(entity) {
  const raw = entity?.flags?.is_active;
  return raw === undefined || raw === null ? true : Boolean(raw);
}

export function referencesMatch(references, agentIds) {
  if (!references || !agentIds || agentIds.size === 0) return false;
  for (const ref of Object.values(references)) {
    if (ref?.id && agentIds.has(String(ref.id))) return true;
    if (ref?.slug && agentIds.has(String(ref.slug))) return true;
  }
  return false;
}

/* ==========================================================================
   3. Icons (Phosphor-matched 15–16px SVG Icons)
   ========================================================================== */

const SparkleIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M197.58,129.06l-51.61-19-19-51.65a15.92,15.92,0,0,0-29.88,0L78.07,110l-51.65,19a15.92,15.92,0,0,0,0,29.88L78,178l19,51.62a15.92,15.92,0,0,0,29.88,0l19-51.61,51.65-19a15.92,15.92,0,0,0,0-29.88ZM140.39,163a15.87,15.87,0,0,0-9.43,9.43l-19,51.46L93,172.39A15.87,15.87,0,0,0,83.61,163h0L32.15,144l51.46-19A15.87,15.87,0,0,0,93,115.61l19-51.46,19,51.46a15.87,15.87,0,0,0,9.43,9.43l51.46,19ZM144,40a8,8,0,0,1,8-8h16V16a8,8,0,0,1,16,0V32h16a8,8,0,0,1,0,16H184V64a8,8,0,0,1-16,0V48H152A8,8,0,0,1,144,40ZM248,88a8,8,0,0,1-8,8h-8v8a8,8,0,0,1-16,0V96h-8a8,8,0,0,1,0-16h8V72a8,8,0,0,1,16,0v8h8A8,8,0,0,1,248,88Z" />
  </svg>
);

const LightningIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M215.79,118.17a8,8,0,0,0-5-5.66L153.18,90.9l14.66-73.33a8,8,0,0,0-13.69-7l-112,120a8,8,0,0,0,3,13l57.63,21.61L88.16,238.43a8,8,0,0,0,13.69,7l112-120A8,8,0,0,0,215.79,118.17ZM109.37,214l10.47-52.38a8,8,0,0,0-5-9.06L62,132.71l84.62-90.66L136.16,94.43a8,8,0,0,0,5,9.06l52.8,19.8Z" />
  </svg>
);

const ClockIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm64-88a8,8,0,0,1-8,8H128a8,8,0,0,1-8-8V72a8,8,0,0,1,16,0v48h48A8,8,0,0,1,192,128Z" />
  </svg>
);

const CalendarBlankIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M208,32H184V24a8,8,0,0,0-16,0v8H88V24a8,8,0,0,0-16,0v8H48A16,16,0,0,0,32,48V208a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V48A16,16,0,0,0,208,32ZM72,48v8a8,8,0,0,0,16,0V48h80v8a8,8,0,0,0,16,0V48h24V80H48V48ZM208,208H48V96H208V208Z" />
  </svg>
);

const PlayIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M232.4,114.49,88.32,26.35a16,16,0,0,0-16.2-.3A15.86,15.86,0,0,0,64,39.87V216.13A15.94,15.94,0,0,0,80,232a16.07,16.07,0,0,0,8.36-2.35L232.4,141.51a15.81,15.81,0,0,0,0-27ZM80,215.94V40l143.83,88Z" />
  </svg>
);

const PauseIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M200,32H160a16,16,0,0,0-16,16V208a16,16,0,0,0,16,16h40a16,16,0,0,0,16-16V48A16,16,0,0,0,200,32Zm0,176H160V48h40ZM96,32H56A16,16,0,0,0,40,48V208a16,16,0,0,0,16,16H96a16,16,0,0,0,16-16V48A16,16,0,0,0,96,32Zm0,176H56V48H96Z" />
  </svg>
);

const HistoryIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M136,80v43.47l36.12,21.67a8,8,0,0,1-8.24,13.72l-40-24A8,8,0,0,1,120,128V80a8,8,0,0,1,16,0Zm-8-48A95.44,95.44,0,0,0,60.08,60.15C52.81,67.51,46.35,74.59,40,82V64a8,8,0,0,0-16,0v40a8,8,0,0,0,8,8H72a8,8,0,0,0,0-16H49c7.15-8.42,14.27-16.35,22.39-24.57a80,80,0,1,1,1.66,114.75,8,8,0,1,0-11,11.64A96,96,0,1,0,128,32Z" />
  </svg>
);

const EditIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M227.31,73.37,182.63,28.68a16,16,0,0,0-22.63,0L36.69,152A15.86,15.86,0,0,0,32,163.31V208a16,16,0,0,0,16,16H92.69A15.86,15.86,0,0,0,104,219.31L227.31,96a16,16,0,0,0,0-22.63ZM92.69,208H48V163.31l88-88L180.69,120ZM192,108.68,147.31,64l24-24L216,84.68Z" />
  </svg>
);

const RefreshIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M240,56v48a8,8,0,0,1-8,8H184a8,8,0,0,1,0-16H211.4L184.81,71.64l-.25-.24a80,80,0,1,0-1.67,114.78,8,8,0,0,1,11,11.63A95.44,95.44,0,0,1,128,224h-1.32A96,96,0,1,1,195.75,60L224,85.8V56a8,8,0,1,1,16,0Z" />
  </svg>
);

const XCircleIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M165.66,101.66,139.31,128l26.35,26.34a8,8,0,0,1-11.32,11.32L128,139.31l-26.34,26.35a8,8,0,0,1-11.32-11.32L116.69,128,90.34,101.66a8,8,0,0,1,11.32-11.32L128,116.69l26.34-26.35a8,8,0,0,1,11.32,11.32ZM232,128A104,104,0,1,1,128,24,104.11,104.11,0,0,1,232,128Zm-16,0a88,88,0,1,0-88,88A88.1,88.1,0,0,0,216,128Z" />
  </svg>
);

const TrashIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);

const DotsThreeIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M140,128a12,12,0,1,1-12-12A12,12,0,0,1,140,128Zm56-12a12,12,0,1,0,12,12A12,12,0,0,0,196,116ZM60,116a12,12,0,1,0,12,12A12,12,0,0,0,60,116Z" />
  </svg>
);

const PlusSmallIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const EyeIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M247.31,124.76c-.35-.79-8.82-19.58-27.65-38.41C194.57,61.26,162.88,48,128,48S61.43,61.26,36.34,86.35C17.51,105.18,9,124,8.69,124.76a8,8,0,0,0,0,6.5c.35.79,8.82,19.57,27.65,38.4C61.43,194.74,93.12,208,128,208s66.57-13.26,91.66-38.34c18.83-18.83,27.3-37.61,27.65-38.4A8,8,0,0,0,247.31,124.76ZM128,192c-30.78,0-57.67-11.19-79.93-33.25A133.47,133.47,0,0,1,25,128,133.33,133.33,0,0,1,48.07,97.25C70.33,75.19,97.22,64,128,64s57.67,11.19,79.93,33.25A133.46,133.46,0,0,1,231.05,128C223.84,141.46,192.43,192,128,192Zm0-112a48,48,0,1,0,48,48A48.05,48.05,0,0,0,128,80Zm0,80a32,32,0,1,1,32-32A32,32,0,0,1,128,160Z" />
  </svg>
);

const APP_BADGE_META = {
  github: { mono: 'GH', color: '#24292F', label: 'GitHub' },
  slack: { mono: 'SL', color: '#4A154B', label: 'Slack' },
  linear: { mono: 'LN', color: '#5E6AD2', label: 'Linear' },
  stripe: { mono: 'ST', color: '#635BFF', label: 'Stripe' },
  gmail: { mono: 'GM', color: '#EA4335', label: 'Gmail' },
  notion: { mono: 'NT', color: '#191919', label: 'Notion' },
  hubspot: { mono: 'HS', color: '#FF7A59', label: 'HubSpot' },
};

const CADENCES = [
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'custom', label: 'Cron' },
];

const WEEKDAY_CHIPS = [
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
  { value: 0, label: 'Sun' },
];

const HOUR_INTERVALS = [1, 2, 3, 4, 6, 8, 12];
const MINUTE_CHIPS = [0, 15, 30, 45];
const DAYS_OF_MONTH = Array.from({ length: 31 }, (_, i) => i + 1);

/* ==========================================================================
   4. Main Exported Component: AgentaAutomationsSection
      Renders the "Automations" region bar + CreateWithAIAddMenu +
      TriggerManagementSection + AutomationDrawer + TriggerDeliveriesDrawer
   ========================================================================== */

export function AgentaAutomationsSection({
  projectName,
  agent,
  onPrefillChat,
  onSimulateRunInChat,
}) {
  const [schedules, setSchedules] = useState([]);
  const [subscriptions, setSubscriptions] = useState([]);
  const [connections, setConnections] = useState([]);
  const [catalogIntegrations, setCatalogIntegrations] = useState([]);
  const [loading, setLoading] = useState(false);

  // "+" CreateWithAIAddMenu state
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuRef = useRef(null);

  // Row "⋯" menu state: string key ("sched:<id>" | "sub:<id>") or null
  const [openRowMenuKey, setOpenRowMenuKey] = useState(null);

  // Unified AutomationDrawer state:
  // { mode: 'create' | 'edit', kind: 'schedule' | 'event', record?: object } | null
  const [drawerState, setDrawerState] = useState(null);

  // TriggerDeliveriesDrawer (Run History) state:
  // { owner: { kind: 'schedule' | 'subscription', id: string }, name: string } | null
  const [deliveriesDrawerState, setDeliveriesDrawerState] = useState(null);

  // Minute tick so schedule "next in Xh" countdowns stay live
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 60000);
    return () => clearInterval(id);
  }, []);

  // Close menus on outside click
  useEffect(() => {
    if (!addMenuOpen && !openRowMenuKey) return;
    const handleDocClick = (e) => {
      if (addMenuOpen && addMenuRef.current && !addMenuRef.current.contains(e.target)) {
        setAddMenuOpen(false);
      }
      if (openRowMenuKey && !e.target.closest('.ag-auto-row__menu-wrap')) {
        setOpenRowMenuKey(null);
      }
    };
    document.addEventListener('mousedown', handleDocClick);
    return () => document.removeEventListener('mousedown', handleDocClick);
  }, [addMenuOpen, openRowMenuKey]);

  const baseUrl = useMemo(
    () =>
      projectName
        ? `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/triggers`
        : null,
    [projectName]
  );

  const fetchAutomationsData = useCallback(async () => {
    if (!baseUrl) return;
    setLoading(true);
    try {
      const [schedRes, subRes, connRes, catRes] = await Promise.all([
        fetch(`${baseUrl}/schedules/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }),
        fetch(`${baseUrl}/subscriptions/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }),
        fetch(`${baseUrl}/connections/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }),
        fetch(`${baseUrl}/catalog/providers/composio/integrations/`),
      ]);

      if (schedRes.ok) {
        const d = await schedRes.json();
        setSchedules(Array.isArray(d?.schedules) ? d.schedules : []);
      }
      if (subRes.ok) {
        const d = await subRes.json();
        setSubscriptions(Array.isArray(d?.subscriptions) ? d.subscriptions : []);
      }
      if (connRes.ok) {
        const d = await connRes.json();
        setConnections(Array.isArray(d?.connections) ? d.connections : []);
      }
      if (catRes.ok) {
        const d = await catRes.json();
        setCatalogIntegrations(Array.isArray(d?.integrations) ? d.integrations : []);
      }
    } catch {}
    setLoading(false);
  }, [baseUrl]);

  useEffect(() => {
    fetchAutomationsData();
  }, [fetchAutomationsData]);

  // Build agent ID set for `useAgentTriggers` scoping
  const agentIds = useMemo(() => {
    const ids = new Set();
    if (agent?.id) ids.add(String(agent.id));
    if (agent?.workflowId) ids.add(String(agent.workflowId));
    if (agent?.slug) ids.add(String(agent.slug));
    return ids;
  }, [agent?.id, agent?.workflowId, agent?.slug]);

  const defaultReferences = useMemo(() => {
    const appId = agent?.workflowId || agent?.id || 'ops';
    const appSlug = agent?.slug || agent?.id || 'ops';
    return {
      application: { id: appId, slug: appSlug },
      application_variant: { id: appId },
    };
  }, [agent?.id, agent?.workflowId, agent?.slug]);

  const scopedSchedules = useMemo(
    () => schedules.filter((s) => referencesMatch(s.data?.references, agentIds)),
    [schedules, agentIds]
  );

  const scopedSubscriptions = useMemo(
    () => subscriptions.filter((s) => referencesMatch(s.data?.references, agentIds)),
    [subscriptions, agentIds]
  );

  const totalCount = scopedSchedules.length + scopedSubscriptions.length;
  const countSummaryLabel =
    totalCount === 0
      ? 'None'
      : `${totalCount} ${totalCount === 1 ? 'automation' : 'automations'}`;

  // Group subscriptions by connection account (`AppTriggerProviderGroups`)
  const subscriptionGroups = useMemo(() => {
    const connById = new Map(connections.map((c) => [c.id, c]));
    const byConn = new Map();
    for (const sub of scopedSubscriptions) {
      const connId = sub.connection_id || 'none';
      const conn = connById.get(connId);
      const intgKey =
        conn?.integration_key ||
        String(sub.data?.event_key || '')
          .split('_')[0]
          ?.toLowerCase() ||
        'github';
      const label = conn?.name || conn?.slug || APP_BADGE_META[intgKey]?.label || intgKey;
      let group = byConn.get(connId);
      if (!group) {
        group = {
          connId,
          integrationKey: intgKey,
          label,
          subs: [],
          showHeader: false,
        };
        byConn.set(connId, group);
      }
      group.subs.push(sub);
    }
    const list = [...byConn.values()];
    const perApp = new Map();
    for (const g of list) {
      perApp.set(g.integrationKey, (perApp.get(g.integrationKey) || 0) + 1);
    }
    for (const g of list) {
      g.showHeader = (perApp.get(g.integrationKey) || 0) > 1;
    }
    return list;
  }, [scopedSubscriptions, connections]);

  // Actions: Schedule Run Now, Toggle Active, Delete
  const handleRunScheduleNow = useCallback(
    async (record) => {
      setOpenRowMenuKey(null);
      if (baseUrl && record.id) {
        await fetch(`${baseUrl}/schedules/${encodeURIComponent(record.id)}/run`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }).catch(() => {});
      }
      const msg = getScheduleMessagePreview(record.data?.inputs_fields);
      const label = record.name?.trim() || 'Scheduled run';
      const cron = record.data?.schedule;
      const text = msg.trim()
        ? msg
        : `[Scheduled run · ${label}${cron ? ` (${describeCron(cron)})` : ''}] Execute scheduled automation now.`;
      onSimulateRunInChat?.(text);
    },
    [baseUrl, onSimulateRunInChat]
  );

  const handleToggleScheduleActive = useCallback(
    async (record, nextActive) => {
      setOpenRowMenuKey(null);
      if (!baseUrl || !record.id) return;
      const verb = nextActive ? 'start' : 'stop';
      const res = await fetch(
        `${baseUrl}/schedules/${encodeURIComponent(record.id)}/${verb}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
      );
      if (res.ok) {
        await fetchAutomationsData();
      }
    },
    [baseUrl, fetchAutomationsData]
  );

  const handleDeleteSchedule = useCallback(
    async (record) => {
      setOpenRowMenuKey(null);
      if (!baseUrl || !record.id) return;
      await fetch(`${baseUrl}/schedules/${encodeURIComponent(record.id)}`, {
        method: 'DELETE',
      });
      await fetchAutomationsData();
    },
    [baseUrl, fetchAutomationsData]
  );

  // Actions: Subscription Run Now, Refresh, Revoke, Toggle Active, Delete
  const handleRunSubscriptionNow = useCallback(
    async (record) => {
      setOpenRowMenuKey(null);
      let eventPayload = null;
      if (baseUrl && record.id) {
        const res = await fetch(
          `${baseUrl}/subscriptions/${encodeURIComponent(record.id)}/run`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          }
        ).catch(() => null);
        if (res && res.ok) {
          const d = await res.json();
          eventPayload = d?.delivery?.data?.event || null;
        }
      }
      const template = getScheduleMessagePreview(record.data?.inputs_fields);
      const label = record.name?.trim() || prettifyEventKey(record.data?.event_key) || 'Event trigger';
      const includeEv = record.data?.include_event !== false;
      const text = template
        ? renderEventMessagePreview(template, eventPayload, includeEv)
        : `[Triggered by ${label} · ${record.data?.event_key || 'event'}]\n${
            eventPayload ? JSON.stringify(eventPayload.attributes || eventPayload, null, 2) : ''
          }`;
      onSimulateRunInChat?.(text);
    },
    [baseUrl, onSimulateRunInChat]
  );

  const handleSubscriptionAction = useCallback(
    async (record, verb) => {
      setOpenRowMenuKey(null);
      if (!baseUrl || !record.id) return;
      if (verb === 'delete') {
        await fetch(`${baseUrl}/subscriptions/${encodeURIComponent(record.id)}`, {
          method: 'DELETE',
        });
      } else {
        await fetch(
          `${baseUrl}/subscriptions/${encodeURIComponent(record.id)}/${verb}`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
        );
      }
      await fetchAutomationsData();
    },
    [baseUrl, fetchAutomationsData]
  );

  return (
    <>
      {/* ====================================================================
          Agenta Automations Region Header Bar
          ==================================================================== */}
      <div className="ag-spec-region-bar">
        <span className="ag-spec-region-bar__title">Automations</span>
        <div className="ag-spec-region-bar__trailing">
          <span className="ag-spec-region-bar__meta">{countSummaryLabel}</span>

          {/* CreateWithAIAddMenu ("+") */}
          <div className="ag-auto-add-wrap" ref={addMenuRef}>
            <button
              type="button"
              className="ag-spec-section__add-btn"
              onClick={() => setAddMenuOpen((v) => !v)}
              title="Add automation"
              aria-label="Add automation"
            >
              <PlusSmallIcon size={14} />
            </button>

            {addMenuOpen && (
              <div className="ag-auto-add-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="ag-auto-add-menu__item"
                  onClick={() => {
                    setAddMenuOpen(false);
                    onPrefillChat?.('I want an automation that ');
                  }}
                >
                  <span className="ag-auto-add-menu__icon">
                    <SparkleIcon size={15} />
                  </span>
                  <span className="ag-auto-add-menu__text">
                    <span className="ag-auto-add-menu__title">Create with AI</span>
                    <span className="ag-auto-add-menu__hint">
                      Describe it; the agent sets it up
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="ag-auto-add-menu__item"
                  onClick={() => {
                    setAddMenuOpen(false);
                    setDrawerState({ mode: 'create', kind: 'schedule' });
                  }}
                >
                  <span className="ag-auto-add-menu__icon">
                    <LightningIcon size={15} />
                  </span>
                  <span className="ag-auto-add-menu__text">
                    <span className="ag-auto-add-menu__title">Create manually</span>
                    <span className="ag-auto-add-menu__hint">
                      Run on a recurring schedule
                    </span>
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ====================================================================
          Agenta TriggerManagementSection Body
          ==================================================================== */}
      <div className="ag-spec-region-body">
        {totalCount === 0 && !loading ? (
          <span className="ag-spec-empty-line">No automations yet</span>
        ) : (
          <div className="ag-auto-list">
            {/* 1. App Event Subscriptions (AppTriggerProviderGroups -> SubscriptionChildRow) */}
            {subscriptionGroups.map((group) => {
              const badge = APP_BADGE_META[group.integrationKey] || {
                mono: group.integrationKey.slice(0, 2).toUpperCase(),
                color: '#2563EB',
                label: group.label,
              };
              return (
                <div key={group.connId} className="ag-auto-group">
                  {group.showHeader && group.label && (
                    <div className="ag-auto-group__header">{group.label}</div>
                  )}
                  {group.subs.map((record) => {
                    const active = isEntityActive(record);
                    const named = Boolean(record.name?.trim());
                    const evLabel = prettifyEventKey(record.data?.event_key);
                    const primary = named
                      ? record.name
                      : evLabel || 'Untitled subscription';
                    const secondary = named ? evLabel : group.label;
                    const menuKey = `sub:${record.id}`;
                    const menuOpen = openRowMenuKey === menuKey;

                    return (
                      <div key={record.id} className="ag-auto-row">
                        <div
                          role="button"
                          tabIndex={0}
                          className="ag-auto-row__main"
                          onClick={() =>
                            setDrawerState({
                              mode: 'edit',
                              kind: 'event',
                              record,
                            })
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setDrawerState({
                                mode: 'edit',
                                kind: 'event',
                                record,
                              });
                            }
                          }}
                        >
                          <span
                            className="ag-auto-row__icon-box"
                            style={{ backgroundColor: badge.color }}
                            title={active ? 'Active' : 'Paused'}
                          >
                            <span className="ag-auto-row__mono">{badge.mono}</span>
                            <span
                              className={`ag-auto-row__status-dot ${
                                active ? 'is-active' : 'is-paused'
                              }`}
                            />
                          </span>
                          <div className="ag-auto-row__info">
                            <span className="ag-auto-row__title">{primary}</span>
                            {secondary && (
                              <span className="ag-auto-row__subtitle">{secondary}</span>
                            )}
                          </div>
                        </div>

                        <div className="ag-auto-row__menu-wrap">
                          <button
                            type="button"
                            className="ag-auto-row__menu-btn"
                            aria-label="Trigger actions"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenRowMenuKey(menuOpen ? null : menuKey);
                            }}
                          >
                            <DotsThreeIcon size={16} />
                          </button>

                          {menuOpen && (
                            <div className="ag-auto-dropdown" role="menu">
                              <button
                                type="button"
                                className="ag-auto-dropdown__item"
                                onClick={() => handleRunSubscriptionNow(record)}
                              >
                                <PlayIcon size={14} />
                                <span>Run now</span>
                              </button>
                              <div className="ag-auto-dropdown__sep" />
                              <button
                                type="button"
                                className="ag-auto-dropdown__item"
                                onClick={() => {
                                  setOpenRowMenuKey(null);
                                  setDeliveriesDrawerState({
                                    owner: { kind: 'subscription', id: record.id },
                                    name: primary,
                                    record,
                                  });
                                }}
                              >
                                <HistoryIcon size={14} />
                                <span>Run history</span>
                              </button>
                              <button
                                type="button"
                                className="ag-auto-dropdown__item"
                                onClick={() => {
                                  setOpenRowMenuKey(null);
                                  setDrawerState({
                                    mode: 'edit',
                                    kind: 'event',
                                    record,
                                  });
                                }}
                              >
                                <EditIcon size={14} />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                className="ag-auto-dropdown__item"
                                onClick={() => handleSubscriptionAction(record, 'refresh')}
                              >
                                <RefreshIcon size={14} />
                                <span>Refresh</span>
                              </button>
                              <button
                                type="button"
                                className="ag-auto-dropdown__item"
                                onClick={() =>
                                  handleSubscriptionAction(record, active ? 'stop' : 'start')
                                }
                              >
                                {active ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
                                <span>{active ? 'Deactivate' : 'Activate'}</span>
                              </button>
                              <div className="ag-auto-dropdown__sep" />
                              <button
                                type="button"
                                className="ag-auto-dropdown__item"
                                onClick={() => handleSubscriptionAction(record, 'revoke')}
                              >
                                <XCircleIcon size={14} />
                                <span>Revoke</span>
                              </button>
                              <button
                                type="button"
                                className="ag-auto-dropdown__item ag-auto-dropdown__item--danger"
                                onClick={() => handleSubscriptionAction(record, 'delete')}
                              >
                                <TrashIcon size={14} />
                                <span>Delete</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {/* 2. Recurring Cron Schedules (ScheduleTriggerRow -> TriggerRow) */}
            {scopedSchedules.map((record) => {
              const active = isEntityActive(record);
              const cron = record.data?.schedule || '';
              const parsed = cronToBuilder(cron);
              const cadence = parsed.representable
                ? summarizeSchedule(parsed.state)
                : describeCron(cron);
              // Referencing `tick` keeps countdown updated every 60s
              const nextCountdown = tick >= 0 ? formatCountdown(cron) : null;
              const subtitle =
                active && nextCountdown ? `${cadence} · ${nextCountdown}` : cadence;
              const primary = record.name?.trim() || 'Untitled schedule';
              const menuKey = `sched:${record.id}`;
              const menuOpen = openRowMenuKey === menuKey;

              return (
                <div key={record.id} className="ag-auto-row">
                  <div
                    role="button"
                    tabIndex={0}
                    className="ag-auto-row__main"
                    onClick={() =>
                      setDrawerState({
                        mode: 'edit',
                        kind: 'schedule',
                        record,
                      })
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setDrawerState({
                          mode: 'edit',
                          kind: 'schedule',
                          record,
                        });
                      }
                    }}
                  >
                    <span
                      className="ag-auto-row__icon-box ag-auto-row__icon-box--schedule"
                      title={active ? 'Active' : 'Paused'}
                    >
                      <ClockIcon size={15} />
                      <span
                        className={`ag-auto-row__status-dot ${
                          active ? 'is-active' : 'is-paused'
                        }`}
                      />
                    </span>
                    <div className="ag-auto-row__info">
                      <span className="ag-auto-row__title">{primary}</span>
                      <span className="ag-auto-row__subtitle">{subtitle}</span>
                    </div>
                  </div>

                  <div className="ag-auto-row__menu-wrap">
                    <button
                      type="button"
                      className="ag-auto-row__menu-btn"
                      aria-label="Trigger actions"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenRowMenuKey(menuOpen ? null : menuKey);
                      }}
                    >
                      <DotsThreeIcon size={16} />
                    </button>

                    {menuOpen && (
                      <div className="ag-auto-dropdown" role="menu">
                        <button
                          type="button"
                          className="ag-auto-dropdown__item"
                          onClick={() => handleRunScheduleNow(record)}
                        >
                          <PlayIcon size={14} />
                          <span>Run now</span>
                        </button>
                        <div className="ag-auto-dropdown__sep" />
                        <button
                          type="button"
                          className="ag-auto-dropdown__item"
                          onClick={() => {
                            setOpenRowMenuKey(null);
                            setDeliveriesDrawerState({
                              owner: { kind: 'schedule', id: record.id },
                              name: primary,
                              record,
                            });
                          }}
                        >
                          <HistoryIcon size={14} />
                          <span>Run history</span>
                        </button>
                        <button
                          type="button"
                          className="ag-auto-dropdown__item"
                          onClick={() => {
                            setOpenRowMenuKey(null);
                            setDrawerState({
                              mode: 'edit',
                              kind: 'schedule',
                              record,
                            });
                          }}
                        >
                          <EditIcon size={14} />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          className="ag-auto-dropdown__item"
                          onClick={() => handleToggleScheduleActive(record, !active)}
                        >
                          {active ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
                          <span>{active ? 'Deactivate' : 'Activate'}</span>
                        </button>
                        <div className="ag-auto-dropdown__sep" />
                        <button
                          type="button"
                          className="ag-auto-dropdown__item ag-auto-dropdown__item--danger"
                          onClick={() => handleDeleteSchedule(record)}
                        >
                          <TrashIcon size={14} />
                          <span>Delete</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ====================================================================
          Unified Automation Create / Edit Drawer (`AutomationDrawer.tsx`)
          ==================================================================== */}
      {drawerState && (
        <AutomationModalDrawer
          baseUrl={baseUrl}
          projectName={projectName}
          agent={agent}
          defaultReferences={defaultReferences}
          connections={connections}
          catalogIntegrations={catalogIntegrations}
          drawerState={drawerState}
          onClose={() => setDrawerState(null)}
          onSaved={async () => {
            await fetchAutomationsData();
            setDrawerState(null);
          }}
          onOpenRunHistory={(owner, name, rec) => {
            setDrawerState(null);
            setDeliveriesDrawerState({ owner, name, record: rec });
          }}
          onRunNow={(rec, kind) => {
            if (kind === 'schedule') {
              handleRunScheduleNow(rec);
            } else {
              handleRunSubscriptionNow(rec);
            }
          }}
        />
      )}

      {/* ====================================================================
          TriggerDeliveriesDrawer (`Run history` & `DeliveryDetails`)
          ==================================================================== */}
      {deliveriesDrawerState && (
        <TriggerDeliveriesModalDrawer
          baseUrl={baseUrl}
          state={deliveriesDrawerState}
          onClose={() => setDeliveriesDrawerState(null)}
          onReplayInChat={(delivery) => {
            const msg = getScheduleMessagePreview(delivery.data?.inputs);
            const label = deliveriesDrawerState.name || delivery.data?.event_key || 'trigger';
            const text = msg.trim()
              ? msg
              : `[Replayed delivery ${delivery.event_id} · ${label}]\n${JSON.stringify(
                  delivery.data?.event?.attributes || delivery.data?.inputs || {},
                  null,
                  2
                )}`;
            setDeliveriesDrawerState(null);
            onSimulateRunInChat?.(text);
          }}
        />
      )}
    </>
  );
}

/* ==========================================================================
   5. Unified Automation Create / Edit Drawer Component
      Exact port of:
      - `AutomationDrawer.tsx`
      - `AutomationCreateBody.tsx` & `AutomationDetailBody.tsx`
      - `AutomationRunsWhenField.tsx` & `ScheduleBuilderField.tsx`
      - `EventPickerPanel.tsx` & `AutomationInstructionField.tsx`
   ========================================================================== */

function AutomationModalDrawer({
  baseUrl,
  projectName,
  agent,
  defaultReferences,
  connections,
  catalogIntegrations,
  drawerState,
  onClose,
  onSaved,
  onOpenRunHistory,
  onRunNow,
}) {
  const isEdit = drawerState.mode === 'edit';
  const existingRecord = drawerState.record || null;

  const [kind, setKind] = useState(() => drawerState.kind || 'schedule');
  const [name, setName] = useState(() => existingRecord?.name || '');
  const [isActive, setIsActive] = useState(() =>
    existingRecord ? isEntityActive(existingRecord) : true
  );

  // Schedule builder state
  const initialCron =
    existingRecord && drawerState.kind === 'schedule'
      ? existingRecord.data?.schedule || DEFAULT_CRON
      : DEFAULT_CRON;
  const [cron, setCron] = useState(initialCron);
  const [builder, setBuilder] = useState(() => cronToBuilder(initialCron).state);
  const [newTimeDraft, setNewTimeDraft] = useState('14:00');

  // Event subscription state
  const [selectedAppKey, setSelectedAppKey] = useState(() => {
    if (existingRecord && drawerState.kind === 'event') {
      const evKey = existingRecord.data?.event_key || '';
      return evKey.split('_')[0]?.toLowerCase() || 'github';
    }
    return 'github';
  });
  const [connectionId, setConnectionId] = useState(
    () => existingRecord?.connection_id || ''
  );
  const [eventKey, setEventKey] = useState(
    () => (drawerState.kind === 'event' ? existingRecord?.data?.event_key || '' : '')
  );
  const [triggerConfig, setTriggerConfig] = useState(
    () => existingRecord?.data?.trigger_config || {}
  );
  const [includeEvent, setIncludeEvent] = useState(() =>
    existingRecord?.data?.include_event !== undefined
      ? Boolean(existingRecord.data.include_event)
      : true
  );
  const [appEvents, setAppEvents] = useState([]);
  const [eventDetail, setEventDetail] = useState(null);

  // Instruction message template state
  const [instructionText, setInstructionText] = useState(() => {
    if (existingRecord?.data?.inputs_fields) {
      return getScheduleMessagePreview(existingRecord.data.inputs_fields);
    }
    return '';
  });

  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);

  // Fetch events for selectedAppKey when in 'event' mode
  useEffect(() => {
    if (kind !== 'event' || !baseUrl || !selectedAppKey) return;
    let cancelled = false;
    fetch(
      `${baseUrl}/catalog/providers/composio/integrations/${encodeURIComponent(
        selectedAppKey
      )}/events/`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && Array.isArray(d?.events)) {
          setAppEvents(d.events);
          if (!eventKey && d.events[0]?.key) {
            setEventKey(d.events[0].key);
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [kind, baseUrl, selectedAppKey, eventKey]);

  // Ensure connectionId is resolved for selectedAppKey
  useEffect(() => {
    if (kind !== 'event') return;
    const matchingConn = connections.find(
      (c) => String(c.integration_key || '').toLowerCase() === selectedAppKey
    );
    if (matchingConn?.id) {
      setConnectionId(matchingConn.id);
    } else if (!connectionId) {
      setConnectionId(`conn_${selectedAppKey}_default`);
    }
  }, [kind, selectedAppKey, connections, connectionId]);

  // Fetch event detail schema (trigger_config & payload) for selected eventKey
  useEffect(() => {
    if (kind !== 'event' || !baseUrl || !selectedAppKey || !eventKey) {
      setEventDetail(null);
      return;
    }
    let cancelled = false;
    fetch(
      `${baseUrl}/catalog/providers/composio/integrations/${encodeURIComponent(
        selectedAppKey
      )}/events/${encodeURIComponent(eventKey)}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) {
          setEventDetail(d?.event || null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [kind, baseUrl, selectedAppKey, eventKey]);

  // Sync builder -> cron
  const updateBuilder = useCallback((nextBuilder) => {
    setBuilder(nextBuilder);
    const nextCron = builderToCron(nextBuilder);
    setCron(nextCron);
  }, []);

  const selectCadence = useCallback(
    (nextCadence) => {
      if (nextCadence === builder.cadence) return;
      if (nextCadence === 'custom') {
        updateBuilder({ ...builder, cadence: 'custom', cron: builderToCron(builder) });
        return;
      }
      updateBuilder({ ...builder, cadence: nextCadence });
    },
    [builder, updateBuilder]
  );

  const scheduleValidation = useMemo(() => validateSchedule(cron), [cron]);
  const scheduleSummary = useMemo(
    () => (scheduleValidation.valid ? summarizeSchedule(builder) : cron),
    [scheduleValidation.valid, builder, cron]
  );
  const nextRunLine = useMemo(
    () => (scheduleValidation.valid ? formatNextRun(cron, builder) : ''),
    [scheduleValidation.valid, cron, builder]
  );

  const runsWhenSummary =
    kind === 'schedule' ? scheduleSummary : eventPhrase(eventKey || 'event');
  const generatedName = useMemo(() => {
    const agentLabel = agent?.name || 'Agent';
    return `${runsWhenSummary} — ${agentLabel}`;
  }, [runsWhenSummary, agent?.name]);

  const eventFields = useMemo(
    () => eventFieldsFromSchema(eventDetail?.payload),
    [eventDetail?.payload]
  );

  const filterProperties = useMemo(() => {
    const props = eventDetail?.trigger_config?.properties;
    if (!props || typeof props !== 'object') return [];
    const reqSet = new Set(
      Array.isArray(eventDetail?.trigger_config?.required)
        ? eventDetail.trigger_config.required
        : []
    );
    return Object.entries(props).map(([key, schema]) => ({
      key,
      title: schema?.title || key,
      description: schema?.description || '',
      required: reqSet.has(key),
    }));
  }, [eventDetail]);

  const missingErrors = useMemo(() => {
    const errs = { runsWhen: '', instruction: '' };
    if (kind === 'schedule') {
      if (!scheduleValidation.valid) {
        errs.runsWhen = scheduleValidation.error || 'Invalid cron schedule';
      }
    } else {
      if (!eventKey) {
        errs.runsWhen = 'Choose the event this automation runs on';
      } else {
        const missingReq = filterProperties.find(
          (f) => f.required && !String(triggerConfig?.[f.key] || '').trim()
        );
        if (missingReq) {
          errs.runsWhen = `Required event filter missing: ${missingReq.title}`;
        }
      }
    }
    if (!instructionText.trim()) {
      errs.instruction = 'Write the instruction message for the agent';
    }
    return errs;
  }, [kind, scheduleValidation, eventKey, filterProperties, triggerConfig, instructionText]);

  const hasErrors = Boolean(missingErrors.runsWhen || missingErrors.instruction);

  const handleSave = async () => {
    if (saving) return;
    if (hasErrors) {
      setAttempted(true);
      return;
    }
    if (!baseUrl) return;
    setSaving(true);
    try {
      const effectiveName = name.trim() || generatedName;
      const inputsFields = buildInputsFieldsFromTemplate(instructionText, kind === 'event');

      if (kind === 'schedule') {
        const payload = {
          ...(isEdit && existingRecord?.id ? { id: existingRecord.id } : {}),
          name: effectiveName,
          description: existingRecord?.description || null,
          flags: { is_active: isActive },
          data: {
            event_key: SCHEDULE_EVENT_KEY,
            schedule: cron.trim(),
            inputs_fields: inputsFields,
            references: existingRecord?.data?.references || defaultReferences,
          },
        };
        const url =
          isEdit && existingRecord?.id
            ? `${baseUrl}/schedules/${encodeURIComponent(existingRecord.id)}`
            : `${baseUrl}/schedules/`;
        await fetch(url, {
          method: isEdit ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ schedule: payload }),
        });
      } else {
        const payload = {
          ...(isEdit && existingRecord?.id ? { id: existingRecord.id } : {}),
          name: effectiveName,
          description: existingRecord?.description || null,
          connection_id: connectionId || `conn_${selectedAppKey}_default`,
          flags: { is_active: isActive, is_valid: true },
          data: {
            event_key: eventKey,
            trigger_config: triggerConfig,
            inputs_fields: inputsFields,
            include_event: includeEvent,
            references: existingRecord?.data?.references || defaultReferences,
          },
        };
        const url =
          isEdit && existingRecord?.id
            ? `${baseUrl}/subscriptions/${encodeURIComponent(existingRecord.id)}`
            : `${baseUrl}/subscriptions/`;
        await fetch(url, {
          method: isEdit ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subscription: payload }),
        });
      }
      await onSaved?.();
    } finally {
      setSaving(false);
    }
  };

  const appsList = useMemo(() => catalogIntegrations, [catalogIntegrations]);

  const renderedPreview = useMemo(() => {
    if (kind !== 'event') return null;
    if (!instructionText.trim() && !includeEvent) return null;
    return renderEventMessagePreview(
      instructionText,
      eventDetail?.sampleEvent || {
        event_type: eventKey || 'EVENT',
        attributes: { repo: `80degrees/${projectName}`, author: 'founder' },
      },
      includeEvent
    );
  }, [kind, instructionText, includeEvent, eventDetail, eventKey, projectName]);

  return (
    <div className="ag-spec-modal-backdrop" onClick={onClose}>
      <div className="ag-spec-modal ag-auto-drawer" onClick={(e) => e.stopPropagation()}>
        {/* Drawer Header */}
        <div className="ag-spec-modal__header">
          <div className="ag-auto-drawer__header-title">
            <span>{isEdit ? 'Automation' : 'New automation'}</span>
            {agent?.name && (
              <>
                <span className="ag-auto-drawer__header-sep">·</span>
                <span className="ag-auto-drawer__header-agent">{agent.name}</span>
              </>
            )}
          </div>
          <button type="button" className="ag-spec-modal__close" onClick={onClose}>
            ×
          </button>
        </div>

        {/* Drawer Body */}
        <div className="ag-auto-drawer__body">
          {/* Title & Active Switch / Run Now Row */}
          <div className="ag-auto-drawer__title-row">
            <input
              type="text"
              className="ag-auto-drawer__name-input"
              placeholder={generatedName}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <div className="ag-auto-drawer__title-actions">
              {isEdit && existingRecord && (
                <button
                  type="button"
                  className="ag-spec-inline-form__btn"
                  onClick={() => onRunNow?.(existingRecord, kind)}
                >
                  <PlayIcon size={12} />
                  <span>Run now</span>
                </button>
              )}
              <label className="ag-auto-switch">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                />
                <span className="ag-auto-switch__track" />
                <span className="ag-auto-switch__label">{isActive ? 'On' : 'Off'}</span>
              </label>
            </div>
          </div>

          {/* Field 1: Runs when (`AutomationRunsWhenField`) */}
          <div className="ag-auto-field">
            <div className="ag-auto-field__header">
              <span className="ag-auto-field__label">Runs when</span>
              <span className="ag-auto-field__summary">{runsWhenSummary}</span>
            </div>

            <div className="ag-auto-runs-when-box">
              {/* ScheduleBuilderPanel */}
              <div className="ag-auto-schedule-builder">
                  <div className="ag-auto-chip-row">
                    <span className="ag-auto-chip-row__label">Cadence</span>
                    <div className="ag-auto-chip-row__chips">
                      {CADENCES.map((c) => (
                        <button
                          key={c.value}
                          type="button"
                          className={`ag-auto-chip ${
                            builder.cadence === c.value ? 'is-active' : ''
                          }`}
                          onClick={() => selectCadence(c.value)}
                        >
                          {c.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {builder.cadence === 'hourly' && (
                    <>
                      <div className="ag-auto-chip-row">
                        <span className="ag-auto-chip-row__label">Every</span>
                        <div className="ag-auto-chip-row__chips">
                          {HOUR_INTERVALS.map((n) => (
                            <button
                              key={n}
                              type="button"
                              className={`ag-auto-chip ${
                                builder.everyNHours === n ? 'is-active' : ''
                              }`}
                              onClick={() =>
                                updateBuilder({ ...builder, everyNHours: n })
                              }
                            >
                              {n}h
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="ag-auto-chip-row">
                        <span className="ag-auto-chip-row__label">At minute</span>
                        <div className="ag-auto-chip-row__chips">
                          {MINUTE_CHIPS.map((m) => (
                            <button
                              key={m}
                              type="button"
                              className={`ag-auto-chip ${
                                (builder.times?.[0]?.minute ?? 0) === m ? 'is-active' : ''
                              }`}
                              onClick={() =>
                                updateBuilder({
                                  ...builder,
                                  times: [{ hour: 0, minute: m }],
                                })
                              }
                            >
                              :{pad2(m)}
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}

                  {builder.cadence === 'weekly' && (
                    <div className="ag-auto-chip-row">
                      <span className="ag-auto-chip-row__label">Days</span>
                      <div className="ag-auto-chip-row__chips">
                        {WEEKDAY_CHIPS.map((d) => {
                          const active = builder.weekdays.includes(d.value);
                          return (
                            <button
                              key={d.value}
                              type="button"
                              className={`ag-auto-chip ${active ? 'is-active' : ''}`}
                              onClick={() => {
                                const exists = builder.weekdays.includes(d.value);
                                const nextDays = exists
                                  ? builder.weekdays.length > 1
                                    ? builder.weekdays.filter((v) => v !== d.value)
                                    : builder.weekdays
                                  : [...builder.weekdays, d.value];
                                updateBuilder({ ...builder, weekdays: nextDays });
                              }}
                            >
                              {d.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {builder.cadence === 'monthly' && (
                    <div className="ag-auto-chip-row">
                      <span className="ag-auto-chip-row__label">Days of the month</span>
                      <div className="ag-auto-dom-grid">
                        {DAYS_OF_MONTH.map((d) => {
                          const active = builder.daysOfMonth.includes(d);
                          return (
                            <button
                              key={d}
                              type="button"
                              className={`ag-auto-dom-btn ${active ? 'is-active' : ''}`}
                              onClick={() => {
                                const exists = builder.daysOfMonth.includes(d);
                                const nextDom = exists
                                  ? builder.daysOfMonth.length > 1
                                    ? builder.daysOfMonth.filter((v) => v !== d)
                                    : builder.daysOfMonth
                                  : [...builder.daysOfMonth, d];
                                updateBuilder({ ...builder, daysOfMonth: nextDom });
                              }}
                            >
                              {d}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {(builder.cadence === 'daily' ||
                    builder.cadence === 'weekly' ||
                    builder.cadence === 'monthly') && (
                    <div className="ag-auto-chip-row">
                      <span className="ag-auto-chip-row__label">At (UTC)</span>
                      <div className="ag-auto-times-row">
                        {(builder.times || []).map((t, idx) => {
                          const label = `${pad2(t.hour)}:${pad2(t.minute)}`;
                          return (
                            <span key={`${label}-${idx}`} className="ag-auto-time-chip">
                              <span>{label}</span>
                              {builder.times.length > 1 && (
                                <button
                                  type="button"
                                  className="ag-auto-time-chip__rm"
                                  onClick={() =>
                                    updateBuilder({
                                      ...builder,
                                      times: builder.times.filter((_, i) => i !== idx),
                                    })
                                  }
                                >
                                  ×
                                </button>
                              )}
                            </span>
                          );
                        })}
                        <div className="ag-auto-time-add">
                          <input
                            type="time"
                            className="ag-auto-time-input"
                            value={newTimeDraft}
                            onChange={(e) => setNewTimeDraft(e.target.value)}
                          />
                          <button
                            type="button"
                            className="ag-auto-chip"
                            onClick={() => {
                              const m = /^(\d{2}):(\d{2})$/.exec(newTimeDraft);
                              if (!m) return;
                              const h = Number(m[1]);
                              const min = Number(m[2]);
                              if (
                                !builder.times.some((t) => t.hour === h && t.minute === min)
                              ) {
                                updateBuilder({
                                  ...builder,
                                  times: [...builder.times, { hour: h, minute: min }],
                                });
                              }
                            }}
                          >
                            + Add time
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {builder.cadence === 'custom' && (
                    <div className="ag-auto-chip-row">
                      <span className="ag-auto-chip-row__label">
                        5-field UTC cron (minute hour day month weekday)
                      </span>
                      <input
                        type="text"
                        className="ag-spec-inline-form__input ag-auto-mono-input"
                        value={cron}
                        onChange={(e) => {
                          setCron(e.target.value);
                          setBuilder((b) => ({ ...b, cadence: 'custom', cron: e.target.value }));
                        }}
                        placeholder="0 9 * * 1,2,3,4,5"
                      />
                    </div>
                  )}

                  {nextRunLine && (
                    <div className="ag-auto-next-run">
                      <ClockIcon size={13} />
                      <span>{nextRunLine}</span>
                    </div>
                  )}
              </div>
            </div>

            {attempted && missingErrors.runsWhen && (
              <span className="ag-auto-field__error">{missingErrors.runsWhen}</span>
            )}
          </div>

          {/* Field 2: Instruction (`AutomationInstructionField`) */}
          <div className="ag-auto-field">
            <div className="ag-auto-field__header">
              <span className="ag-auto-field__label">Instruction</span>
              <span className="ag-auto-field__summary">What the agent is told on every run</span>
            </div>

            <textarea
              className="ag-spec-modal__textarea"
              rows={4}
              placeholder="e.g. Compile our daily executive status rollup and flag any blocked tasks..."
              value={instructionText}
              onChange={(e) => setInstructionText(e.target.value)}
            />
            {attempted && missingErrors.instruction && (
              <span className="ag-auto-field__error">{missingErrors.instruction}</span>
            )}
          </div>

          {/* Run History Card in Edit Mode (`AutomationRunHistoryCard`) */}
          {isEdit && existingRecord && (
            <button
              type="button"
              className="ag-auto-history-card"
              onClick={() =>
                onOpenRunHistory?.(
                  {
                    kind: kind === 'schedule' ? 'schedule' : 'subscription',
                    id: existingRecord.id,
                  },
                  existingRecord.name || generatedName,
                  existingRecord
                )
              }
            >
              <div className="ag-auto-history-card__left">
                <HistoryIcon size={16} />
                <div>
                  <div className="ag-auto-history-card__title">Run history</div>
                  <div className="ag-auto-history-card__sub">
                    Inspect past deliveries, event payloads, and agent outputs
                  </div>
                </div>
              </div>
              <span className="ag-auto-history-card__arrow">→</span>
            </button>
          )}
        </div>

        {/* Drawer Footer */}
        <div className="ag-spec-modal__footer">
          <button type="button" className="ag-spec-inline-form__btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
            onClick={handleSave}
            disabled={saving}
          >
            {saving
              ? 'Saving…'
              : isEdit
              ? 'Save changes'
              : 'Create automation'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================
   6. TriggerDeliveriesDrawer (`Run history` & `DeliveryDetails`)
      Exact port of:
      - `TriggerDeliveriesDrawer.tsx`
      - `DeliveryDetails.tsx`
   ========================================================================== */

function TriggerDeliveriesModalDrawer({ baseUrl, state, onClose, onReplayInChat }) {
  const [deliveries, setDeliveries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [selectedDelivery, setSelectedDelivery] = useState(null);
  const [copiedId, setCopiedId] = useState(null);

  const fetchDeliveries = useCallback(async () => {
    if (!baseUrl || !state?.owner?.id) return;
    setLoading(true);
    try {
      const filter =
        state.owner.kind === 'schedule'
          ? { schedule_id: state.owner.id }
          : { subscription_id: state.owner.id };
      const res = await fetch(`${baseUrl}/deliveries/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ delivery: filter }),
      });
      if (res.ok) {
        const d = await res.json();
        const list = Array.isArray(d?.deliveries) ? d.deliveries : [];
        setDeliveries(list);
        if (list.length > 0 && !selectedDelivery) {
          setSelectedDelivery(list[0]);
        }
      }
    } catch {}
    setLoading(false);
  }, [baseUrl, state?.owner?.id, state?.owner?.kind, selectedDelivery]);

  useEffect(() => {
    fetchDeliveries();
  }, [fetchDeliveries]);

  const copyText = (text) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(text);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="ag-spec-modal-backdrop" onClick={onClose}>
      <div className="ag-spec-modal ag-auto-deliveries-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="ag-spec-modal__header">
          <div className="ag-auto-drawer__header-title">
            <span>Run history</span>
            {state?.name && (
              <>
                <span className="ag-auto-drawer__header-sep">·</span>
                <span className="ag-auto-drawer__header-agent">{state.name}</span>
              </>
            )}
          </div>
          <button type="button" className="ag-spec-modal__close" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="ag-auto-deliveries-split">
          {/* Left Deliveries Table / List */}
          <div className="ag-auto-deliveries-list">
            <div className="ag-auto-deliveries-list__meta">
              {loading
                ? 'Loading runs…'
                : `${deliveries.length} ${deliveries.length === 1 ? 'run' : 'runs'} recorded`}
            </div>
            {deliveries.length === 0 && !loading ? (
              <div className="ag-auto-deliveries-empty">
                No deliveries recorded yet for this automation.
              </div>
            ) : (
              deliveries.map((del) => {
                const statusMsg = del.status?.message || del.status?.type || 'success';
                const isSelected = selectedDelivery?.id === del.id;
                return (
                  <div
                    key={del.id}
                    role="button"
                    tabIndex={0}
                    className={`ag-auto-delivery-row ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => setSelectedDelivery(del)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedDelivery(del);
                      }
                    }}
                  >
                    <div className="ag-auto-delivery-row__top">
                      <span
                        className={`ag-auto-status-badge ag-auto-status-badge--${statusMsg.toLowerCase()}`}
                      >
                        {statusMsg}
                      </span>
                      <span className="ag-auto-delivery-row__time">
                        {del.created_at
                          ? new Date(del.created_at).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : '-'}
                      </span>
                    </div>
                    <div className="ag-auto-delivery-row__event">{del.event_id}</div>
                    <div className="ag-auto-delivery-row__summary">
                      {del.data?.error ||
                        del.data?.result?.summary ||
                        JSON.stringify(del.data?.result || {})}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Right DeliveryDetails Inspector */}
          <div className="ag-auto-delivery-detail">
            {selectedDelivery ? (
              <>
                <div className="ag-auto-delivery-detail__header">
                  <span className="ag-auto-delivery-detail__title">Delivery Details</span>
                  <button
                    type="button"
                    className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                    onClick={() => onReplayInChat?.(selectedDelivery)}
                  >
                    <PlayIcon size={12} />
                    <span>Run in playground</span>
                  </button>
                </div>

                <div className="ag-auto-detail-grid">
                  <div className="ag-auto-detail-row">
                    <span className="ag-auto-detail-row__label">Delivery ID</span>
                    <span className="ag-auto-detail-row__val">
                      <code>{selectedDelivery.id}</code>
                      <button
                        type="button"
                        className="ag-auto-copy-btn"
                        onClick={() => copyText(selectedDelivery.id)}
                      >
                        {copiedId === selectedDelivery.id ? 'Copied' : 'Copy'}
                      </button>
                    </span>
                  </div>

                  <div className="ag-auto-detail-row">
                    <span className="ag-auto-detail-row__label">Event ID</span>
                    <span className="ag-auto-detail-row__val">
                      <code>{selectedDelivery.event_id}</code>
                      <button
                        type="button"
                        className="ag-auto-copy-btn"
                        onClick={() => copyText(selectedDelivery.event_id)}
                      >
                        {copiedId === selectedDelivery.event_id ? 'Copied' : 'Copy'}
                      </button>
                    </span>
                  </div>

                  <div className="ag-auto-detail-row">
                    <span className="ag-auto-detail-row__label">Status</span>
                    <span className="ag-auto-detail-row__val">
                      <span
                        className={`ag-auto-status-badge ag-auto-status-badge--${(
                          selectedDelivery.status?.message || 'success'
                        ).toLowerCase()}`}
                      >
                        {selectedDelivery.status?.type || 'success'} (
                        {selectedDelivery.status?.code || '200'})
                      </span>
                    </span>
                  </div>

                  <div className="ag-auto-detail-row">
                    <span className="ag-auto-detail-row__label">When</span>
                    <span className="ag-auto-detail-row__val">
                      {selectedDelivery.created_at
                        ? new Date(selectedDelivery.created_at).toLocaleString()
                        : '-'}
                    </span>
                  </div>

                  <div className="ag-auto-detail-row ag-auto-detail-row--block">
                    <span className="ag-auto-detail-row__label">Event Payload</span>
                    <pre className="ag-auto-detail-pre">
                      {JSON.stringify(selectedDelivery.data?.event || {}, null, 2)}
                    </pre>
                  </div>

                  <div className="ag-auto-detail-row ag-auto-detail-row--block">
                    <span className="ag-auto-detail-row__label">Inputs</span>
                    <pre className="ag-auto-detail-pre">
                      {JSON.stringify(selectedDelivery.data?.inputs || {}, null, 2)}
                    </pre>
                  </div>

                  <div className="ag-auto-detail-row ag-auto-detail-row--block">
                    <span className="ag-auto-detail-row__label">Result</span>
                    <pre className="ag-auto-detail-pre">
                      {JSON.stringify(selectedDelivery.data?.result || {}, null, 2)}
                    </pre>
                  </div>
                </div>
              </>
            ) : (
              <div className="ag-auto-deliveries-empty">
                Select a delivery run on the left to inspect its payload and output.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
