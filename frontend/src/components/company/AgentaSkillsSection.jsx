import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { API_BASE_URL } from '../../config';

/* ==========================================================================
   1. Agenta Skills Schemas, Validation, Embed Helpers & Upload/Download
      Exact port of `@agenta/skills` & `@agenta/entity-ui/DrillInView/SchemaControls`
   ========================================================================== */

export const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;
export const SKILL_BODY_MAX = 50_000;
export const SKILL_FILE_CONTENT_MAX = 200_000;
export const STATIC_SKILL_SLUG_PREFIX = '__ag__';

const asObj = (val) =>
  val && typeof val === 'object' && !Array.isArray(val) ? val : undefined;

const asText = (val) => (typeof val === 'string' ? val : '');

export function slugifySkillName(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SKILL_NAME_MAX)
    .replace(/-+$/g, '');
}

export function skillNameError(rawName, { touched = true } = {}) {
  if (rawName === undefined || rawName === null) return touched ? 'Required.' : undefined;
  if (typeof rawName !== 'string') return 'Must be text.';
  if (!rawName.trim()) return touched ? 'Required.' : undefined;
  if ([...rawName].length > SKILL_NAME_MAX) return `Max ${SKILL_NAME_MAX} characters.`;
  if (SKILL_NAME_PATTERN.test(rawName)) return undefined;
  if (SKILL_NAME_PATTERN.test(rawName.trim())) return 'No leading or trailing spaces.';
  return 'Lowercase, digits and hyphens only.';
}

export function skillDraftError(draft) {
  const d = asObj(draft) || {};
  const nameErr = skillNameError(d.name, { touched: true });
  if (nameErr) return nameErr;
  if (typeof d.description !== 'string' || !d.description.trim()) {
    return 'Description is required.';
  }
  if ([...d.description].length > SKILL_DESCRIPTION_MAX) {
    return `Description: max ${SKILL_DESCRIPTION_MAX} characters.`;
  }
  if (typeof d.body !== 'string' || !d.body.trim()) {
    return 'SKILL.md content is required.';
  }
  if ([...d.body].length > SKILL_BODY_MAX) {
    return `SKILL.md content: max ${SKILL_BODY_MAX} characters.`;
  }
  return undefined;
}

export function isEmbedRefSkill(skill) {
  const obj = asObj(skill);
  return Boolean(obj && '@ag.embed' in obj);
}

export function staticEmbedSlug(skill) {
  const obj = asObj(skill);
  if (!obj) return undefined;
  const refs = asObj(asObj(obj['@ag.embed'])?.['@ag.references']);
  if (!refs) return undefined;
  const slug = asObj(refs.workflow)?.slug ?? asObj(refs.workflow_revision)?.slug;
  return typeof slug === 'string' && slug ? slug : undefined;
}

export function staticEmbedWorkflowId(skill) {
  const obj = asObj(skill);
  if (!obj) return undefined;
  const refs = asObj(asObj(obj['@ag.embed'])?.['@ag.references']);
  if (!refs) return undefined;
  const id = asObj(refs.workflow)?.id ?? asObj(refs.workflow_revision)?.id;
  return typeof id === 'string' && id ? id : undefined;
}

export function staticEmbedName(skill) {
  const obj = asObj(skill);
  if (!obj) return undefined;
  if (typeof obj.name === 'string' && obj.name) return obj.name;
  const refs = asObj(asObj(obj['@ag.embed'])?.['@ag.references']);
  const wfName = asObj(refs?.workflow)?.name ?? asObj(refs?.workflow_revision)?.name;
  return typeof wfName === 'string' && wfName ? wfName : undefined;
}

export function embedRevisionVersion(skill) {
  const obj = asObj(skill);
  if (!obj) return undefined;
  const refs = asObj(asObj(obj['@ag.embed'])?.['@ag.references']);
  const version = asObj(refs?.workflow_revision)?.version;
  return typeof version === 'string' && version ? version.replace(/^v/, '') : undefined;
}

export function isStaticSkill(skill) {
  const obj = asObj(skill);
  if (!obj) return false;
  const slug = staticEmbedSlug(obj);
  if (slug && slug.startsWith(STATIC_SKILL_SLUG_PREFIX)) return true;
  return asObj(obj.flags)?.is_static === true;
}

export function buildSkillEmbedEntry(target) {
  const pinned =
    target.mode === 'pinned' && target.version != null && String(target.version).trim() !== '';
  const cleanVersion = pinned ? String(target.version).replace(/^v/, '') : undefined;
  const references = pinned
    ? {
        workflow_revision: {
          slug: target.slug,
          version: cleanVersion,
          ...(target.workflowId ? { id: target.workflowId } : {}),
        },
      }
    : {
        workflow: {
          slug: target.slug,
          ...(target.workflowId ? { id: target.workflowId } : {}),
        },
      };

  return {
    '@ag.embed': {
      '@ag.references': references,
      '@ag.selector': { path: 'parameters.skill' },
    },
    name: target.name || target.slug,
    ...(target.description ? { description: target.description } : {}),
  };
}

export function parseSkillEmbedEntry(entry) {
  const obj = asObj(entry);
  if (!obj || !isEmbedRefSkill(obj)) return undefined;
  const refs = asObj(asObj(obj['@ag.embed'])?.['@ag.references']);
  if (!refs) return undefined;
  const revisionRef = asObj(refs.workflow_revision);
  const workflowRef = asObj(refs.workflow);
  const pinned = Boolean(revisionRef);
  const ref = revisionRef ?? workflowRef;
  return {
    slug: typeof ref?.slug === 'string' ? ref.slug : undefined,
    workflowId:
      typeof workflowRef?.id === 'string'
        ? workflowRef.id
        : typeof revisionRef?.id === 'string'
        ? revisionRef.id
        : undefined,
    mode: pinned ? 'pinned' : 'latest',
    version:
      typeof revisionRef?.version === 'string'
        ? revisionRef.version.replace(/^v/, '')
        : undefined,
    name: typeof obj.name === 'string' ? obj.name : undefined,
    description: typeof obj.description === 'string' ? obj.description : undefined,
  };
}

