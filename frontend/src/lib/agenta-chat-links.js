import { Marked } from 'marked';

/**
 * Agenta Chat Link Gate, File Candidate Resolver, Tool Path Normalizer & External Link Opener.
 * Mirrors Agenta's `chatFileLinkGate.ts`, `chatFileRefs.tsx`, `fileActivity.ts`, `driveLinks.ts`,
 * and `turnFileList.ts`.
 */

const AGENT_FILES_DIR = 'agent-files';
const AGENT_MOUNT_SUFFIX = '-agent';
const PROBE_ORIGIN = 'http://link-gate.invalid';
const PROBE_HOST = 'link-gate.invalid';

const KNOWN_FILE_EXTENSIONS = new Set([
  'md',
  'mdx',
  'markdown',
  'json',
  'jsonl',
  'csv',
  'tsv',
  'html',
  'htm',
  'txt',
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'ico',
  'avif',
  'mp4',
  'webm',
  'mov',
  'mp3',
  'wav',
  'ogg',
  'm4a',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'css',
  'scss',
  'less',
  'py',
  'rb',
  'rs',
  'go',
  'java',
  'kt',
  'swift',
  'c',
  'cpp',
  'h',
  'hpp',
  'sh',
  'bash',
  'zsh',
  'yml',
  'yaml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'sql',
  'graphql',
  'gql',
  'xml',
  'zip',
  'tar',
  'gz',
  'tgz',
  'xlsx',
  'xls',
  'docx',
  'doc',
  'pptx',
  'ppt',
  'log',
]);

// Common code identifiers that end with a token matching an extension (e.g. `console.log`)
const NON_FILE_CODE_TOKENS = new Set([
  'console.log',
  'math.log',
  'np.log',
  'window.doc',
  'document.doc',
  'req.body.json',
  'res.json',
  'response.json',
  'request.json',
  'r.json',
]);

function asBrowserReadsIt(value) {
  const stripped = String(value || '').replace(/[\t\n\r]/g, '');
  let start = 0;
  let end = stripped.length;
  while (start < end && stripped[start] <= ' ') start += 1;
  while (end > start && stripped[end - 1] <= ' ') end -= 1;
  return stripped.slice(start, end);
}

/**
 * True when a browser would read this href as naming a HOST rather than a path in this app (#6666).
 */
export function isProtocolRelativeHref(href) {
  if (typeof href !== 'string' || !href) return false;
  let value = href;
  for (let round = 0; round < 4; round += 1) {
    value = asBrowserReadsIt(value);
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
    if (value.replace(/\\/g, '/').startsWith('//')) return true;
    let decoded;
    try {
      decoded = decodeURIComponent(value);
    } catch {
      break;
    }
    if (decoded === value) break;
    value = decoded;
  }
  try {
    const url = new URL(value.replace(/\\/g, '/'), PROBE_ORIGIN);
    return url.host !== PROBE_HOST || url.pathname.startsWith('//');
  } catch {
    return false;
  }
}

/**
 * True when an href uses an unsafe executable scheme (`javascript:`, `vbscript:`, `data:text/html`).
 */
export function isDangerousSchemeHref(href) {
  if (typeof href !== 'string' || !href) return false;
  const cleaned = asBrowserReadsIt(href).toLowerCase();
  if (cleaned.startsWith('javascript:') || cleaned.startsWith('vbscript:')) {
    return true;
  }
  if (cleaned.startsWith('data:') && !cleaned.startsWith('data:image/')) {
    return true;
  }
  return false;
}

/**
 * True for a `scheme:` URL, a protocol-relative `//host` or a `#fragment`; false for a drive/workspace path.
 */
export function isExternalHref(href) {
  if (!href || typeof href !== 'string') return true;
  const cleaned = asBrowserReadsIt(href);
  if (!cleaned) return true;
  return /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(cleaned);
}

/**
 * Undo percent-encoding on a drive path.
 */
export function decodeDriveHref(href) {
  if (typeof href !== 'string') return '';
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

function sandboxRootEnd(segments) {
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment === 'agenta') {
      const m =
        segments[i + 1] === 'mounts'
          ? i + 1
          : segments[i + 2] === 'mounts'
          ? i + 2
          : -1;
      return m !== -1 && m + 2 < segments.length ? m + 3 : -1;
    }
  }
  return -1;
}

const PI_SKILL_SNAPSHOT_RE =
  /^(?:\/?(?:private\/)?tmp\/agenta-pi-skills|\/?var\/folders\/[^/]+\/[^/]+\/T\/agenta-pi-skills|(?:.*\/)?agents\/skills)\/[a-f0-9]{16,128}\/([a-z0-9][a-z0-9._-]*)(?:\/(.+))?$/i;

const CONTAINER_OS_REL_PREFIX_RE =
  /^(?:tmp\/agenta[\w-]*|private\/tmp|var\/(?:lib|tmp|folders)|proc|sys|etc|usr|dev|root|home\/sandbox)(?:\/|$)/i;

export function extractPiSkillRelativePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath) return null;
  const normalizedSlashes = rawPath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const match = normalizedSlashes.match(PI_SKILL_SNAPSHOT_RE);
  if (!match) return null;
  const slug = match[1];
  const subRel = (match[2] || 'SKILL.md').replace(/^\/+/, '');
  if (!slug || !subRel || subRel.split('/').includes('..')) return null;
  return `skills/${slug}/${subRel}`;
}

/**
 * Turn an Agenta tool path (`/var/lib/agenta/mounts/<scope>/<mount>/...` or cwd-relative)
 * into `{ origin: 'agent' | 'session', path }`.
 */
export function drivePathFromToolPath(toolPath) {
  if (typeof toolPath !== 'string') return null;
  const trimmed = toolPath.trim();
  if (!trimmed) return null;
  if (trimmed.charCodeAt(0) !== 47 /* "/" */) {
    const rel = trimmed.replace(/^(\.\/)+/, '').replace(/\/+$/, '');
    if (!rel) return null;
    if (rel === AGENT_FILES_DIR || rel.startsWith(`${AGENT_FILES_DIR}/`)) {
      const sub = rel.slice(AGENT_FILES_DIR.length).replace(/^\/+/, '');
      return sub ? { origin: 'agent', path: sub } : null;
    }
    return { origin: 'session', path: rel };
  }

  const cleanAbs = trimmed.replace(/^\/+|\/+$/g, '');
  if (
    cleanAbs === AGENT_FILES_DIR ||
    cleanAbs.startsWith(`${AGENT_FILES_DIR}/`)
  ) {
    const sub = cleanAbs.slice(AGENT_FILES_DIR.length).replace(/^\/+/, '');
    return sub ? { origin: 'agent', path: sub } : null;
  }

  const segments = cleanAbs.split('/');
  const rootEnd = sandboxRootEnd(segments);
  if (rootEnd === -1) return null;
  const rest = segments.slice(rootEnd).filter(Boolean).join('/');
  if (!rest) return null;
  const isAgentOrigin = segments[rootEnd - 1].endsWith(AGENT_MOUNT_SUFFIX);
  if (
    isAgentOrigin &&
    (rest === AGENT_FILES_DIR || rest.startsWith(`${AGENT_FILES_DIR}/`))
  ) {
    const sub = rest.slice(AGENT_FILES_DIR.length).replace(/^\/+/, '');
    return sub ? { origin: 'agent', path: sub } : null;
  }
  return {
    origin: isAgentOrigin ? 'agent' : 'session',
    path: rest,
  };
}

/**
 * Normalizes any file link or tool path into a clean workspace / agent-files relative path.
 */