export function skillMonogram(nameOrSlug) {
  const clean = String(nameOrSlug || 'SK')
    .replace(/^__ag__/, '')
    .trim();
  const parts = clean.split(/[-_\s]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase() || 'SK';
}

export function describeSkillRow(skill, headVersionsBySlug = {}) {
  const s = asObj(skill) || {};
  if (isStaticSkill(s)) {
    const slug = staticEmbedSlug(s);
    const name = staticEmbedName(s) || slug || 'Static skill';
    return {
      kind: 'static',
      name,
      slug,
      mono: skillMonogram(name),
      color: '#3B82F6',
      description:
        typeof s.description === 'string' && s.description
          ? s.description
          : 'Provided by Agenta — read-only',
      tags: [{ label: 'static', tone: 'neutral' }],
      locked: true,
      subtitle: 'Provided by Agenta — read-only',
    };
  }

  if (isEmbedRefSkill(s)) {
    const slug = staticEmbedSlug(s);
    const name = staticEmbedName(s) || slug || 'Skill reference';
    const pinned = embedRevisionVersion(s);
    const headVer = slug ? headVersionsBySlug[slug] : undefined;
    const hasUpdate = Boolean(pinned && headVer && headVer !== pinned);
    const tags = [];
    if (pinned) {
      tags.push({ label: `Pinned v${pinned}`, tone: 'neutral' });
    }
    if (hasUpdate) {
      tags.push({
        label: `v${headVer} available`,
        tone: 'warning',
        tooltip: `Pinned to v${pinned}; registry head is v${headVer}.`,
      });
    }
    return {
      kind: 'embed',
      name,
      slug,
      workflowId: staticEmbedWorkflowId(s),
      pinnedVersion: pinned,
      headVersion: headVer,
      mono: skillMonogram(name),
      color: '#D97706',
      description:
        typeof s.description === 'string' && s.description
          ? s.description
          : pinned
          ? `Registry skill — pinned to v${pinned}`
          : 'Registry skill — follows the latest version',
      tags,
      locked: false,
      statusTone: hasUpdate ? 'incomplete' : undefined,
      subtitle: pinned
        ? 'Registry skill — pinned to the version it was added at'
        : 'Registry skill — follows the latest version',
    };
  }

  const name = typeof s.name === 'string' && s.name ? s.name : 'Skill';
  const err = skillDraftError(s);
  return {
    kind: 'inline',
    name,
    mono: skillMonogram(name),
    color: '#7C3AED',
    description:
      typeof s.description === 'string' && s.description
        ? s.description
        : typeof s.desc === 'string' && s.desc
        ? s.desc
        : 'Inline SKILL.md package',
    tags: [{ label: 'Inline', tone: 'info' }],
    locked: false,
    statusTone: err ? 'invalid' : undefined,
    subtitle: 'Inline SKILL.md package',
  };
}

export function parseSkillMarkdown(md) {
  const clean = String(md || '').replace(/^\uFEFF/, '');
  const m = clean.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { body: clean.trim() };
  const fm = m[1] ?? '';
  const body = (m[2] ?? '').replace(/^[\r\n]+/, '').trimEnd();
  let name;
  let description;
  let disableModelInvocation = false;
  for (const line of fm.split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const k = kv[1].trim();
    const v = kv[2].trim().replace(/^["']|["']$/g, '');
    if (k === 'name' && v) name = v;
    if (k === 'description' && v) description = v;
    if (k === 'disable-model-invocation' && v === 'true') disableModelInvocation = true;
  }
  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(disableModelInvocation ? { disable_model_invocation: true } : {}),
    body,
  };
}

export function mergePastedSkill(skill, md) {
  const { name, description, disable_model_invocation, body } = parseSkillMarkdown(md);
  const next = { ...(skill || {}), body };
  if (name) next.name = name;
  if (description) next.description = description;
  if (disable_model_invocation) next.disable_model_invocation = true;
  return next;
}

export function composeSkillMarkdown(skill) {
  const s = asObj(skill) || {};
  const description = asText(s.description).replace(/\n/g, ' ').trim();
  const frontmatter = [
    '---',
    `name: ${JSON.stringify(asText(s.name))}`,
    `description: ${JSON.stringify(description)}`,
    ...(s.disable_model_invocation ? ['disable-model-invocation: true'] : []),
    '---',
  ].join('\n');
  return `${frontmatter}\n\n${asText(s.body)}\n`;
}

export function downloadSkillPackage(skill) {
  const s = asObj(skill) || {};
  if (!asText(s.name).trim() && !asText(s.body).trim()) return false;
  const md = composeSkillMarkdown(s);
  const files = Array.isArray(s.files) ? s.files.filter((f) => f && f.path) : [];
  const slug = slugifySkillName(asText(s.name)) || 'skill';

  if (files.length === 0) {
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'SKILL.md';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return true;
  }

  const bundlePayload = JSON.stringify(
    {
      name: asText(s.name),
      description: asText(s.description),
      'SKILL.md': md,
      files,
    },
    null,
    2
  );
  const blob = new Blob([bundlePayload], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slug}.skill`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return true;
}

export async function parseSkillFromBrowserFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) {
    throw new Error('No files selected.');
  }

  let skillMdText = '';
  let parsedName = '';
  let parsedDesc = '';
  let disableModelInvocation = false;
  const bundledFiles = [];

  for (const file of files) {
    const text = await file.text();
    const relPath = file.webkitRelativePath || file.name;
    if (/\.skill$/i.test(file.name)) {
      try {
        const jsonPkg = JSON.parse(text);
        if (jsonPkg && typeof jsonPkg === 'object') {
          if (typeof jsonPkg['SKILL.md'] === 'string') {
            const fm = parseSkillMarkdown(jsonPkg['SKILL.md']);
            skillMdText = fm.body;
            parsedName = jsonPkg.name || fm.name || '';
            parsedDesc = jsonPkg.description || fm.description || '';
            disableModelInvocation = Boolean(fm.disable_model_invocation);
          } else if (typeof jsonPkg.body === 'string') {
            skillMdText = jsonPkg.body;
            parsedName = jsonPkg.name || '';
            parsedDesc = jsonPkg.description || '';
          }
          if (Array.isArray(jsonPkg.files)) {
            bundledFiles.push(...jsonPkg.files);
          }
          continue;
        }
      } catch {}
    }

    if (/(^|\/)SKILL\.md$/i.test(relPath) || (files.length === 1 && /\.md$/i.test(file.name))) {
      const fm = parseSkillMarkdown(text);
      skillMdText = fm.body;
      if (fm.name) parsedName = fm.name;
      else if (!parsedName) {
        parsedName = slugifySkillName(file.name.replace(/\.(md|skill)$/i, ''));
      }
      if (fm.description) parsedDesc = fm.description;
      if (fm.disable_model_invocation) disableModelInvocation = true;
    } else {
      bundledFiles.push({
        path: relPath.replace(/^[^/]+\//, ''),
        content: text.slice(0, SKILL_FILE_CONTENT_MAX),
      });
    }
  }

  if (!skillMdText && bundledFiles.length > 0) {
    const first = bundledFiles.shift();
    const fm = parseSkillMarkdown(first.content);
    skillMdText = fm.body;
    if (fm.name) parsedName = fm.name;
    if (fm.description) parsedDesc = fm.description;
  }

  return {
    name: parsedName ? slugifySkillName(parsedName) : '',
    description: parsedDesc || '',
    body: skillMdText,
    files: bundledFiles,
    ...(disableModelInvocation ? { disable_model_invocation: true } : {}),
  };
}

/* ==========================================================================
   2. SVG Icons for Agenta Skills UI
   ========================================================================== */

const GraduationCapGlyph = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M251.76,88.94l-120-64a8,8,0,0,0-7.52,0l-120,64a8,8,0,0,0,0,14.12L32,117.87v48.42a15.91,15.91,0,0,0,4.06,10.65C49.16,191.53,78.51,216,128,216a130,130,0,0,0,48-8.76V240a8,8,0,0,0,16,0V199.51a115.63,115.63,0,0,0,27.94-22.57A15.91,15.91,0,0,0,224,166.29V117.87l27.76-14.81a8,8,0,0,0,0-14.12ZM128,200c-43.27,0-68.72-21.14-80-33.71V126.4l76.24,40.66a8,8,0,0,0,7.52,0L176,143.47v46.34C163.4,195.69,147.52,200,128,200Zm80-33.75a97.83,97.83,0,0,1-16,14.25V134.93l16-8.53ZM188,118.94l-.22-.13-56-29.87a8,8,0,0,0-7.52,14.12L171,128l-43,22.93L25,96,128,41.07,231,96Z" />
  </svg>
);

const SparkleGlyph = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M197.58,129.06l-51.61-19-19-51.65a15.92,15.92,0,0,0-29.88,0L78.07,110l-51.65,19a15.92,15.92,0,0,0,0,29.88L78,178l19,51.62a15.92,15.92,0,0,0,29.88,0l19-51.61,51.65-19a15.92,15.92,0,0,0,0-29.88ZM140.39,163a15.87,15.87,0,0,0-9.43,9.43l-19,51.46L93,172.39A15.87,15.87,0,0,0,83.61,163h0L32.15,144l51.46-19A15.87,15.87,0,0,0,93,115.61l19-51.46,19,51.46a15.87,15.87,0,0,0,9.43,9.43l51.46,19ZM144,40a8,8,0,0,1,8-8h16V16a8,8,0,0,1,16,0V32h16a8,8,0,0,1,0,16H184V64a8,8,0,0,1-16,0V48H152A8,8,0,0,1,144,40ZM248,88a8,8,0,0,1-8,8h-8v8a8,8,0,0,1-16,0V96h-8a8,8,0,0,1,0-16h8V72a8,8,0,0,1,16,0v8h8A8,8,0,0,1,248,88Z" />
  </svg>
);

const PlusGlyph = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const CheckGlyph = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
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

const CaretDownGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const DownloadGlyph = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

const UploadGlyph = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="17 8 12 3 7 8" />
    <line x1="12" y1="3" x2="12" y2="15" />
  </svg>
);

const FileGlyph = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
  </svg>
);

const SlidersGlyph = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M40,88H73a32,32,0,0,0,62,0h81a8,8,0,0,0,0-16H135a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16Zm64-24A16,16,0,1,1,88,80,16,16,0,0,1,104,64ZM216,168H199a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16h97a32,32,0,0,0,62,0h17a8,8,0,0,0,0-16Zm-48,24a16,16,0,1,1,16-16A16,16,0,0,1,168,192Z" />
  </svg>
);

const LightningGlyph = ({ size = 11 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M215.79,118.17a8,8,0,0,0-5-5.66L153.18,90.9l14.66-73.33a8,8,0,0,0-13.69-7l-112,120a8,8,0,0,0,3,13l57.63,21.61L88.16,238.43a8,8,0,0,0,13.69,7l112-120A8,8,0,0,0,215.79,118.17Z" />
  </svg>
);

const GitBranchGlyph = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <line x1="6" y1="3" x2="6" y2="15" />
    <circle cx="18" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M18 9a9 9 0 0 1-9 9" />
  </svg>
);

/* ==========================================================================
   3. SkillFormView (2-Pane Folder Layout: Left Files Rail + Right Editor)
      Mirrors Agenta's `SkillFormView.tsx` & `SkillUploadZone.tsx`
   ========================================================================== */

export function SkillFormView({
  value,
  onChange,
  disabled = false,
  showMissing = false,
  downloadable = false,
}) {
  const skill = asObj(value) || {};
  const files = Array.isArray(skill.files) ? skill.files : [];
  const [selected, setSelected] = useState('skill'); // 'skill' | number
  const [nameTouched, setNameTouched] = useState(() => Boolean(asText(skill.name).trim()));
  const [advancedOpen, setAdvancedOpen] = useState(
    () => Boolean(skill.disable_model_invocation) || Boolean(skill.allow_executable_files)
  );
  const [mdViewMode, setMdViewMode] = useState('edit'); // 'edit' | 'preview'
  const [dragOver, setDragOver] = useState(false);
  const [uploadErr, setUploadErr] = useState(null);
  const fileInputRef = useRef(null);

  const name = asText(skill.name);
  const description = asText(skill.description);
  const body = asText(skill.body);

  const rawNameErr = skillNameError(skill.name, { touched: nameTouched || showMissing });
  const nameSuggestion = rawNameErr && name.trim() ? slugifySkillName(name) : '';
  const showNameSuggestion = Boolean(nameSuggestion) && nameSuggestion !== name;
  const descMissing = showMissing && !description.trim();
  const bodyMissing = showMissing && !body.trim();

  const setField = (key, fieldVal) => {
    const next = { ...skill };
    if (fieldVal === undefined || fieldVal === null || fieldVal === '' || fieldVal === false) {
      delete next[key];
    } else {
      next[key] = fieldVal;
    }
    onChange(next);
  };

  const setFiles = (nextFiles) => {
    const next = { ...skill };
    if (nextFiles.length > 0) next.files = nextFiles;
    else delete next.files;
    onChange(next);
  };

  const handleAddFile = () => {
    const nextFiles = [...files, { path: `scripts/helper-${files.length + 1}.py`, content: '' }];
    setFiles(nextFiles);
    setSelected(files.length);
  };

  const handleRemoveFile = (index) => {
    const nextFiles = files.filter((_, i) => i !== index);
    setFiles(nextFiles);
    setSelected((cur) => {
      if (cur === 'skill') return 'skill';
      if (cur === index) return 'skill';
      return cur > index ? cur - 1 : cur;
    });
  };

  const updateFileAt = (index, patch) => {
    setFiles(files.map((f, i) => (i === index ? { ...f, ...patch } : f)));
  };

  const applyParsedUpload = useCallback(
    (parsed) => {
      const next = { ...skill };
      if (parsed.name) next.name = parsed.name;
      if (parsed.description) next.description = parsed.description;
      setNameTouched(true);
      next.body = parsed.body || '';
      if (Array.isArray(parsed.files) && parsed.files.length > 0) {
        next.files = parsed.files;
      } else {
        delete next.files;
      }
      if (parsed.disable_model_invocation) {
        next.disable_model_invocation = true;
        setAdvancedOpen(true);
      }
      onChange(next);
      setSelected('skill');
    },
    [skill, onChange]
  );

  // Global SKILL.md YAML frontmatter paste handler
  const skillRef = useRef(skill);
  skillRef.current = skill;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    if (disabled) return undefined;
    const onPaste = (e) => {
      const el = e.target;
      if (
        el &&
        (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
      ) {
        return;
      }
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!/^\uFEFF?---\r?\n/.test(text)) return;
      e.preventDefault();
      onChangeRef.current(mergePastedSkill(skillRef.current, text));
      setSelected('skill');
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [disabled]);

  const activeFile = typeof selected === 'number' ? files[selected] : undefined;
  const showSkillMd = selected === 'skill' || !activeFile;

  return (
    <div className="ag-skill-form">
      {/* Left Rail: Pinned SKILL.md + Supporting Files + Upload Zone */}
      <div className="ag-skill-form__rail">
        <div className="ag-skill-form__rail-header">
          <span className="ag-skill-form__rail-title">Files</span>
          <div className="ag-skill-form__rail-actions">
            {downloadable && (
              <button
                type="button"
                className="ag-skill-form__icon-btn"
                onClick={() => downloadSkillPackage(skill)}
                disabled={!name.trim() && !body.trim()}
                title={files.length > 0 ? 'Download skill package (.skill)' : 'Download SKILL.md'}
              >
                <DownloadGlyph size={13} />
              </button>
            )}
            {!disabled && (
              <button
                type="button"
                className="ag-skill-form__icon-btn"
                onClick={handleAddFile}
                title="Add supporting file"
              >
                <PlusGlyph size={13} />
              </button>
            )}
          </div>
        </div>

        <div className="ag-skill-form__filelist">
          <div
            role="button"
            tabIndex={0}
            className={`ag-skill-form__filerow ${showSkillMd ? 'is-active' : ''}`}
            onClick={() => setSelected('skill')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setSelected('skill');
              }
            }}
          >
            <FileGlyph size={13} />
            <span className="ag-skill-form__filename">SKILL.md</span>
          </div>

          {files.map((f, idx) => (
            <div
              key={idx}
              className={`ag-skill-form__filerow ${selected === idx ? 'is-active' : ''}`}
              onClick={() => setSelected(idx)}
            >
              <FileGlyph size={13} />
              <span className="ag-skill-form__filename">{f.path || 'untitled'}</span>
              {!disabled && (
                <button
                  type="button"
                  className="ag-skill-form__fileremove"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRemoveFile(idx);
                  }}
                  title="Remove file"
                >
                  <TrashGlyph size={12} />
                </button>
              )}
            </div>
          ))}
        </div>

        {!disabled && (
          <div
            className={`ag-skill-upload-zone ${dragOver ? 'is-over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={async (e) => {
              e.preventDefault();
              setDragOver(false);
              setUploadErr(null);
              try {
                const parsed = await parseSkillFromBrowserFiles(e.dataTransfer.files);
                applyParsedUpload(parsed);
              } catch {
                setUploadErr('Drop a valid SKILL.md or .skill file.');
              }
            }}
          >
            <UploadGlyph size={16} />
            <span className="ag-skill-upload-zone__text">
              Drop <code className="ag-skill-code">SKILL.md</code> or{' '}
              <code className="ag-skill-code">.skill</code> here
            </span>
            <button
              type="button"
              className="ag-skill-upload-zone__btn"
              onClick={() => fileInputRef.current?.click()}
            >
              Browse files
            </button>
            {uploadErr && <span className="ag-skill-upload-zone__err">{uploadErr}</span>}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".md,.skill,.txt,.py,.js,.ts,.sh,.json"
              style={{ display: 'none' }}
              onChange={async (e) => {
                const list = e.target.files;
                if (list && list.length > 0) {
                  setUploadErr(null);
                  try {
                    const parsed = await parseSkillFromBrowserFiles(list);
                    applyParsedUpload(parsed);
                  } catch {
                    setUploadErr('Could not parse selected files.');
                  }
                }
                e.target.value = '';
              }}
            />
          </div>
        )}
      </div>

      {/* Right Editor Pane */}
      <div className="ag-skill-form__main">
        <div className="ag-skill-form__field">
          <div className="ag-skill-form__label-row">
            <label className="ag-skill-form__label">Name</label>
            <span className="ag-skill-form__hint">Lowercase letters, numbers, and hyphens</span>
          </div>
          <input
            type="text"
            className={`ag-skill-form__input ag-skill-form__input--mono ${
              rawNameErr ? 'is-invalid' : ''
            }`}
            placeholder="my-skill"
            maxLength={SKILL_NAME_MAX}
            value={name}
            disabled={disabled}
            onChange={(e) => {
              setNameTouched(true);
              setField('name', e.target.value);
            }}
          />
          {rawNameErr && (
            <div className="ag-skill-form__error">
              <span>{rawNameErr}</span>
              {showNameSuggestion && !disabled && (
                <button
                  type="button"
                  className="ag-skill-form__slug-fix"
                  onClick={() => {
                    setNameTouched(true);
                    setField('name', nameSuggestion);
                  }}
                >
                  Use &ldquo;{nameSuggestion}&rdquo;
                </button>
              )}
            </div>
          )}
        </div>

        <div className="ag-skill-form__field">
          <div className="ag-skill-form__label-row">
            <label className="ag-skill-form__label">Description</label>
            <span className="ag-skill-form__hint">Tells the agent when to invoke this skill</span>
          </div>
          <textarea
            rows={2}
            className={`ag-skill-form__textarea ${descMissing ? 'is-invalid' : ''}`}
            placeholder="When the agent should reach for this skill"
            value={description}
            disabled={disabled}
            onChange={(e) => setField('description', e.target.value)}
          />
          {descMissing && <div className="ag-skill-form__error">Description is required.</div>}
        </div>

        {showSkillMd ? (
          <div className="ag-skill-form__field ag-skill-form__field--grow">
            <div className="ag-skill-form__label-row">
              <label className="ag-skill-form__label">SKILL.md</label>
              <div className="ag-skill-form__md-bar">
                <button
                  type="button"
                  className="ag-skill-form__md-tool"
                  disabled={disabled}
                  onClick={() => setField('body', `${body}${body ? '\n\n' : ''}## Section\n`)}
                  title="Insert heading"
                >
                  H2
                </button>
                <button
                  type="button"
                  className="ag-skill-form__md-tool"
                  disabled={disabled}
                  onClick={() => setField('body', `${body} **bold** `)}
                  title="Bold"
                >
                  B
                </button>
                <button
                  type="button"
                  className="ag-skill-form__md-tool"
                  disabled={disabled}
                  onClick={() => setField('body', `${body}\n- Step `)}
                  title="Bullet list"
                >
                  List
                </button>
                <div className="ag-skill-form__mode-pills">
                  <button
                    type="button"
                    className={`ag-skill-form__mode-pill ${mdViewMode === 'edit' ? 'is-active' : ''}`}
                    onClick={() => setMdViewMode('edit')}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className={`ag-skill-form__mode-pill ${
                      mdViewMode === 'preview' ? 'is-active' : ''
                    }`}
                    onClick={() => setMdViewMode('preview')}
                  >
                    Preview
                  </button>
                </div>
              </div>
            </div>

            {mdViewMode === 'preview' ? (
              <div className="ag-skill-form__md-preview">
                {body.trim() ? (
                  <pre className="ag-skill-form__md-pre">{body}</pre>
                ) : (
                  <span className="ag-spec-empty-line">Nothing to preview yet.</span>
                )}
              </div>
            ) : (
              <textarea
                rows={10}
                className={`ag-skill-form__code-editor ${bodyMissing ? 'is-invalid' : ''}`}
                placeholder="# My skill&#10;&#10;Step-by-step instructions the agent follows…"
                value={body}
                disabled={disabled}
                onChange={(e) => setField('body', e.target.value)}
              />
            )}
            {bodyMissing && (
              <div className="ag-skill-form__error">SKILL.md content is required.</div>
            )}
          </div>
        ) : (
          <div className="ag-skill-form__field ag-skill-form__field--grow">
            <div className="ag-skill-form__file-bar">
              <input
                type="text"
                className="ag-skill-form__input ag-skill-form__input--mono"
                placeholder="scripts/foo.py"
                value={activeFile?.path ?? ''}
                disabled={disabled}
                onChange={(e) => updateFileAt(selected, { path: e.target.value })}
              />
              <label className="ag-skill-form__exec-toggle" title="Let this file run as a program (+x)">
                <span className="ag-skill-form__exec-code">+x</span>
                <input
                  type="checkbox"
                  checked={Boolean(activeFile?.executable)}
                  disabled={disabled}
                  onChange={(e) =>
                    updateFileAt(selected, { executable: e.target.checked || undefined })
                  }
                />
              </label>
            </div>
            <textarea
              rows={10}
              className="ag-skill-form__code-editor"
              placeholder="File content..."
              value={activeFile?.content ?? ''}
              disabled={disabled}
              onChange={(e) => updateFileAt(selected, { content: e.target.value })}
            />
          </div>
        )}

        {/* Collapsible Advanced Behaviour Toggles */}
        <div className="ag-skill-form__advanced">
          <button
            type="button"
            className="ag-skill-form__advanced-header"
            onClick={() => setAdvancedOpen((v) => !v)}
          >
            <span className="ag-skill-form__advanced-left">
              <SlidersGlyph size={14} />
              <span>Advanced</span>
            </span>
            <span className={`ag-spec-section__caret ${advancedOpen ? 'is-open' : ''}`}>
              <CaretDownGlyph size={12} />
            </span>
          </button>

          {advancedOpen && (
            <div className="ag-skill-form__advanced-body">
              <label className="ag-skill-form__switch-row">
                <div className="ag-skill-form__switch-info">
                  <span className="ag-skill-form__switch-title">Hide from prompt</span>
                  <span className="ag-skill-form__switch-desc">
                    The agent won&apos;t pick this skill on its own. Invoke it manually with{' '}
                    <code>/skill:{name || 'name'}</code>.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(skill.disable_model_invocation)}
                  disabled={disabled}
                  onChange={(e) => setField('disable_model_invocation', e.target.checked)}
                />
              </label>

              <label className="ag-skill-form__switch-row">
                <div className="ag-skill-form__switch-info">
                  <span className="ag-skill-form__switch-title">Allow executable files</span>
                  <span className="ag-skill-form__switch-desc">
                    Let bundled files in this skill run as executable scripts in the sandbox.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(skill.allow_executable_files)}
                  disabled={disabled}
                  onChange={(e) => setField('allow_executable_files', e.target.checked)}
                />
              </label>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ==========================================================================
   4. Complete Agenta Skills Section Body + All Drawers
      (Picker, Create/Upload, GitHub Repo Import, Detail/Revisions, Inline Editor)
   ========================================================================== */