export function normalizeChatFilePath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  let cleaned = decodeDriveHref(rawPath.trim());
  if (!cleaned || isProtocolRelativeHref(cleaned) || isExternalHref(cleaned)) {
    return '';
  }
  // Strip query string and hash/line anchors (e.g. `file.ts#L10` or `file.ts?raw=1`)
  cleaned = cleaned.split(/[?#]/)[0].trim();
  // Strip `:line-col` range suffixes if present on non-drive paths
  cleaned = cleaned.replace(/:\d+(?:[-+:,]\d+)*(?::raw)?$/, '');
  if (!cleaned) return '';

  const piSkillPath = extractPiSkillRelativePath(cleaned);
  if (piSkillPath) {
    return piSkillPath;
  }

  // If `cleaned` is an absolute container/OS path (`/tmp/...`, `/etc/...`, `/usr/...`),
  // only accept it if `drivePathFromToolPath` recognizes it as a mounted workspace/agent drive.
  if (cleaned.startsWith('/')) {
    const toolResolved = drivePathFromToolPath(cleaned);
    if (!toolResolved) return '';
    const resolvedPath =
      toolResolved.origin === 'agent'
        ? `${AGENT_FILES_DIR}/${toolResolved.path}`
        : toolResolved.path;
    return extractPiSkillRelativePath(resolvedPath) || resolvedPath;
  }

  const toolResolved = drivePathFromToolPath(cleaned);
  if (toolResolved) {
    const resolvedPath =
      toolResolved.origin === 'agent'
        ? `${AGENT_FILES_DIR}/${toolResolved.path}`
        : toolResolved.path;
    if (CONTAINER_OS_REL_PREFIX_RE.test(resolvedPath)) {
      return extractPiSkillRelativePath(resolvedPath) || '';
    }
    return extractPiSkillRelativePath(resolvedPath) || resolvedPath;
  }

  const rel = cleaned.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '');
  if (!rel || rel.split('/').includes('..') || CONTAINER_OS_REL_PREFIX_RE.test(rel)) {
    return '';
  }
  return rel;
}

/**
 * Determines whether an inline `<code>` span names a file that can be opened in the file viewer.
 * Returns the normalized path if it is a file candidate, else null.
 */
export function fileCandidate(text, knownFiles = []) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 260) return null;
  // Must not contain whitespace, newlines, or shell operators
  if (/[\s\n\r<>:"|?*;&$`]/.test(trimmed)) return null;
  if (trimmed.replace(/\\/g, '/').startsWith('//')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  if (trimmed.startsWith('-') || trimmed.endsWith('/')) return null;
  if (NON_FILE_CODE_TOKENS.has(trimmed.toLowerCase())) return null;

  const normalized = normalizeChatFilePath(trimmed);
  if (!normalized || normalized.endsWith('/')) return null;

  // 1. Check against known written/touched files from the conversation
  if (Array.isArray(knownFiles) && knownFiles.length > 0) {
    const base = normalized.split('/').pop();
    for (const kf of knownFiles) {
      if (!kf || typeof kf !== 'string') continue;
      const normKf = normalizeChatFilePath(kf) || kf.replace(/^\/+/, '');
      if (
        normKf === normalized ||
        normKf.endsWith(`/${normalized}`) ||
        (!normalized.includes('/') && normKf.split('/').pop() === base)
      ) {
        return normKf;
      }
    }
  }

  // 2. Explicit `agent-files/...` paths
  if (normalized.startsWith(`${AGENT_FILES_DIR}/`)) {
    const tail = normalized.split('/').pop() || '';
    // Ensure it looks like a file (has an extension or known uppercase doc name) rather than a bare folder
    if (tail.includes('.') || /^(?:README|LICENSE|MAKEFILE|DOCKERFILE)$/i.test(tail)) {
      return normalized;
    }
    return null;
  }

  // 3. Check file extension
  const lastSegment = normalized.split('/').pop() || '';
  const dotIdx = lastSegment.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === lastSegment.length - 1) return null;
  const ext = lastSegment.slice(dotIdx + 1).toLowerCase();
  if (!KNOWN_FILE_EXTENSIONS.has(ext)) return null;

  // Avoid matching version numbers like `v1.2.ts` or numeric decimals
  const stem = lastSegment.slice(0, dotIdx);
  if (!/[a-zA-Z]/.test(stem)) return null;

  // If there's no directory slash and extension is `.log` or `.doc` or `.ini`, require either uppercase or hyphen/underscore to avoid JS property access like `foo.log`
  if (!normalized.includes('/') && (ext === 'log' || ext === 'doc' || ext === 'ini')) {
    if (!/[-_A-Z]/.test(stem)) return null;
  }

  return normalized;
}

const MARKDOWN_LINK_RE =
  /(?<!!)\[[^\]\n]*\]\(\s*(?:<([^<>\n]+)>|((?:[^()\s<>]|\([^()\s]*\))+))(?:\s+["'][^"'\n]*["'])?\s*\)/g;