export function AgentaSkillsSection({
  projectName,
  agent,
  allAgents = [],
  skills = [],
  onChangeSkills,
  headerAddOpen = false,
  onHeaderAddClose,
}) {
  const [registrySkills, setRegistrySkills] = useState([]);
  const [builtinSkills, setBuiltinSkills] = useState([]);
  const [loadingRegistry, setLoadingRegistry] = useState(false);

  // Active drawer states
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const [newSkillMenuOpen, setNewSkillMenuOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createDraft, setCreateDraft] = useState({ name: '', description: '', body: '' });
  const [createAttempted, setCreateAttempted] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState(null);

  // GitHub Repo Import drawer state
  const [importOpen, setImportOpen] = useState(false);
  const [repoUrlDraft, setRepoUrlDraft] = useState('');
  const [repoRefDraft, setRepoRefDraft] = useState('');
  const [scanningRepo, setScanningRepo] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [selectedRepoPaths, setSelectedRepoPaths] = useState([]);
  const [importingRepo, setImportingRepo] = useState(false);
  const [importError, setImportError] = useState(null);

  // Registry Skill Detail Drawer state (`SkillDetailDrawer.tsx`)
  const [detailTarget, setDetailTarget] = useState(null); // { index, entry, descriptor, registryItem }
  const [detailHead, setDetailHead] = useState(null);
  const [detailDraft, setDetailDraft] = useState({});
  const [detailUsedBy, setDetailUsedBy] = useState([]);
  const [detailSaving, setDetailSaving] = useState(false);
  const [detailError, setDetailError] = useState(null);
  const [detailAttempted, setDetailAttempted] = useState(false);
  const [detailMenuOpen, setDetailMenuOpen] = useState(false);
  const [detailAgentPickerOpen, setDetailAgentPickerOpen] = useState(false);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);

  // Inline Skill Editor Drawer state (`ConfigItemDrawer` + `Publish to registry`)
  const [inlineEditTarget, setInlineEditTarget] = useState(null); // { index, draft, view: 'form' | 'json' }
  const [inlineJsonText, setInlineJsonText] = useState('');
  const [inlineAttempted, setInlineAttempted] = useState(false);
  const [publishingInline, setPublishingInline] = useState(false);
  const [publishError, setPublishError] = useState(null);

  const quickUploadInputRef = useRef(null);

  // Open picker when parent `+` button triggers `headerAddOpen`
  useEffect(() => {
    if (headerAddOpen) {
      setPickerOpen(true);
      onHeaderAddClose?.();
    }
  }, [headerAddOpen, onHeaderAddClose]);

  const fetchSkillsRegistry = useCallback(async () => {
    if (!projectName) return;
    setLoadingRegistry(true);
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/skills/query`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ include_archived: false }),
        }
      );
      if (res.ok) {
        const data = await res.json();
        setRegistrySkills(Array.isArray(data?.skills) ? data.skills : []);
        setBuiltinSkills(Array.isArray(data?.builtin) ? data.builtin : []);
      }
    } catch {} finally {
      setLoadingRegistry(false);
    }
  }, [projectName]);

  useEffect(() => {
    fetchSkillsRegistry();
  }, [fetchSkillsRegistry]);

  // Head version map by workflow_slug -> feeds `"vN available"` badge on pinned skills
  const headVersionsBySlug = useMemo(() => {
    const map = {};
    for (const item of registrySkills) {
      if (item.workflow_slug && item.version) {
        map[item.workflow_slug] = String(item.version).replace(/^v/, '');
      }
    }
    return map;
  }, [registrySkills]);

  // Set of added registry skill slugs on the current agent
  const addedEmbedSlugs = useMemo(() => {
    const set = new Set();
    for (const entry of skills) {
      if (isEmbedRefSkill(entry)) {
        const slug = staticEmbedSlug(entry);
        if (slug) set.add(slug);
      } else if (entry && typeof entry === 'object' && typeof entry.name === 'string') {
        set.add(entry.name);
      }
    }
    return set;
  }, [skills]);

  // Combined picker options (Project Registry + Built-in Agenta Skills)
  const pickerOptions = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    const all = [
      ...registrySkills.map((item) => ({
        id: item.workflow_id || item.id || item.workflow_slug,
        slug: item.workflow_slug,
        name: item.name || item.skill_name || item.workflow_slug,
        description: item.description || item.skill_description || '',
        version: String(item.version || '1').replace(/^v/, ''),
        origin: item.origin ? 'imported' : 'project',
        sourceLabel: item.origin?.repository || null,
        archived: Boolean(item.archived),
        added: addedEmbedSlugs.has(item.workflow_slug) || addedEmbedSlugs.has(item.name),
      })),
      ...builtinSkills.map((item) => ({
        id: item.workflow_id || item.id || item.workflow_slug,
        slug: item.workflow_slug,
        name: item.name || item.skill_name || item.workflow_slug,
        description: item.description || item.skill_description || '',
        version: '1',
        origin: 'builtin',
        sourceLabel: 'Agenta',
        archived: false,
        added: addedEmbedSlugs.has(item.workflow_slug) || addedEmbedSlugs.has(item.name),
      })),
    ];

    if (!q) return all;
    return all.filter(
      (o) =>
        o.name.toLowerCase().includes(q) ||
        o.slug.toLowerCase().includes(q) ||
        o.description.toLowerCase().includes(q)
    );
  }, [registrySkills, builtinSkills, pickerSearch, addedEmbedSlugs]);

  // Toggle a registry skill on/off the current agent from the picker
  const handleTogglePickerSkill = useCallback(
    (option) => {
      if (option.added) {
        const filtered = skills.filter((entry) => {
          if (isEmbedRefSkill(entry)) {
            return staticEmbedSlug(entry) !== option.slug;
          }
          return entry?.name !== option.name && entry?.slug !== option.slug;
        });
        onChangeSkills(filtered);
      } else {
        const embedEntry = buildSkillEmbedEntry({
          slug: option.slug,
          workflowId: option.id,
          name: option.name,
          description: option.description,
          mode: 'latest',
          version: option.version,
        });
        onChangeSkills([...skills, embedEntry]);
      }
    },
    [skills, onChangeSkills]
  );

  // Open detail drawer for a registry skill (`@ag.embed`) or inline editor for an inline package
  const handleOpenSkillRow = useCallback(
    async (entry, index) => {
      const descriptor = describeSkillRow(entry, headVersionsBySlug);
      if (descriptor.kind === 'inline') {
        const seed = {
          name: entry.name || '',
          description: entry.description || entry.desc || '',
          body:
            entry.body ||
            `# ${entry.name || 'Skill'}\n\n${entry.description || entry.desc || 'Instructions...'}`,
          ...(Array.isArray(entry.files) ? { files: entry.files } : {}),
          ...(entry.disable_model_invocation ? { disable_model_invocation: true } : {}),
          ...(entry.allow_executable_files ? { allow_executable_files: true } : {}),
        };
        setInlineEditTarget({ index, draft: seed, view: 'form' });
        setInlineJsonText(JSON.stringify(seed, null, 2));
        setInlineAttempted(false);
        setPublishError(null);
        return;
      }

      const slug = descriptor.slug;
      const regItem =
        registrySkills.find((r) => r.workflow_slug === slug || r.workflow_id === descriptor.workflowId) ||
        builtinSkills.find((b) => b.workflow_slug === slug);
      const skillKey = regItem?.workflow_id || slug;

      setDetailTarget({ index, entry, descriptor, registryItem: regItem });
      setDetailError(null);
      setDetailAttempted(false);
      setDetailMenuOpen(false);
      setDetailAgentPickerOpen(false);
      setArchiveConfirmOpen(false);

      if (!projectName || !skillKey) return;
      try {
        const [revRes, usedRes] = await Promise.all([
          fetch(
            `${API_BASE_URL}/api/projects/${encodeURIComponent(
              projectName
            )}/company/skills/${encodeURIComponent(skillKey)}/revisions/log`,
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
          ),
          fetch(
            `${API_BASE_URL}/api/projects/${encodeURIComponent(
              projectName
            )}/company/skills/${encodeURIComponent(skillKey)}/referenced-by`
          ),
        ]);
        if (revRes.ok) {
          const revData = await revRes.json();
          const head = Array.isArray(revData?.revisions) ? revData.revisions[0] : null;
          setDetailHead(head);
          if (head?.skill) {
            setDetailDraft({
              name: head.skill.name || descriptor.name,
              description: head.skill.description || descriptor.description || '',
              body: head.skill.body || '',
              ...(Array.isArray(head.skill.files) ? { files: head.skill.files } : {}),
              ...(head.skill.disable_model_invocation
                ? { disable_model_invocation: true }
                : {}),
              ...(head.skill.allow_executable_files ? { allow_executable_files: true } : {}),
            });
          }
        }
        if (usedRes.ok) {
          const usedData = await usedRes.json();
          setDetailUsedBy(Array.isArray(usedData?.referenced_by) ? usedData.referenced_by : []);
        }
      } catch {}
    },
    [headVersionsBySlug, registrySkills, builtinSkills, projectName]
  );

  // Create a new skill in registry AND attach to current agent
  const handleCreateSkill = useCallback(async () => {
    setCreateAttempted(true);
    const err = skillDraftError(createDraft);
    if (err) {
      setCreateError(err);
      return;
    }
    if (!projectName) return;
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/skills/`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ skill: createDraft }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setCreateError(data?.detail || 'Failed to create skill.');
        return;
      }
      await fetchSkillsRegistry();
      const embedEntry = buildSkillEmbedEntry({
        slug: data.slug,
        workflowId: data.workflow_id,
        name: createDraft.name,
        description: createDraft.description,
        mode: 'latest',
      });
      onChangeSkills([...skills, embedEntry]);
      setCreateOpen(false);
      setPickerOpen(false);
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : 'Create failed.');
    } finally {
      setCreating(false);
    }
  }, [createDraft, projectName, fetchSkillsRegistry, onChangeSkills, skills]);

  // Publish an inline skill package to the project registry and swap for `@ag.embed` in place
  const handlePublishInlineSkill = useCallback(async () => {
    if (!inlineEditTarget || !projectName) return;
    setInlineAttempted(true);
    const err = skillDraftError(inlineEditTarget.draft);
    if (err) {
      setPublishError(err);
      return;
    }
    setPublishingInline(true);
    setPublishError(null);
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/skills/`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ skill: inlineEditTarget.draft }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setPublishError(data?.detail || 'Publish failed.');
        return;
      }
      await fetchSkillsRegistry();
      const embedEntry = buildSkillEmbedEntry({
        slug: data.slug,
        workflowId: data.workflow_id,
        name: inlineEditTarget.draft.name,
        description: inlineEditTarget.draft.description,
        mode: 'latest',
      });
      const nextSkills = skills.map((s, idx) =>
        idx === inlineEditTarget.index ? embedEntry : s
      );
      onChangeSkills(nextSkills);
      setInlineEditTarget(null);
    } catch (e) {
      setPublishError(e instanceof Error ? e.message : 'Publish failed.');
    } finally {
      setPublishingInline(false);
    }
  }, [inlineEditTarget, projectName, fetchSkillsRegistry, skills, onChangeSkills]);

  // Save a new revision of an existing registry skill (`SkillDetailDrawer` Save changes)
  const handleSaveDetailRevision = useCallback(async () => {
    if (!detailTarget || !projectName) return;
    setDetailAttempted(true);
    const err = skillDraftError(detailDraft);
    if (err) {
      setDetailError(err);
      return;
    }
    const skillKey =
      detailTarget.registryItem?.workflow_id ||
      detailTarget.descriptor.workflowId ||
      detailTarget.descriptor.slug;
    if (!skillKey) return;

    setDetailSaving(true);
    setDetailError(null);
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          projectName
        )}/company/skills/${encodeURIComponent(skillKey)}/revisions/commit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            skill: detailDraft,
            base_revision_id: detailHead?.id,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setDetailError(data?.detail?.message || data?.detail || 'Save failed.');
        return;
      }
      await fetchSkillsRegistry();
      // Also update sibling name/description on the agent's embed entry
      const nextSkills = skills.map((s, idx) =>
        idx === detailTarget.index
          ? {
              ...s,
              name: detailDraft.name,
              description: detailDraft.description,
            }
          : s
      );
      onChangeSkills(nextSkills);
      setDetailTarget(null);
    } catch (e) {
      setDetailError(e instanceof Error ? e.message : 'Save failed.');
    } finally {
      setDetailSaving(false);
    }
  }, [detailTarget, projectName, detailDraft, detailHead, fetchSkillsRegistry, skills, onChangeSkills]);

  // Toggle Pin vs Follow Latest on a registry skill reference
  const handleTogglePinSkill = useCallback(() => {
    if (!detailTarget) return;
    const { index, descriptor } = detailTarget;
    const currentHeadVer =
      detailHead?.version || descriptor.headVersion || detailTarget.registryItem?.version || '1';
    const isCurrentlyPinned = Boolean(descriptor.pinnedVersion);
    const nextEntry = buildSkillEmbedEntry({
      slug: descriptor.slug,
      workflowId: descriptor.workflowId || detailTarget.registryItem?.workflow_id,
      name: detailDraft.name || descriptor.name,
      description: detailDraft.description || descriptor.description,
      mode: isCurrentlyPinned ? 'latest' : 'pinned',
      version: isCurrentlyPinned ? undefined : currentHeadVer,
    });
    const nextSkills = skills.map((s, idx) => (idx === index ? nextEntry : s));
    onChangeSkills(nextSkills);
    setDetailTarget((prev) =>
      prev
        ? {
            ...prev,
            entry: nextEntry,
            descriptor: describeSkillRow(nextEntry, headVersionsBySlug),
          }
        : null
    );
    setDetailMenuOpen(false);
  }, [detailTarget, detailHead, detailDraft, skills, onChangeSkills, headVersionsBySlug]);

  // Archive a registry skill
  const handleArchiveSkill = useCallback(async () => {
    if (!detailTarget || !projectName) return;
    const skillKey =
      detailTarget.registryItem?.workflow_id ||
      detailTarget.descriptor.workflowId ||
      detailTarget.descriptor.slug;
    if (!skillKey) return;
    try {
      await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          projectName
        )}/company/skills/${encodeURIComponent(skillKey)}/archive`,
        { method: 'POST' }
      );
      await fetchSkillsRegistry();
      setArchiveConfirmOpen(false);
      setDetailTarget(null);
    } catch {}
  }, [detailTarget, projectName, fetchSkillsRegistry]);

  // Scan GitHub repository for SKILL.md folders
  const handleScanRepo = useCallback(
    async (e) => {
      e?.preventDefault();
      if (!repoUrlDraft.trim() || !projectName) return;
      setScanningRepo(true);
      setImportError(null);
      setScanResult(null);
      try {
        const res = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(
            projectName
          )}/company/skills/sources/scan`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              repo_url: repoUrlDraft.trim(),
              ...(repoRefDraft.trim() ? { ref: repoRefDraft.trim() } : {}),
            }),
          }
        );
        const data = await res.json();
        if (!res.ok) {
          setImportError(data?.detail || 'Failed to scan repository.');
          return;
        }
        setScanResult(data);
        const already = new Set(data?.already_imported_paths || []);
        const validPaths = (data?.scan?.candidates || [])
          .filter((c) => c.valid && !already.has(c.path_in_repo))
          .map((c) => c.path_in_repo);
        setSelectedRepoPaths(validPaths);
      } catch (err) {
        setImportError(err instanceof Error ? err.message : 'Scan failed.');
      } finally {
        setScanningRepo(false);
      }
    },
    [repoUrlDraft, repoRefDraft, projectName]
  );

  // Import selected skills from scanned GitHub repository
  const handleImportRepoSkills = useCallback(async () => {
    if (!projectName || !repoUrlDraft.trim() || selectedRepoPaths.length === 0) return;
    setImportingRepo(true);
    setImportError(null);
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          projectName
        )}/company/skills/sources`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            repo_url: repoUrlDraft.trim(),
            ...(repoRefDraft.trim() ? { ref: repoRefDraft.trim() } : {}),
            paths: selectedRepoPaths,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setImportError(data?.detail || 'Import failed.');
        return;
      }
      await fetchSkillsRegistry();
      const importedList = Array.isArray(data?.imported) ? data.imported : [];
      if (importedList.length > 0) {
        const newEmbeds = importedList.map((imp) =>
          buildSkillEmbedEntry({
            slug: imp.slug || imp.name,
            workflowId: imp.workflow_id,
            name: imp.name || imp.path_in_repo,
            description: `Imported from ${repoUrlDraft.trim()}`,
            mode: 'latest',
          })
        );
        onChangeSkills([...skills, ...newEmbeds]);
      }
      setImportOpen(false);
      setPickerOpen(false);
      setRepoUrlDraft('');
      setScanResult(null);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setImportingRepo(false);
    }
  }, [projectName, repoUrlDraft, repoRefDraft, selectedRepoPaths, fetchSkillsRegistry, onChangeSkills, skills]);

  return (
    <>
      {/* Hidden input for quick `+ New skill -> Upload` */}
      <input
        ref={quickUploadInputRef}
        type="file"
        multiple
        accept=".md,.skill,.txt,.py,.js,.ts,.sh,.json"
        style={{ display: 'none' }}
        onChange={async (e) => {
          const list = e.target.files;
          if (list && list.length > 0) {
            try {
              const parsed = await parseSkillFromBrowserFiles(list);
              setCreateDraft(parsed);
              setCreateAttempted(false);
              setCreateError(null);
              setPickerOpen(false);
              setCreateOpen(true);
            } catch {}
          }
          e.target.value = '';
        }}
      />

      {/* Section Body: Configured Skills List */}
      {skills.length === 0 ? (
        <span className="ag-spec-empty-line">No skills yet</span>
      ) : (
        <div className="ag-spec-item-list">
          {skills.map((item, idx) => {
            const desc = describeSkillRow(item, headVersionsBySlug);
            return (
              <div
                key={desc.slug || `${desc.name}-${idx}`}
                role="button"
                tabIndex={0}
                className={`ag-spec-item-row ag-spec-item-row--clickable ${
                  desc.statusTone === 'incomplete'
                    ? 'ag-skill-row--warning'
                    : desc.statusTone === 'invalid'
                    ? 'ag-skill-row--error'
                    : ''
                }`}
                onClick={() => handleOpenSkillRow(item, idx)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenSkillRow(item, idx);
                  }
                }}
              >
                <span
                  className="ag-spec-item-row__avatar ag-skill-avatar-mono"
                  style={{ backgroundColor: desc.color }}
                >
                  {desc.mono}
                </span>
                <div className="ag-spec-item-row__info">
                  <div className="ag-skill-row__title-line">
                    <span className="ag-spec-item-row__name ag-spec-item-row__name--mono">
                      {desc.name}
                    </span>
                    {desc.tags?.map((t) => (
                      <span
                        key={t.label}
                        className={`ag-skill-tag ${
                          t.tone === 'warning'
                            ? 'ag-skill-tag--warning'
                            : t.tone === 'info'
                            ? 'ag-skill-tag--info'
                            : ''
                        }`}
                        title={t.tooltip}
                      >
                        {t.label}
                      </span>
                    ))}
                  </div>
                  <span className="ag-spec-item-row__sub">{desc.description}</span>
                </div>
                {!desc.locked && (
                  <button
                    type="button"
                    className="ag-spec-item-row__remove"
                    onClick={(e) => {
                      e.stopPropagation();
                      onChangeSkills(skills.filter((_, i) => i !== idx));
                    }}
                    title="Remove skill from agent"
                  >
                    <TrashGlyph size={13} />
                  </button>
                )}
                <span className="ag-skill-row__caret">
                  <CaretRightGlyph size={13} />
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* ====================================================================
          Drawer 1: Add Skills Picker Drawer (`SkillPickerDrawer.tsx`)
          ==================================================================== */}
      {pickerOpen && (
        <div className="ag-spec-modal-backdrop" onClick={() => setPickerOpen(false)}>
          <div
            className="ag-skill-drawer ag-skill-drawer--picker"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ag-skill-drawer__header">
              <div>
                <h3 className="ag-skill-drawer__title">Add skills</h3>
                <span className="ag-skill-drawer__subtitle">
                  Reference registry skills from this agent.
                </span>
              </div>
              <button
                type="button"
                className="ag-spec-modal__close"
                onClick={() => setPickerOpen(false)}
              >
                ×
              </button>
            </div>

            <div className="ag-skill-drawer__toolbar">
              <input
                type="text"
                className="ag-skill-drawer__search"
                placeholder="Search skills..."
                value={pickerSearch}
                onChange={(e) => setPickerSearch(e.target.value)}
              />

              {/* `+ New skill ▾` menu button (`NewSkillMenuButton.tsx`) */}
              <div className="ag-skill-new-menu-wrap">
                <button
                  type="button"
                  className="ag-skill-new-menu-btn"
                  onClick={() => setNewSkillMenuOpen((v) => !v)}
                >
                  <PlusGlyph size={13} />
                  <span>New skill</span>
                  <CaretDownGlyph size={11} />
                </button>

                {newSkillMenuOpen && (
                  <div className="ag-skill-new-menu-popover">
                    <button
                      type="button"
                      className="ag-skill-new-menu-item"
                      onClick={() => {
                        setNewSkillMenuOpen(false);
                        setPickerOpen(false);
                        setCreateDraft({ name: '', description: '', body: '' });
                        setCreateAttempted(false);
                        setCreateError(null);
                        setCreateOpen(true);
                      }}
                    >
                      <span className="ag-skill-new-menu-item__icon">
                        <FileGlyph size={14} />
                      </span>
                      <span className="ag-skill-new-menu-item__body">
                        <span className="ag-skill-new-menu-item__title">Write from scratch</span>
                        <span className="ag-skill-new-menu-item__hint">
                          Start with an empty SKILL.md and write it here
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      className="ag-skill-new-menu-item"
                      onClick={() => {
                        setNewSkillMenuOpen(false);
                        quickUploadInputRef.current?.click();
                      }}
                    >
                      <span className="ag-skill-new-menu-item__icon">
                        <UploadGlyph size={14} />
                      </span>
                      <span className="ag-skill-new-menu-item__body">
                        <span className="ag-skill-new-menu-item__title">Upload</span>
                        <span className="ag-skill-new-menu-item__hint">
                          A .skill or SKILL.md file, opened in the editor
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      className="ag-skill-new-menu-item"
                      onClick={() => {
                        setNewSkillMenuOpen(false);
                        setPickerOpen(false);
                        setImportError(null);
                        setScanResult(null);
                        setImportOpen(true);
                      }}
                    >
                      <span className="ag-skill-new-menu-item__icon">
                        <GitBranchGlyph size={14} />
                      </span>
                      <span className="ag-skill-new-menu-item__body">
                        <span className="ag-skill-new-menu-item__title">Import from a repo</span>
                        <span className="ag-skill-new-menu-item__hint">
                          Scan a public GitHub repository for SKILL.md folders
                        </span>
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="ag-skill-drawer__list">
              {loadingRegistry ? (
                <span className="ag-spec-empty-line">Loading skills registry…</span>
              ) : pickerOptions.length === 0 ? (
                <div className="ag-skill-empty-box">
                  <span className="ag-skill-empty-box__title">
                    {pickerSearch.trim() ? 'No skills match your search' : 'No skills yet'}
                  </span>
                  <span className="ag-skill-empty-box__sub">
                    {pickerSearch.trim()
                      ? 'Try a different name.'
                      : 'Create one with New skill — it lands in the registry and on this agent.'}
                  </span>
                </div>
              ) : (
                pickerOptions.map((opt) => (
                  <button
                    key={opt.slug}
                    type="button"
                    className={`ag-skill-picker-row ${opt.added ? 'is-added' : ''}`}
                    onClick={() => handleTogglePickerSkill(opt)}
                  >
                    <span
                      className="ag-skill-picker-row__avatar"
                      style={{
                        backgroundColor:
                          opt.origin === 'builtin'
                            ? '#2563EB'
                            : opt.origin === 'imported'
                            ? '#0D9488'
                            : '#D97706',
                      }}
                    >
                      {skillMonogram(opt.name)}
                    </span>
                    <span className="ag-skill-picker-row__main">
                      <span className="ag-skill-picker-row__name">{opt.name}</span>
                      <span className="ag-skill-picker-row__desc">
                        {opt.description || 'No description'}
                      </span>
                    </span>
                    {opt.origin === 'builtin' ? (
                      <span className="ag-skill-picker-row__origin">
                        <LightningGlyph size={10} />
                        <span>Agenta</span>
                      </span>
                    ) : opt.sourceLabel ? (
                      <span className="ag-skill-picker-row__repo-tag">{opt.sourceLabel}</span>
                    ) : null}
                    <span className="ag-skill-picker-row__action">
                      {opt.added ? <CheckGlyph size={14} /> : 'Add'}
                    </span>
                  </button>
                ))
              )}
            </div>

            <div className="ag-skill-drawer__footer">
              <button
                type="button"
                className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                onClick={() => setPickerOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          Drawer 2: Create New Skill Drawer (`SkillCreateDrawer.tsx`)
          ==================================================================== */}
      {createOpen && (
        <div className="ag-spec-modal-backdrop" onClick={() => setCreateOpen(false)}>
          <div
            className="ag-skill-drawer ag-skill-drawer--wide"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ag-skill-drawer__header">
              <div>
                <h3 className="ag-skill-drawer__title">New skill</h3>
                <span className="ag-skill-drawer__subtitle">
                  Creates a skill in the project registry and attaches it to {agent?.name || 'this agent'}.
                </span>
              </div>
              <button
                type="button"
                className="ag-spec-modal__close"
                onClick={() => setCreateOpen(false)}
              >
                ×
              </button>
            </div>

            <div className="ag-skill-drawer__body">
              <SkillFormView
                value={createDraft}
                onChange={setCreateDraft}
                disabled={creating}
                showMissing={createAttempted}
                downloadable={true}
              />
            </div>

            <div className="ag-skill-drawer__footer ag-skill-drawer__footer--split">
              <span className="ag-skill-drawer__err">{createError || ''}</span>
              <div className="ag-skill-drawer__footer-btns">
                <button
                  type="button"
                  className="ag-spec-inline-form__btn"
                  onClick={() => setCreateOpen(false)}
                  disabled={creating}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                  onClick={handleCreateSkill}
                  disabled={creating}
                >
                  {creating ? 'Creating…' : 'Create skill'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          Drawer 3: Import Skills from GitHub Repo (`SkillImportDrawer.tsx`)
          ==================================================================== */}
      {importOpen && (
        <div className="ag-spec-modal-backdrop" onClick={() => setImportOpen(false)}>
          <div
            className="ag-skill-drawer ag-skill-drawer--picker"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ag-skill-drawer__header">
              <div>
                <h3 className="ag-skill-drawer__title">Import skills from a repo</h3>
                <span className="ag-skill-drawer__subtitle">
                  Scan a public GitHub repository for SKILL.md folders.
                </span>
              </div>
              <button
                type="button"
                className="ag-spec-modal__close"
                onClick={() => setImportOpen(false)}
              >
                ×
              </button>
            </div>

            <form className="ag-skill-import-form" onSubmit={handleScanRepo}>
              <input
                type="text"
                className="ag-skill-drawer__search"
                placeholder="https://github.com/owner/repo"
                value={repoUrlDraft}
                onChange={(e) => setRepoUrlDraft(e.target.value)}
              />
              <input
                type="text"
                className="ag-skill-import-form__ref"
                placeholder="Branch/ref (optional)"
                value={repoRefDraft}
                onChange={(e) => setRepoRefDraft(e.target.value)}
              />
              <button
                type="submit"
                className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                disabled={scanningRepo || !repoUrlDraft.trim()}
              >
                {scanningRepo ? 'Scanning…' : 'Scan'}
              </button>
            </form>

            <div className="ag-skill-drawer__list">
              {importError && <div className="ag-skill-form__error">{importError}</div>}
              {scanResult?.scan?.candidates && (
                <div className="ag-skill-import-candidates">
                  <span className="ag-skill-import-candidates__header">
                    Skills found · {scanResult.scan.candidates.length}
                  </span>
                  {scanResult.scan.candidates.map((cand) => {
                    const already = (scanResult.already_imported_paths || []).includes(
                      cand.path_in_repo
                    );
                    const checked = selectedRepoPaths.includes(cand.path_in_repo);
                    return (
                      <label
                        key={cand.path_in_repo}
                        className={`ag-skill-import-candidate ${
                          already || !cand.valid ? 'is-disabled' : ''
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={already || !cand.valid}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedRepoPaths((p) => [...p, cand.path_in_repo]);
                            } else {
                              setSelectedRepoPaths((p) =>
                                p.filter((path) => path !== cand.path_in_repo)
                              );
                            }
                          }}
                        />
                        <div className="ag-skill-import-candidate__info">
                          <div className="ag-skill-row__title-line">
                            <span className="ag-spec-item-row__name ag-spec-item-row__name--mono">
                              {cand.skill?.name || cand.path_in_repo}
                            </span>
                            {already && <span className="ag-skill-tag">Already imported</span>}
                          </div>
                          <span className="ag-spec-item-row__sub">
                            {cand.skill?.description || cand.path_in_repo}
                          </span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="ag-skill-drawer__footer ag-skill-drawer__footer--split">
              <span />
              <div className="ag-skill-drawer__footer-btns">
                <button
                  type="button"
                  className="ag-spec-inline-form__btn"
                  onClick={() => setImportOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                  disabled={importingRepo || selectedRepoPaths.length === 0}
                  onClick={handleImportRepoSkills}
                >
                  {importingRepo
                    ? 'Importing…'
                    : `Import ${selectedRepoPaths.length} ${
                        selectedRepoPaths.length === 1 ? 'skill' : 'skills'
                      }`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          Drawer 4: Registry Skill Detail Drawer (`SkillDetailDrawer.tsx`)
          ==================================================================== */}
      {detailTarget && (
        <div className="ag-spec-modal-backdrop" onClick={() => setDetailTarget(null)}>
          <div
            className="ag-skill-drawer ag-skill-drawer--wide"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ag-skill-drawer__header">
              <div className="ag-skill-detail-header__left">
                <span className="ag-skill-detail-header__slug">
                  {detailTarget.descriptor.slug || detailTarget.descriptor.name}
                </span>
                {detailHead?.version && (
                  <span className="ag-skill-tag">v{detailHead.version}</span>
                )}
                {detailTarget.descriptor.pinnedVersion && (
                  <span className="ag-skill-tag ag-skill-tag--warning">
                    Pinned to v{detailTarget.descriptor.pinnedVersion}
                  </span>
                )}
                {detailUsedBy.length > 0 && (
                  <span className="ag-skill-detail-header__usedby">
                    Used by {detailUsedBy.length}{' '}
                    {detailUsedBy.length === 1 ? 'agent' : 'agents'}
                  </span>
                )}
                {detailTarget.descriptor.kind === 'static' && (
                  <span className="ag-skill-detail-header__builtin">
                    <LightningGlyph size={10} />
                    <span>Provided by Agenta — read-only</span>
                  </span>
                )}
              </div>

              <div className="ag-skill-detail-header__right">
                {detailTarget.descriptor.kind !== 'static' && (
                  <div className="ag-skill-new-menu-wrap">
                    <button
                      type="button"
                      className="ag-spec-inline-form__btn"
                      onClick={() => setDetailMenuOpen((v) => !v)}
                    >
                      Actions ▾
                    </button>
                    {detailMenuOpen && (
                      <div className="ag-skill-new-menu-popover">
                        <button
                          type="button"
                          className="ag-skill-new-menu-item"
                          onClick={handleTogglePinSkill}
                        >
                          <span className="ag-skill-new-menu-item__body">
                            <span className="ag-skill-new-menu-item__title">
                              {detailTarget.descriptor.pinnedVersion
                                ? 'Follow latest version'
                                : `Pin to current version (v${
                                    detailHead?.version || '1'
                                  })`}
                            </span>
                            <span className="ag-skill-new-menu-item__hint">
                              {detailTarget.descriptor.pinnedVersion
                                ? 'Automatically track new skill commits'
                                : 'Freeze this agent on the current revision'}
                            </span>
                          </span>
                        </button>

                        <button
                          type="button"
                          className="ag-skill-new-menu-item"
                          onClick={() => setDetailAgentPickerOpen((v) => !v)}
                        >
                          <span className="ag-skill-new-menu-item__body">
                            <span className="ag-skill-new-menu-item__title">
                              Used by agents ({detailUsedBy.length})
                            </span>
                            <span className="ag-skill-new-menu-item__hint">
                              View agents referencing this skill
                            </span>
                          </span>
                        </button>

                        <button
                          type="button"
                          className="ag-skill-new-menu-item"
                          onClick={() => {
                            setDetailMenuOpen(false);
                            setArchiveConfirmOpen(true);
                          }}
                        >
                          <span className="ag-skill-new-menu-item__body">
                            <span
                              className="ag-skill-new-menu-item__title"
                              style={{ color: 'var(--status-red-fg)' }}
                            >
                              Archive skill
                            </span>
                            <span className="ag-skill-new-menu-item__hint">
                              Hide from registry; slug stays reserved
                            </span>
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  className="ag-spec-modal__close"
                  onClick={() => setDetailTarget(null)}
                >
                  ×
                </button>
              </div>
            </div>

            {detailAgentPickerOpen && detailUsedBy.length > 0 && (
              <div className="ag-skill-usedby-bar">
                <span className="ag-skill-usedby-bar__label">Referenced by:</span>
                {detailUsedBy.map((u) => (
                  <span key={u.agent_workflow_id} className="ag-skill-tag">
                    {u.agent_name} ({u.mode === 'pinned' ? `pinned v${u.pinned_version}` : 'latest'})
                  </span>
                ))}
              </div>
            )}

            {archiveConfirmOpen && (
              <div className="ag-skill-archive-banner">
                <span>
                  Archive <strong>{detailTarget.descriptor.slug}</strong>?{' '}
                  {detailUsedBy.length > 0
                    ? `${detailUsedBy.length} agent(s) still reference this skill.`
                    : 'Its name stays reserved and can be restored anytime.'}
                </span>
                <div className="ag-skill-drawer__footer-btns">
                  <button
                    type="button"
                    className="ag-spec-inline-form__btn"
                    onClick={() => setArchiveConfirmOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="ag-spec-inline-form__btn ag-mcp-btn--danger"
                    onClick={handleArchiveSkill}
                  >
                    Archive skill
                  </button>
                </div>
              </div>
            )}

            <div className="ag-skill-drawer__body">
              <SkillFormView
                value={detailDraft}
                onChange={setDetailDraft}
                disabled={detailTarget.descriptor.kind === 'static' || detailSaving}
                showMissing={detailAttempted}
                downloadable={true}
              />
            </div>

            {detailTarget.descriptor.kind !== 'static' && (
              <div className="ag-skill-drawer__footer ag-skill-drawer__footer--split">
                <span className="ag-skill-drawer__err">{detailError || ''}</span>
                <div className="ag-skill-drawer__footer-btns">
                  <button
                    type="button"
                    className="ag-spec-inline-form__btn"
                    onClick={() => {
                      if (detailHead?.skill) {
                        setDetailDraft(detailHead.skill);
                      }
                    }}
                    disabled={detailSaving}
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                    onClick={handleSaveDetailRevision}
                    disabled={detailSaving}
                  >
                    {detailSaving ? 'Saving…' : 'Save changes'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ====================================================================
          Drawer 5: Inline Skill Editor Drawer + Publish to Registry
                    (`ConfigItemDrawer` + `publishInlineSkill`)
          ==================================================================== */}
      {inlineEditTarget && (
        <div className="ag-spec-modal-backdrop" onClick={() => setInlineEditTarget(null)}>
          <div
            className="ag-skill-drawer ag-skill-drawer--wide"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ag-skill-drawer__header">
              <div className="ag-skill-detail-header__left">
                <span className="ag-skill-detail-header__slug">
                  {inlineEditTarget.draft.name || 'Inline skill'}
                </span>
                <span className="ag-skill-tag ag-skill-tag--info">Inline package</span>
              </div>

              <div className="ag-skill-detail-header__right">
                <div className="ag-skill-form__mode-pills">
                  <button
                    type="button"
                    className={`ag-skill-form__mode-pill ${
                      inlineEditTarget.view === 'form' ? 'is-active' : ''
                    }`}
                    onClick={() =>
                      setInlineEditTarget((p) => (p ? { ...p, view: 'form' } : null))
                    }
                  >
                    Form
                  </button>
                  <button
                    type="button"
                    className={`ag-skill-form__mode-pill ${
                      inlineEditTarget.view === 'json' ? 'is-active' : ''
                    }`}
                    onClick={() => {
                      setInlineJsonText(JSON.stringify(inlineEditTarget.draft, null, 2));
                      setInlineEditTarget((p) => (p ? { ...p, view: 'json' } : null));
                    }}
                  >
                    JSON
                  </button>
                </div>
                <button
                  type="button"
                  className="ag-spec-modal__close"
                  onClick={() => setInlineEditTarget(null)}
                >
                  ×
                </button>
              </div>
            </div>

            <div className="ag-skill-drawer__body">
              {inlineEditTarget.view === 'json' ? (
                <textarea
                  rows={16}
                  className="ag-skill-form__code-editor"
                  value={inlineJsonText}
                  onChange={(e) => {
                    setInlineJsonText(e.target.value);
                    try {
                      const parsed = JSON.parse(e.target.value);
                      if (parsed && typeof parsed === 'object') {
                        setInlineEditTarget((p) => (p ? { ...p, draft: parsed } : null));
                      }
                    } catch {}
                  }}
                />
              ) : (
                <SkillFormView
                  value={inlineEditTarget.draft}
                  onChange={(nextDraft) =>
                    setInlineEditTarget((p) => (p ? { ...p, draft: nextDraft } : null))
                  }
                  disabled={publishingInline}
                  showMissing={inlineAttempted}
                  downloadable={true}
                />
              )}
            </div>

            <div className="ag-skill-drawer__footer ag-skill-drawer__footer--split">
              <div className="ag-skill-drawer__footer-left">
                <button
                  type="button"
                  className="ag-spec-inline-form__btn"
                  onClick={handlePublishInlineSkill}
                  disabled={publishingInline}
                  title="Move this inline skill to the project registry; the agent will reference it (following the latest version)."
                >
                  <UploadGlyph size={13} />
                  <span>{publishingInline ? 'Publishing…' : 'Publish to registry'}</span>
                </button>
                {publishError && <span className="ag-skill-drawer__err">{publishError}</span>}
              </div>

              <div className="ag-skill-drawer__footer-btns">
                <button
                  type="button"
                  className="ag-spec-inline-form__btn"
                  onClick={() => setInlineEditTarget(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
                  onClick={() => {
                    setInlineAttempted(true);
                    const err = skillDraftError(inlineEditTarget.draft);
                    if (err) {
                      setPublishError(err);
                      return;
                    }
                    const nextSkills = skills.map((s, idx) =>
                      idx === inlineEditTarget.index ? inlineEditTarget.draft : s
                    );
                    onChangeSkills(nextSkills);
                    setInlineEditTarget(null);
                  }}
                >
                  Save
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