const CODE_BLOCK_OR_SPAN_RE = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/g;

/**
 * Extracts drive/workspace file paths linked in assistant markdown replies (`[label](path)`),
 * matching Agenta's `answerLinkedPaths` in `turnFileList.ts`.
 */
export function answerLinkedPaths(texts = []) {
  const paths = new Set();
  if (!Array.isArray(texts)) return [];
  for (const rawText of texts) {
    const text = typeof rawText === 'string' ? rawText : rawText?.text || '';
    if (!text) continue;
    const stripped = text.replace(CODE_BLOCK_OR_SPAN_RE, '');
    for (const match of stripped.matchAll(MARKDOWN_LINK_RE)) {
      const href = match[1] ?? match[2];
      if (!href || isExternalHref(href) || isProtocolRelativeHref(href)) continue;
      const normalized = normalizeChatFilePath(href);
      if (!normalized || normalized.endsWith('/')) continue;
      paths.add(normalized);
    }
  }
  return Array.from(paths);
}

/**
 * Opens an external URL (`http://`, `https://`, `mailto:`) reliably in Electron or Browser.
 */
export function openExternalUrl(targetUrl) {
  if (!targetUrl || typeof targetUrl !== 'string') return false;
  const trimmed = asBrowserReadsIt(targetUrl);
  if (!trimmed || isProtocolRelativeHref(trimmed) || isDangerousSchemeHref(trimmed)) {
    return false;
  }

  const normalizedUrl = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed;
  if (!/^(?:https?:|mailto:|tel:)/i.test(normalizedUrl)) {
    return false;
  }

  if (typeof window !== 'undefined') {
    if (
      typeof window.crbnDesktop?.openExternal === 'function' &&
      /^https?:/i.test(normalizedUrl)
    ) {
      window.crbnDesktop.openExternal(normalizedUrl);
      return true;
    }
    if (typeof window.require === 'function') {
      try {
        const electronMod = window.require('electron');
        if (electronMod?.shell?.openExternal) {
          electronMod.shell.openExternal(normalizedUrl);
          return true;
        }
      } catch {}
    }
    window.open(normalizedUrl, '_blank', 'noopener,noreferrer');
    return true;
  }
  return false;
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function unescapeHtmlEntities(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * Renders markdown to HTML with Agenta link gates, clickable drive file links,
 * and inline code file references.
 */
export function renderChatMarkdownHtml(content, knownFiles = []) {
  if (!content || typeof content !== 'string') return '';
  try {
    const instance = new Marked({
      gfm: true,
      breaks: true,
      renderer: {
        link(tokenOrHref, legacyTitle, legacyText) {
          const isToken = typeof tokenOrHref === 'object' && tokenOrHref !== null;
          const rawHref = isToken ? String(tokenOrHref.href ?? '') : String(tokenOrHref ?? '');
          const rawTitle = isToken ? String(tokenOrHref.title ?? '') : String(legacyTitle ?? '');
          const innerHtml = isToken
            ? this?.parser?.parseInline && Array.isArray(tokenOrHref.tokens)
              ? this.parser.parseInline(tokenOrHref.tokens)
              : escapeHtml(String(tokenOrHref.text ?? ''))
            : String(legacyText ?? '');

          if (isProtocolRelativeHref(rawHref) || isDangerousSchemeHref(rawHref)) {
            return `<span class="chat-md-blocked-link" title="Blocked URL: ${escapeHtml(
              rawHref
            )}">${innerHtml} [blocked]</span>`;
          }

          const trimmedHref = rawHref.trim();
          const isWww = /^www\.[a-z0-9.-]+\.[a-z]{2,}/i.test(trimmedHref);
          if (isExternalHref(trimmedHref) || isWww) {
            const finalHref = isWww ? `https://${trimmedHref}` : trimmedHref;
            const titleAttr = rawTitle ? ` title="${escapeHtml(rawTitle)}"` : '';
            return `<a href="${escapeHtml(
              finalHref
            )}"${titleAttr} class="chat-md-link" target="_blank" rel="noopener noreferrer" data-external-href="${escapeHtml(
              finalHref
            )}">${innerHtml}</a>`;
          }

          const normalizedFilePath = normalizeChatFilePath(decodeDriveHref(trimmedHref));
          if (normalizedFilePath) {
            const titleText = rawTitle || `Open ${normalizedFilePath}`;
            return `<a href="${escapeHtml(
              trimmedHref
            )}" class="chat-md-file-link" data-file-path="${escapeHtml(
              normalizedFilePath
            )}" title="${escapeHtml(titleText)}">${innerHtml}</a>`;
          }

          return `<span>${innerHtml}</span>`;
        },
        codespan(tokenOrText) {
          const rawText =
            typeof tokenOrText === 'object' && tokenOrText !== null
              ? String(tokenOrText.text ?? '')
              : String(tokenOrText ?? '');
          const unescaped = unescapeHtmlEntities(rawText);
          const candidate = fileCandidate(unescaped, knownFiles);
          if (candidate) {
            return `<code class="chat-md-inline-file" role="button" tabindex="0" data-file-path="${escapeHtml(
              candidate
            )}" title="Open ${escapeHtml(candidate)}">${escapeHtml(unescaped)}</code>`;
          }
          return `<code>${escapeHtml(unescaped)}</code>`;
        },
        image(tokenOrHref, legacyTitle, legacyText) {
          const isToken = typeof tokenOrHref === 'object' && tokenOrHref !== null;
          const rawSrc = isToken ? String(tokenOrHref.href ?? '') : String(tokenOrHref ?? '');
          const rawTitle = isToken ? String(tokenOrHref.title ?? '') : String(legacyTitle ?? '');
          const rawAlt = isToken ? String(tokenOrHref.text ?? '') : String(legacyText ?? '');

          if (isProtocolRelativeHref(rawSrc) || isDangerousSchemeHref(rawSrc)) {
            return `<span class="chat-md-blocked-link" title="Blocked URL: ${escapeHtml(
              rawSrc
            )}">${escapeHtml(rawAlt || 'image')} [blocked]</span>`;
          }

          const titleAttr = rawTitle ? ` title="${escapeHtml(rawTitle)}"` : '';
          return `<img src="${escapeHtml(rawSrc)}" alt="${escapeHtml(rawAlt)}"${titleAttr} />`;
        },
        html(tokenOrText) {
          const raw =
            typeof tokenOrText === 'object' && tokenOrText !== null
              ? String(tokenOrText.raw ?? tokenOrText.text ?? '')
              : String(tokenOrText ?? '');
          return escapeHtml(raw);
        },
      },
    });
    return instance.parse(content);
  } catch {
    return escapeHtml(content);
  }
}
