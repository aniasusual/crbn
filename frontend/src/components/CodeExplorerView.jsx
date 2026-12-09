import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  EditorView,
  lineNumbers,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
  highlightActiveLine,
  keymap,
} from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import {
  history,
  defaultKeymap,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import {
  search,
  searchKeymap,
  openSearchPanel,
  highlightSelectionMatches,
} from '@codemirror/search';
import {
  foldGutter,
  indentOnInput,
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  foldKeymap,
  indentUnit,
} from '@codemirror/language';
import {
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
} from '@codemirror/autocomplete';
import { tags } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { yaml } from '@codemirror/lang-yaml';
import { sql } from '@codemirror/lang-sql';
import { API_BASE_URL } from '../config';
import './CodeExplorerView.css';

/* ==========================================================================
   CodeMirror 6 Token-Native Studio Theme & Syntax Highlighting
   Reads CSS variables directly so Light · Evening · Dark switch in 0ms
   ========================================================================== */

const studioEditorTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--ide-editor-bg)',
    color: 'var(--ink)',
    fontSize: '12.5px',
    fontFamily: "var(--font-mono, 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace)",
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'inherit',
    lineHeight: '1.62',
  },
  '.cm-content': {
    padding: '10px 0 36px 0',
    caretColor: 'var(--red)',
  },
  '.cm-line': {
    padding: '0 16px 0 10px',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--red)',
    borderLeftWidth: '1.8px',
  },
  '.cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--ide-selection) !important',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'var(--ide-selection-focused) !important',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--ide-active-line)',
  },
  '.cm-selectionMatch': {
    backgroundColor: 'var(--ide-match-bg)',
    borderRadius: '2px',
  },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--ide-bracket-bg)',
    color: 'var(--ink)',
    outline: '1px solid var(--ide-bracket-ring)',
    borderRadius: '2px',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--ide-editor-bg)',
    color: 'var(--ide-gutter-fg)',
    border: 'none',
    paddingLeft: '6px',
    userSelect: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 8px 0 6px',
    minWidth: '34px',
    fontSize: '11.5px',
  },
  '.cm-foldGutter .cm-gutterElement': {
    padding: '0 3px',
    color: 'var(--ide-gutter-fg)',
    cursor: 'pointer',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: 'var(--ink-2)',
    fontWeight: '600',
  },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--app-surface-card)',
    border: 'none',
    color: 'var(--ink-2)',
    borderRadius: '4px',
    padding: '0 6px',
    margin: '0 3px',
  },
  '.cm-panels': {
    backgroundColor: 'var(--ide-chrome-bg)',
    color: 'var(--ink)',
    borderBottom: '1px solid var(--ide-divider)',
  },
  '.cm-panels.cm-panels-top': {
    borderBottom: '1px solid var(--ide-divider)',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--app-popover-bg)',
    color: 'var(--ink)',
    border: '1px solid var(--ide-divider)',
    borderRadius: '8px',
    overflow: 'hidden',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--app-surface-active)',
    color: 'var(--ink)',
  },
});

const studioHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword, tags.controlKeyword, tags.moduleKeyword], color: 'var(--ide-syn-keyword)', fontWeight: '550' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--ide-syn-string)' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.labelName], color: 'var(--ide-syn-func)' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--ide-syn-type)' },
  { tag: [tags.tagName], color: 'var(--ide-syn-tag)', fontWeight: '550' },
  { tag: [tags.attributeName], color: 'var(--ide-syn-attr)' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom, tags.self], color: 'var(--ide-syn-number)' },
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: 'var(--ide-syn-prop)' },
  { tag: [tags.variableName, tags.definition(tags.variableName)], color: 'var(--ink)' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket], color: 'var(--ide-syn-op)' },
  { tag: [tags.heading], color: 'var(--ide-syn-tag)', fontWeight: '700' },
  { tag: [tags.link, tags.url], color: 'var(--ide-syn-type)', textDecoration: 'underline' },
  { tag: [tags.emphasis], fontStyle: 'italic' },
  { tag: [tags.strong], fontWeight: '700' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment, tags.meta], color: 'var(--ide-syn-comment)', fontStyle: 'italic' },
]);

function getLanguageExtension(filePath = '') {
  const name = filePath.split('/').pop()?.toLowerCase() || '';
  const ext = name.includes('.') ? name.split('.').pop() : name;
  switch (ext) {
    case 'jsx':
      return javascript({ jsx: true });
    case 'tsx':
      return javascript({ jsx: true, typescript: true });
    case 'ts':
    case 'mts':
    case 'cts':
      return javascript({ typescript: true });
    case 'js':
    case 'mjs':
    case 'cjs':
      return javascript();
    case 'css':
    case 'scss':
    case 'less':
      return css();
    case 'html':
    case 'htm':
    case 'svg':
    case 'xml':
      return html();
    case 'json':
    case 'jsonc':
    case 'jsonl':
      return json();
    case 'md':
    case 'mdx':
    case 'markdown':
      return markdown();
    case 'py':
      return python();
    case 'yml':
    case 'yaml':
      return yaml();
    case 'sql':
      return sql();
    default:
      return [];
  }
}

function getLanguageLabel(filePath = '') {
  if (!filePath) return 'Plain Text';
  const name = filePath.split('/').pop()?.toLowerCase() || '';
  if (name === 'dockerfile') return 'Dockerfile';
  if (name.startsWith('.env')) return 'Env';
  const ext = name.includes('.') ? name.split('.').pop() : '';
  const map = {
    js: 'JavaScript',
    mjs: 'JavaScript',
    cjs: 'JavaScript',
    jsx: 'JSX',
    ts: 'TypeScript',
    tsx: 'TSX',
    css: 'CSS',
    html: 'HTML',
    svg: 'SVG',
    json: 'JSON',
    md: 'Markdown',
    mdx: 'MDX',
    py: 'Python',
    yml: 'YAML',
    yaml: 'YAML',
    sql: 'SQL',
    sh: 'Shell',
    toml: 'TOML',
  };
  return map[ext] || (ext ? ext.toUpperCase() : 'Plain Text');
}

function formatBytes(bytes = 0) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/* ==========================================================================
   Consistent Authored 14x14 Vector Icon System (Zero Text/Unicode Glyphs)
   ========================================================================== */

const FolderIcon = ({ open }) => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="var(--ide-folder-fg)" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {open ? (
      <>
        <path d="M2 12.5V4a1.25 1.25 0 0 1 1.25-1.25h2.8l1.3 1.5h5.4A1.25 1.25 0 0 1 14 5.5v1.25" />
        <path d="M2 12.5h10.8a1.2 1.2 0 0 0 1.15-.88l.95-3.62H3.85L2 12.5Z" fill="var(--ide-folder-fill)" />
      </>
    ) : (
      <path d="M2 4a1.25 1.25 0 0 1 1.25-1.25h2.8l1.3 1.5h5.4A1.25 1.25 0 0 1 14 5.5v6.75a1.25 1.25 0 0 1-1.25 1.25H3.25A1.25 1.25 0 0 1 2 12.25V4Z" fill="var(--ide-folder-fill)" />
    )}
  </svg>
);

const FileTypeIcon = ({ path = '' }) => {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  if (ext === 'jsx' || ext === 'tsx') {
    return (
      <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="var(--ide-syn-type)" strokeWidth="1.35" aria-hidden="true">
        <ellipse cx="8" cy="8" rx="6.2" ry="2.4" transform="rotate(30 8 8)" />
        <ellipse cx="8" cy="8" rx="6.2" ry="2.4" transform="rotate(90 8 8)" />
        <ellipse cx="8" cy="8" rx="6.2" ry="2.4" transform="rotate(150 8 8)" />
        <circle cx="8" cy="8" r="1.2" fill="var(--ide-syn-type)" stroke="none" />
      </svg>
    );
  }
  if (ext === 'ts' || ext === 'mts' || ext === 'js' || ext === 'mjs' || ext === 'cjs') {
    const stroke = ext.startsWith('t') ? 'var(--ide-syn-type)' : 'var(--ide-syn-func)';
    return (
      <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke={stroke} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2.2" />
        <polyline points="6.25 6.25 4.5 8 6.25 9.75" />
        <polyline points="9.75 6.25 11.5 8 9.75 9.75" />
      </svg>
    );
  }
  if (ext === 'css' || ext === 'scss') {
    return (
      <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="var(--ide-syn-keyword)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <line x1="6" y1="2.75" x2="4.75" y2="13.25" />
        <line x1="11.25" y1="2.75" x2="10" y2="13.25" />
        <line x1="2.75" y1="6" x2="13.25" y2="6" />
        <line x1="2.5" y1="10" x2="13" y2="10" />
      </svg>
    );
  }
  if (ext === 'json' || ext === 'jsonc') {
    return (
      <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="var(--ide-syn-number)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5.75 3C4.5 3 4 3.6 4 4.75v1.6C4 7.2 3.4 8 2.5 8c.9 0 1.5.8 1.5 1.65v1.6C4 12.4 4.5 13 5.75 13" />
        <path d="M10.25 3C11.5 3 12 3.6 12 4.75v1.6C12 7.2 12.6 8 13.5 8c-.9 0-1.5.8-1.5 1.65v1.6c0 1.15-.5 1.75-1.75 1.75" />
      </svg>
    );
  }
  if (ext === 'html' || ext === 'htm' || ext === 'xml') {
    return (
      <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="var(--ide-syn-tag)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="5 4.75 1.75 8 5 11.25" />
        <polyline points="11 4.75 14.25 8 11 11.25" />
        <line x1="9.25" y1="3.5" x2="6.75" y2="12.5" />
      </svg>
    );
  }
  if (ext === 'md' || ext === 'mdx') {
    return (
      <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="var(--ide-syn-string)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="3" width="12" height="10" rx="1.8" />
        <path d="M4.5 10.25V5.75L6.5 8l2-2.25v4.5" />
        <path d="M11.25 5.75v4.5m0 0-1.4-1.4m1.4 1.4 1.4-1.4" />
      </svg>
    );
  }
  if (['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'ico'].includes(ext)) {
    return (
      <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="var(--ide-syn-tag)" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2" />
        <circle cx="5.75" cy="5.75" r="1.1" />
        <path d="m13.5 10.5-3.2-3.2L4 13.5" />
      </svg>
    );
  }
  if (['mp4', 'webm', 'mov'].includes(ext)) {
    return (
      <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="var(--ide-syn-keyword)" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="3" width="12" height="10" rx="2" />
        <polygon points="6.75 5.75 10.5 8 6.75 10.25" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="var(--ink-3)" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 2H4.25A1.25 1.25 0 0 0 3 3.25v9.5A1.25 1.25 0 0 0 4.25 14h7.5A1.25 1.25 0 0 0 13 12.75V5.5L9.5 2Z" />
      <polyline points="9.5 2 9.5 5.5 13 5.5" />
    </svg>
  );
};

const SidebarGlyph = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="2.25" width="12" height="11.5" rx="2" />
    <line x1="6.25" y1="2.25" x2="6.25" y2="13.75" />
  </svg>
);

const ChevronRightIcon = () => (
  <svg viewBox="0 0 16 16" width="11" height="11" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="6 3.75 10.25 8 6 12.25" />
  </svg>
);

const PlusFileIcon = () => (
  <svg viewBox="0 0 16 16" width="12.5" height="12.5" stroke="currentColor" strokeWidth="1.55" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9.25 2H4.25A1.25 1.25 0 0 0 3 3.25v9.5A1.25 1.25 0 0 0 4.25 14h7.5A1.25 1.25 0 0 0 13 12.75V5.75L9.25 2Z" />
    <line x1="8" y1="7.25" x2="8" y2="11.25" />
    <line x1="6" y1="9.25" x2="10" y2="9.25" />
  </svg>
);

const PlusFolderIcon = () => (
  <svg viewBox="0 0 16 16" width="12.5" height="12.5" stroke="currentColor" strokeWidth="1.55" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 4.25A1.25 1.25 0 0 1 3.25 3h2.8l1.3 1.5h5.4A1.25 1.25 0 0 1 14 5.75v6.5a1.25 1.25 0 0 1-1.25 1.25H3.25A1.25 1.25 0 0 1 2 12.25v-8Z" />
    <line x1="8" y1="7.25" x2="8" y2="11" />
    <line x1="6.1" y1="9.1" x2="9.9" y2="9.1" />
  </svg>
);

const RefreshIcon = () => (
  <svg viewBox="0 0 16 16" width="12.5" height="12.5" stroke="currentColor" strokeWidth="1.55" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M13.5 8a5.5 5.5 0 1 1-1.45-3.72" />
    <path d="M13.5 2.5v2.75h-2.75" />
  </svg>
);

const SearchIcon = () => (
  <svg viewBox="0 0 16 16" width="12.5" height="12.5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="7.25" cy="7.25" r="4.75" />
    <line x1="10.75" y1="10.75" x2="13.75" y2="13.75" />
  </svg>
);

const WrapIcon = () => (
  <svg viewBox="0 0 16 16" width="12.5" height="12.5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="2.25" y1="4" x2="13.75" y2="4" />
    <line x1="2.25" y1="8" x2="11.25" y2="8" />
    <path d="M11.25 8a2 2 0 0 1 0 4H8.25" />
    <polyline points="9.75 10.5 8 12 9.75 13.5" />
    <line x1="2.25" y1="12" x2="5.5" y2="12" />
  </svg>
);

const RevertIcon = () => (
  <svg viewBox="0 0 16 16" width="12.5" height="12.5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="4.5 3.5 2 6 4.5 8.5" />
    <path d="M2 6h7.5a4.25 4.25 0 0 1 0 8.5H6" />
  </svg>
);

const CopyIcon = () => (
  <svg viewBox="0 0 16 16" width="12.5" height="12.5" stroke="currentColor" strokeWidth="1.55" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
  </svg>
);

const CheckIcon = () => (
  <svg viewBox="0 0 16 16" width="12.5" height="12.5" stroke="var(--status-green-fg)" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="3 8.5 6.5 12 13 4.5" />
  </svg>
);

const TrashIcon = () => (
  <svg viewBox="0 0 16 16" width="11.5" height="11.5" stroke="currentColor" strokeWidth="1.55" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.75 4.25h10.5" />
    <path d="M6 4.25V2.75h4v1.5" />
    <path d="M4.25 4.25v8.5a1 1 0 0 0 1 1h5.5a1 1 0 0 0 1-1v-8.5" />
  </svg>
);

const CloseIcon = () => (
  <svg viewBox="0 0 16 16" width="10.5" height="10.5" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="12" y1="4" x2="4" y2="12" />
    <line x1="4" y1="4" x2="12" y2="12" />
  </svg>
);

function treeMatchesFilter(node, q) {
  if (!q) return true;
  if (node.name?.toLowerCase().includes(q) || node.path?.toLowerCase().includes(q)) {
    return true;
  }
  if (node.type === 'directory' && Array.isArray(node.children)) {
    return node.children.some((child) => treeMatchesFilter(child, q));
  }
  return false;
}

export default function CodeExplorerView({
  projectName,
  lastChangeTimestamp,
  requestedFile = null,
}) {
  const [tree, setTree] = useState([]);
  const [treeError, setTreeError] = useState(null);
  const [openTabs, setOpenTabs] = useState([]);
  const [activeFilePath, setActiveFilePath] = useState(null);
  const [fileContents, setFileContents] = useState({});
  const [expandedDirs, setExpandedDirs] = useState(
    () => new Set(['src', 'src/components', 'components', 'server', 'backend', 'frontend'])
  );
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(228);
  const [binaryObjectUrl, setBinaryObjectUrl] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [wordWrap, setWordWrap] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [cursorInfo, setCursorInfo] = useState({ line: 1, col: 1, selected: 0 });
  const [creatingNode, setCreatingNode] = useState(null); // { type: 'file' | 'directory', parentPath: '' }
  const [createName, setCreateName] = useState('');
  const [confirmDeletePath, setConfirmDeletePath] = useState(null);
  const [saveNotice, setSaveNotice] = useState(null); // { tone: 'ok' | 'err', text: string }

  const cmHostRef = useRef(null);
  const editorViewRef = useRef(null);
  const editorStatesRef = useRef(new Map());
  const mountedPathRef = useRef(null);
  const fileContentsRef = useRef(fileContents);
  fileContentsRef.current = fileContents;
  const activeFilePathRef = useRef(activeFilePath);
  activeFilePathRef.current = activeFilePath;
  const wordWrapRef = useRef(wordWrap);
  wordWrapRef.current = wordWrap;
  const wrapCompartmentRef = useRef(new Compartment());
  const isExternalSyncRef = useRef(false);
  const createSubmittingRef = useRef(false);
  const saveFnRef = useRef(null);
  const noticeTimerRef = useRef(null);

  const flashNotice = useCallback((tone, text, ms = 2200) => {
    clearTimeout(noticeTimerRef.current);
    setSaveNotice({ tone, text });
    noticeTimerRef.current = setTimeout(() => setSaveNotice(null), ms);
  }, []);

  // 1. Fetch File Tree
  const fetchTree = useCallback(async () => {
    if (!projectName) return;
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/tree`
      );
      if (res.ok) {
        const data = await res.json();
        setTree(data.tree || []);
        setTreeError(null);
      } else {
        setTreeError(`Could not load workspace tree (${res.status})`);
      }
    } catch {
      setTreeError('Backend server offline');
    }
  }, [projectName]);

  useEffect(() => {
    fetchTree();
  }, [fetchTree, lastChangeTimestamp]);

  // Reset state cleanly when project changes
  useEffect(() => {
    setOpenTabs([]);
    setActiveFilePath(null);
    setFileContents({});
    editorStatesRef.current.clear();
    mountedPathRef.current = null;
    if (editorViewRef.current) {
      editorViewRef.current.destroy();
      editorViewRef.current = null;
    }
  }, [projectName]);

  // 2. Fetch File Content from Backend (only when not already loaded, or forceReload)
  const loadFileFromDisk = useCallback(
    async (filePath, { force = false } = {}) => {
      if (!filePath || !projectName) return;
      const existing = fileContentsRef.current[filePath];
      if (!force && existing && !existing.error) {
        return;
      }

      if (!existing) {
        setFileContents((prev) => ({
          ...prev,
          [filePath]: {
            loading: true,
            content: '',
            original: '',
            isBinary: false,
            size: 0,
            mimeType: '',
          },
        }));
      }

      try {
        const res = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(
            projectName
          )}/file?path=${encodeURIComponent(filePath)}`
        );
        if (res.ok) {
          const data = await res.json();
          const nextContent = data.content ?? '';
          setFileContents((prev) => ({
            ...prev,
            [filePath]: {
              loading: false,
              error: null,
              content: nextContent,
              original: nextContent,
              isBinary: Boolean(data.isBinary),
              size: data.size || 0,
              mimeType: data.mimeType || 'text/plain',
            },
          }));
        } else {
          const errJson = await res.json().catch(() => ({}));
          setFileContents((prev) => ({
            ...prev,
            [filePath]: {
              loading: false,
              error: errJson.detail || `Failed to read file (${res.status})`,
              content: '',
              original: '',
            },
          }));
        }
      } catch {
        setFileContents((prev) => ({
          ...prev,
          [filePath]: {
            loading: false,
            error: 'Could not reach backend server to read file.',
            content: '',
            original: '',
          },
        }));
      }
    },
    [projectName]
  );

  // Open or activate a file tab WITHOUT wiping unsaved edits
  const openFile = useCallback(
    (filePath) => {
      if (!filePath || !projectName) return;
      setOpenTabs((prev) => (prev.includes(filePath) ? prev : [...prev, filePath]));
      setActiveFilePath(filePath);
      void loadFileFromDisk(filePath, { force: false });
    },
    [projectName, loadFileFromDisk]
  );

  // Open requested file when clicked in chat
  useEffect(() => {
    const rawTarget = requestedFile?.path;
    if (!rawTarget || typeof rawTarget !== 'string' || !projectName) return;
    const cleaned = rawTarget
      .trim()
      .replace(/^\/+/, '')
      .replace(/^\.\//, '')
      .replace(/^agent-files\/project\//, '')
      .replace(/^agent-files\//, '');
    if (!cleaned) return;
    const segments = cleaned.split('/');
    if (segments.length > 1) {
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        let acc = '';
        for (let i = 0; i < segments.length - 1; i++) {
          acc = acc ? `${acc}/${segments[i]}` : segments[i];
          next.add(acc);
        }
        return next;
      });
    }
    openFile(cleaned);
  }, [requestedFile?.path, requestedFile?.timestamp, projectName, openFile]);

  // Auto-reload pristine open files when agent writes code in background
  useEffect(() => {
    if (!lastChangeTimestamp || !projectName) return;
    const snapshot = fileContentsRef.current;
    for (const [pathKey, entry] of Object.entries(snapshot)) {
      if (!entry || entry.loading || entry.isBinary) continue;
      // Never clobber unsaved user edits
      if (entry.content !== entry.original) continue;
      fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          projectName
        )}/file?path=${encodeURIComponent(pathKey)}`
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!data || typeof data.content !== 'string') return;
          setFileContents((prev) => {
            const cur = prev[pathKey];
            if (!cur || cur.content !== cur.original) return prev;
            if (cur.content === data.content) return prev;
            return {
              ...prev,
              [pathKey]: {
                ...cur,
                content: data.content,
                original: data.content,
                size: data.size ?? cur.size,
              },
            };
          });
          // Sync live EditorView or cached EditorState if pristine
          if (mountedPathRef.current === pathKey && editorViewRef.current) {
            const view = editorViewRef.current;
            const currentDoc = view.state.doc.toString();
            if (currentDoc !== data.content) {
              isExternalSyncRef.current = true;
              view.dispatch({
                changes: { from: 0, to: view.state.doc.length, insert: data.content },
              });
              isExternalSyncRef.current = false;
            }
          } else {
            editorStatesRef.current.delete(pathKey);
          }
        })
        .catch(() => {});
    }
  }, [lastChangeTimestamp, projectName]);

  // Default open initial file (prefer src/App.jsx or src/App.tsx)
  useEffect(() => {
    if (openTabs.length > 0 || tree.length === 0) return;
    const findPreferred = (nodes) => {
      for (const n of nodes) {
        if (
          n.type === 'file' &&
          (n.path === 'src/App.jsx' ||
            n.path === 'src/App.tsx' ||
            n.path === 'app/page.tsx' ||
            n.path === 'index.html')
        ) {
          return n.path;
        }
        if (n.children) {
          const hit = findPreferred(n.children);
          if (hit) return hit;
        }
      }
      return null;
    };
    const findFirstCodeFile = (nodes) => {
      for (const n of nodes) {
        if (n.type === 'file' && !n.path.startsWith('.')) return n.path;
        if (n.children && !n.name?.startsWith('.')) {
          const hit = findFirstCodeFile(n.children);
          if (hit) return hit;
        }
      }
      return null;
    };
    const target = findPreferred(tree) || findFirstCodeFile(tree);
    if (target) openFile(target);
  }, [tree, openTabs.length, openFile]);

  const activeData = activeFilePath ? fileContents[activeFilePath] || null : null;
  const isDirty = Boolean(
    activeData &&
      !activeData.loading &&
      !activeData.error &&
      !activeData.isBinary &&
      activeData.content !== activeData.original
  );

  // 3. Save Active File
  const handleSave = useCallback(async () => {
    const pathToSave = activeFilePathRef.current;
    if (!pathToSave || !projectName || isSaving) return;
    const current = fileContentsRef.current[pathToSave];
    if (!current || current.isBinary || current.loading || current.error) return;

    const latestContent =
      mountedPathRef.current === pathToSave && editorViewRef.current
        ? editorViewRef.current.state.doc.toString()
        : current.content;

    setIsSaving(true);
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/file`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            path: pathToSave,
            content: latestContent,
          }),
        }
      );

      if (res.ok) {
        const result = await res.json().catch(() => ({}));
        setFileContents((prev) => ({
          ...prev,
          [pathToSave]: {
            ...prev[pathToSave],
            content: latestContent,
            original: latestContent,
            size: result.size ?? new Blob([latestContent]).size,
          },
        }));
      } else {
        const errData = await res.json().catch(() => ({}));
        flashNotice('err', errData.detail || `Save failed (${res.status})`, 3000);
      }
    } catch {
      flashNotice('err', 'Save failed — backend unreachable', 3000);
    } finally {
      setIsSaving(false);
    }
  }, [projectName, isSaving, flashNotice]);

  saveFnRef.current = handleSave;

  // Global Cmd+S / Ctrl+S fallback when focus is outside CodeMirror
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveFnRef.current?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Revert unsaved changes on active file
  const handleRevert = useCallback(() => {
    if (!activeFilePath) return;
    const cur = fileContentsRef.current[activeFilePath];
    if (!cur || cur.isBinary || cur.content === cur.original) return;
    const restored = cur.original;
    setFileContents((prev) => ({
      ...prev,
      [activeFilePath]: {
        ...prev[activeFilePath],
        content: restored,
      },
    }));
    if (mountedPathRef.current === activeFilePath && editorViewRef.current) {
      const view = editorViewRef.current;
      isExternalSyncRef.current = true;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: restored },
      });
      isExternalSyncRef.current = false;
    } else {
      editorStatesRef.current.delete(activeFilePath);
    }
    flashNotice('ok', 'Reverted changes');
  }, [activeFilePath, flashNotice]);

  // Build CodeMirror EditorState for a file
  const buildEditorState = useCallback((filePath, initialDoc) => {
    return EditorState.create({
      doc: initialDoc,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter({
          openText: '▾',
          closedText: '▸',
        }),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentUnit.of('  '),
        EditorState.tabSize.of(2),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        studioEditorTheme,
        syntaxHighlighting(studioHighlightStyle),
        getLanguageExtension(filePath),
        wrapCompartmentRef.current.of(
          wordWrapRef.current ? EditorView.lineWrapping : []
        ),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              saveFnRef.current?.();
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          ...completionKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.selectionSet || update.docChanged) {
            const main = update.state.selection.main;
            const lineObj = update.state.doc.lineAt(main.head);
            setCursorInfo({
              line: lineObj.number,
              col: main.head - lineObj.from + 1,
              selected: Math.abs(main.to - main.from),
            });
          }
          if (update.docChanged && !isExternalSyncRef.current) {
            const pathNow = mountedPathRef.current;
            if (!pathNow) return;
            const nextDoc = update.state.doc.toString();
            setFileContents((prev) => {
              const entry = prev[pathNow];
              if (!entry || entry.content === nextDoc) return prev;
              return {
                ...prev,
                [pathNow]: {
                  ...entry,
                  content: nextDoc,
                },
              };
            });
          }
        }),
      ],
    });
  }, []);

  // Mount / swap CodeMirror EditorState when active file is ready
  const canRenderTextEditor = Boolean(
    activeFilePath &&
      activeData &&
      !activeData.loading &&
      !activeData.error &&
      !activeData.isBinary
  );

  useEffect(() => {
    if (!canRenderTextEditor || !cmHostRef.current || !activeFilePath) {
      if (editorViewRef.current) {
        if (mountedPathRef.current) {
          editorStatesRef.current.set(
            mountedPathRef.current,
            editorViewRef.current.state
          );
        }
        editorViewRef.current.destroy();
        editorViewRef.current = null;
        mountedPathRef.current = null;
      }
      return;
    }

    const currentEntry = fileContentsRef.current[activeFilePath];
    const desiredText = currentEntry?.content ?? '';

    // Save previous file's EditorState before switching
    if (
      editorViewRef.current &&
      mountedPathRef.current &&
      mountedPathRef.current !== activeFilePath
    ) {
      editorStatesRef.current.set(
        mountedPathRef.current,
        editorViewRef.current.state
      );
    }

    let nextState = editorStatesRef.current.get(activeFilePath);
    if (!nextState) {
      nextState = buildEditorState(activeFilePath, desiredText);
      editorStatesRef.current.set(activeFilePath, nextState);
    }

    if (!editorViewRef.current) {
      mountedPathRef.current = activeFilePath;
      editorViewRef.current = new EditorView({
        state: nextState,
        parent: cmHostRef.current,
      });
    } else if (mountedPathRef.current !== activeFilePath) {
      mountedPathRef.current = activeFilePath;
      editorViewRef.current.setState(nextState);
    }

    // Ensure wrap compartment matches current toggle
    editorViewRef.current.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(
        wordWrapRef.current ? EditorView.lineWrapping : []
      ),
    });

    // Update cursor telemetry for newly activated tab
    const main = editorViewRef.current.state.selection.main;
    const lineObj = editorViewRef.current.state.doc.lineAt(main.head);
    setCursorInfo({
      line: lineObj.number,
      col: main.head - lineObj.from + 1,
      selected: Math.abs(main.to - main.from),
    });
  }, [canRenderTextEditor, activeFilePath, buildEditorState]);

  // Reconfigure wordWrap dynamically without losing cursor/undo
  useEffect(() => {
    if (!editorViewRef.current) return;
    editorViewRef.current.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(
        wordWrap ? EditorView.lineWrapping : []
      ),
    });
  }, [wordWrap]);

  // Cleanup EditorView on unmount
  useEffect(() => {
    return () => {
      clearTimeout(noticeTimerRef.current);
      if (editorViewRef.current) {
        editorViewRef.current.destroy();
        editorViewRef.current = null;
      }
    };
  }, []);

  // Trigger CodeMirror Find & Replace panel
  const handleOpenFind = useCallback(() => {
    if (!editorViewRef.current) return;
    openSearchPanel(editorViewRef.current);
    editorViewRef.current.focus();
  }, []);

  // Close Tab (and clean up cached state if not dirty)
  const closeTab = useCallback(
    (filePath, e) => {
      e?.stopPropagation();
      setOpenTabs((prev) => {
        const idx = prev.indexOf(filePath);
        const nextTabs = prev.filter((t) => t !== filePath);
        if (activeFilePathRef.current === filePath) {
          const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)] || null;
          setActiveFilePath(fallback);
        }
        return nextTabs;
      });
      editorStatesRef.current.delete(filePath);
    },
    []
  );

  const toggleDir = useCallback((dirPath) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  }, []);

  // Sidebar drag resizer
  const startSidebarResize = useCallback(
    (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = sidebarWidth;
      const onMove = (ev) => {
        const nextW = Math.max(170, Math.min(380, startW + (ev.clientX - startX)));
        setSidebarWidth(nextW);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [sidebarWidth]
  );

  const handleCopyCode = useCallback(() => {
    const text =
      mountedPathRef.current === activeFilePath && editorViewRef.current
        ? editorViewRef.current.state.doc.toString()
        : activeData?.content;
    if (typeof text !== 'string') return;
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  }, [activeFilePath, activeData?.content]);

  // Begin creating file or directory
  const beginCreateNode = useCallback((type, parentPath = '') => {
    setConfirmDeletePath(null);
    setCreateName('');
    setCreatingNode({ type, parentPath });
    if (parentPath) {
      setExpandedDirs((prev) => new Set([...prev, parentPath]));
    }
  }, []);

  const handleCreateSubmit = async (e) => {
    e?.preventDefault();
    const trimmed = createName.trim().replace(/^\/+|\/+$/g, '');
    if (!trimmed || !creatingNode || !projectName || createSubmittingRef.current) {
      setCreatingNode(null);
      return;
    }
    createSubmittingRef.current = true;
    const fullPath = creatingNode.parentPath
      ? `${creatingNode.parentPath}/${trimmed}`
      : trimmed;
    const targetType = creatingNode.type;

    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/file`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: fullPath, type: targetType }),
        }
      );
      if (res.ok) {
        setCreatingNode(null);
        setCreateName('');
        await fetchTree();
        if (targetType === 'file') {
          openFile(fullPath);
        } else {
          setExpandedDirs((prev) => new Set([...prev, fullPath]));
        }
      } else {
        const err = await res.json().catch(() => ({}));
        flashNotice('err', err.detail || 'Could not create item', 2800);
      }
    } catch {
      flashNotice('err', 'Backend offline — could not create item', 2800);
    } finally {
      createSubmittingRef.current = false;
    }
  };

  const executeDeleteNode = async (nodePath, e) => {
    e?.stopPropagation();
    if (!projectName || !nodePath) return;
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(
          projectName
        )}/file?path=${encodeURIComponent(nodePath)}`,
        { method: 'DELETE' }
      );
      if (res.ok) {
        setConfirmDeletePath(null);
        // Close exact tab and any nested child tabs if a directory was deleted
        const prefix = `${nodePath}/`;
        setOpenTabs((prev) => {
          const remaining = prev.filter((p) => p !== nodePath && !p.startsWith(prefix));
          if (
            activeFilePathRef.current &&
            (activeFilePathRef.current === nodePath ||
              activeFilePathRef.current.startsWith(prefix))
          ) {
            setActiveFilePath(remaining[remaining.length - 1] || null);
          }
          return remaining;
        });
        setFileContents((prev) => {
          const next = { ...prev };
          for (const k of Object.keys(next)) {
            if (k === nodePath || k.startsWith(prefix)) {
              delete next[k];
              editorStatesRef.current.delete(k);
            }
          }
          return next;
        });
        await fetchTree();
      } else {
        const err = await res.json().catch(() => ({}));
        flashNotice('err', err.detail || 'Delete failed', 2600);
      }
    } catch {
      flashNotice('err', 'Backend offline — delete failed', 2600);
    }
  };

  // Binary blob preview URL
  useEffect(() => {
    if (!activeData?.isBinary || !activeData?.content) {
      setBinaryObjectUrl('');
      return;
    }
    let url = '';
    try {
      const binStr = atob(activeData.content);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) {
        bytes[i] = binStr.charCodeAt(i);
      }
      const blob = new Blob([bytes], {
        type: activeData.mimeType || 'application/octet-stream',
      });
      url = URL.createObjectURL(blob);
      setBinaryObjectUrl(url);
    } catch {
      setBinaryObjectUrl('');
    }
    return () => {
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }
    };
  }, [activeData?.isBinary, activeData?.content, activeData?.mimeType]);

  const normalizedFilter = searchQuery.trim().toLowerCase();

  const renderTreeNodes = (nodes, depth = 0) =>
    nodes.map((node) => {
      if (normalizedFilter && !treeMatchesFilter(node, normalizedFilter)) {
        return null;
      }
      const isDir = node.type === 'directory';
      const isOpen = normalizedFilter ? true : expandedDirs.has(node.path);
      const isActive = activeFilePath === node.path;
      const nodeEntry = !isDir ? fileContents[node.path] : null;
      const nodeDirty = Boolean(
        nodeEntry &&
          !nodeEntry.loading &&
          !nodeEntry.isBinary &&
          nodeEntry.content !== nodeEntry.original
      );
      const isConfirming = confirmDeletePath === node.path;

      return (
        <div key={node.path} className="code-ide__tree-branch">
          <div
            className={`code-ide__tree-node ${
              isActive ? 'code-ide__tree-node--active' : ''
            }`}
            style={{ paddingLeft: `${10 + depth * 13}px` }}
            onClick={() => (isDir ? toggleDir(node.path) : openFile(node.path))}
            title={node.path}
          >
            {isDir ? (
              <span
                className={`code-ide__chevron ${
                  isOpen ? 'code-ide__chevron--open' : ''
                }`}
              >
                <ChevronRightIcon />
              </span>
            ) : (
              <span className="code-ide__chevron-spacer" />
            )}

            <span className="code-ide__file-icon">
              {isDir ? (
                <FolderIcon open={isOpen} />
              ) : (
                <FileTypeIcon path={node.path} />
              )}
            </span>

            <span className="code-ide__node-name">{node.name}</span>

            {nodeDirty && (
              <span
                className="code-ide__tree-dirty-dot"
                title="Unsaved changes"
              />
            )}

            <div className="code-ide__node-actions">
              {isDir && (
                <>
                  <button
                    type="button"
                    className="code-ide__node-action-btn"
                    title="New file inside folder"
                    aria-label={`New file in ${node.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      beginCreateNode('file', node.path);
                    }}
                  >
                    <PlusFileIcon />
                  </button>
                  <button
                    type="button"
                    className="code-ide__node-action-btn"
                    title="New folder inside folder"
                    aria-label={`New folder in ${node.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      beginCreateNode('directory', node.path);
                    }}
                  >
                    <PlusFolderIcon />
                  </button>
                </>
              )}
              <button
                type="button"
                className="code-ide__node-action-btn code-ide__node-action-btn--danger"
                title={`Delete ${node.name}`}
                aria-label={`Delete ${node.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setCreatingNode(null);
                  setConfirmDeletePath((prev) =>
                    prev === node.path ? null : node.path
                  );
                }}
              >
                <TrashIcon />
              </button>
            </div>
          </div>

          {isConfirming && (
            <div
              className="code-ide__inline-confirm"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="code-ide__inline-confirm-label">
                Delete <strong>{node.name}</strong>?
              </span>
              <div className="code-ide__inline-confirm-btns">
                <button
                  type="button"
                  className="code-ide__confirm-cancel"
                  onClick={() => setConfirmDeletePath(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="code-ide__confirm-delete"
                  onClick={(e) => executeDeleteNode(node.path, e)}
                >
                  Delete
                </button>
              </div>
            </div>
          )}

          {creatingNode && creatingNode.parentPath === node.path && (
            <form
              onSubmit={handleCreateSubmit}
              className="code-ide__inline-create"
              style={{ paddingLeft: `${22 + depth * 13}px` }}
            >
              <span className="code-ide__file-icon">
                {creatingNode.type === 'directory' ? (
                  <FolderIcon open={false} />
                ) : (
                  <FileTypeIcon path={createName || 'file.txt'} />
                )}
              </span>
              <input
                autoFocus
                className="code-ide__inline-input"
                placeholder={`New ${creatingNode.type} name…`}
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                onBlur={() => {
                  if (!createSubmittingRef.current) {
                    if (createName.trim()) {
                      void handleCreateSubmit();
                    } else {
                      setCreatingNode(null);
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setCreateName('');
                    setCreatingNode(null);
                  }
                }}
              />
            </form>
          )}

          {isDir &&
            isOpen &&
            Array.isArray(node.children) &&
            renderTreeNodes(node.children, depth + 1)}
        </div>
      );
    });

  const formattedProjectTitle = useMemo(() => {
    if (!projectName) return 'Explorer';
    return projectName;
  }, [projectName]);

  return (
    <div className="code-ide">
      <div className="code-ide__body">
        {/* Left Sidebar: Resizable & Collapsible File Explorer */}
        {sidebarOpen && (
          <>
            <aside
              className="code-ide__sidebar"
              style={{ width: `${sidebarWidth}px` }}
              aria-label="Workspace files"
            >
              <div className="code-ide__sidebar-header">
                <div className="code-ide__project-badge" title={projectName}>
                  <FolderIcon open={true} />
                  <span>{formattedProjectTitle}</span>
                </div>
                <div className="code-ide__sidebar-tools">
                  <button
                    type="button"
                    className="code-ide__tool-btn"
                    title="New file"
                    aria-label="New file"
                    onClick={() => beginCreateNode('file', '')}
                  >
                    <PlusFileIcon />
                  </button>
                  <button
                    type="button"
                    className="code-ide__tool-btn"
                    title="New folder"
                    aria-label="New folder"
                    onClick={() => beginCreateNode('directory', '')}
                  >
                    <PlusFolderIcon />
                  </button>
                  <button
                    type="button"
                    className="code-ide__tool-btn"
                    title="Refresh file tree"
                    aria-label="Refresh file tree"
                    onClick={fetchTree}
                  >
                    <RefreshIcon />
                  </button>
                </div>
              </div>

              <div className="code-ide__search-wrap">
                <div className="code-ide__search-box">
                  <span className="code-ide__search-icon">
                    <SearchIcon />
                  </span>
                  <input
                    type="text"
                    className="code-ide__search-input"
                    placeholder="Filter files…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="code-ide__search-clear"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear filter"
                    >
                      <CloseIcon />
                    </button>
                  )}
                </div>
              </div>

              {creatingNode && creatingNode.parentPath === '' && (
                <form
                  onSubmit={handleCreateSubmit}
                  className="code-ide__inline-create"
                >
                  <span className="code-ide__file-icon">
                    {creatingNode.type === 'directory' ? (
                      <FolderIcon open={false} />
                    ) : (
                      <FileTypeIcon path={createName || 'file.txt'} />
                    )}
                  </span>
                  <input
                    autoFocus
                    className="code-ide__inline-input"
                    placeholder={`New ${creatingNode.type}…`}
                    value={createName}
                    onChange={(e) => setCreateName(e.target.value)}
                    onBlur={() => {
                      if (!createSubmittingRef.current) {
                        if (createName.trim()) {
                          void handleCreateSubmit();
                        } else {
                          setCreatingNode(null);
                        }
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setCreateName('');
                        setCreatingNode(null);
                      }
                    }}
                  />
                </form>
              )}

              <div className="code-ide__tree-list">
                {treeError && tree.length === 0 ? (
                  <div className="code-ide__tree-empty">{treeError}</div>
                ) : tree.length === 0 ? (
                  <div className="code-ide__tree-empty">No files found</div>
                ) : (
                  renderTreeNodes(tree)
                )}
              </div>
            </aside>
            <div
              className="code-ide__resizer"
              onMouseDown={startSidebarResize}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize file explorer"
            />
          </>
        )}

        {/* Right Main Pane: Multi-Tab Bar + Breadcrumb Subbar + CodeMirror 6 */}
        <section className="code-ide__main">
          <div className="code-ide__tabs-bar">
            <button
              type="button"
              className={`code-ide__sidebar-toggle ${
                sidebarOpen ? 'is-active' : ''
              }`}
              onClick={() => setSidebarOpen((v) => !v)}
              title={sidebarOpen ? 'Hide file explorer' : 'Show file explorer'}
              aria-label={sidebarOpen ? 'Hide file explorer' : 'Show file explorer'}
            >
              <SidebarGlyph />
            </button>

            <div className="code-ide__tabs-track" role="tablist">
              {openTabs.map((tabPath) => {
                const tabName = tabPath.split('/').pop();
                const tabData = fileContents[tabPath];
                const tabIsDirty = Boolean(
                  tabData &&
                    !tabData.loading &&
                    !tabData.isBinary &&
                    tabData.content !== tabData.original
                );
                const isActive = tabPath === activeFilePath;

                return (
                  <div
                    key={tabPath}
                    role="tab"
                    aria-selected={isActive}
                    className={`code-ide__tab ${
                      isActive ? 'code-ide__tab--active' : ''
                    }`}
                    onClick={() => openFile(tabPath)}
                    onAuxClick={(e) => {
                      if (e.button === 1) closeTab(tabPath, e);
                    }}
                    title={tabPath}
                  >
                    <FileTypeIcon path={tabPath} />
                    <span className="code-ide__tab-label">{tabName}</span>
                    {tabIsDirty && (
                      <span
                        className="code-ide__tab-dirty-dot"
                        title="Unsaved changes"
                      />
                    )}
                    <button
                      type="button"
                      className="code-ide__tab-close"
                      title="Close tab"
                      aria-label={`Close ${tabName}`}
                      onClick={(e) => closeTab(tabPath, e)}
                    >
                      <CloseIcon />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {activeFilePath && (
            <div className="code-ide__subbar">
              <div className="code-ide__breadcrumbs">
                {activeFilePath.split('/').map((crumb, idx, arr) => (
                  <span key={idx} className="code-ide__crumb-item">
                    <span
                      className={
                        idx === arr.length - 1
                          ? 'code-ide__crumb-current'
                          : 'code-ide__crumb-dir'
                      }
                    >
                      {crumb}
                    </span>
                    {idx < arr.length - 1 && (
                      <span className="code-ide__crumb-sep">›</span>
                    )}
                  </span>
                ))}
              </div>

              <div className="code-ide__subbar-actions">
                {saveNotice && (
                  <span
                    className={`code-ide__notice code-ide__notice--${saveNotice.tone}`}
                  >
                    {saveNotice.text}
                  </span>
                )}

                {canRenderTextEditor && (
                  <>
                    <button
                      type="button"
                      className="code-ide__action-mini"
                      onClick={handleOpenFind}
                      title="Find & replace in file (⌘F)"
                      aria-label="Find in file"
                    >
                      <SearchIcon />
                    </button>

                    <button
                      type="button"
                      className={`code-ide__action-mini ${
                        wordWrap ? 'is-active' : ''
                      }`}
                      onClick={() => setWordWrap((w) => !w)}
                      title={wordWrap ? 'Disable word wrap' : 'Enable word wrap'}
                      aria-label="Toggle word wrap"
                      aria-pressed={wordWrap}
                    >
                      <WrapIcon />
                    </button>

                    <button
                      type="button"
                      className="code-ide__action-mini"
                      onClick={handleCopyCode}
                      title="Copy file contents"
                      aria-label="Copy file contents"
                    >
                      {copied ? <CheckIcon /> : <CopyIcon />}
                    </button>

                    {isDirty && (
                      <button
                        type="button"
                        className="code-ide__action-mini"
                        onClick={handleRevert}
                        title="Discard unsaved changes"
                        aria-label="Discard unsaved changes"
                      >
                        <RevertIcon />
                      </button>
                    )}

                    <button
                      type="button"
                      className={`code-ide__save-btn ${
                        isDirty ? 'code-ide__save-btn--dirty' : ''
                      }`}
                      onClick={handleSave}
                      disabled={isSaving || !isDirty}
                      title="Save file (⌘S)"
                    >
                      {isSaving ? 'Saving…' : isDirty ? 'Save' : 'Saved'}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Main Code / Media / Empty Surface */}
          {!activeFilePath ? (
            <div className="code-ide__empty-state">
              <div className="code-ide__empty-icon">
                <FileTypeIcon path="file.txt" />
              </div>
              <div className="code-ide__empty-title">Select a file to edit</div>
              <div className="code-ide__empty-hint">
                Open any file from the explorer on the left
              </div>
            </div>
          ) : activeData?.loading ? (
            <div className="code-ide__empty-state">
              <div className="code-ide__empty-hint">Loading {activeFilePath}…</div>
            </div>
          ) : activeData?.error ? (
            <div className="code-ide__empty-state">
              <div className="code-ide__empty-title">{activeData.error}</div>
              <button
                type="button"
                className="code-ide__retry-btn"
                onClick={() => loadFileFromDisk(activeFilePath, { force: true })}
              >
                Retry
              </button>
            </div>
          ) : activeData?.isBinary ? (
            <div className="code-ide__binary-preview">
              <div className="code-ide__media-stage">
                {String(activeData.mimeType || '').startsWith('video/') &&
                binaryObjectUrl ? (
                  <video
                    key={binaryObjectUrl}
                    src={binaryObjectUrl}
                    controls
                    playsInline
                    preload="metadata"
                    className="code-ide__video-preview"
                  />
                ) : activeData.mimeType === 'application/pdf' &&
                  binaryObjectUrl ? (
                  <iframe
                    key={binaryObjectUrl}
                    src={binaryObjectUrl}
                    title={activeFilePath}
                    className="code-ide__pdf-preview"
                  />
                ) : String(activeData.mimeType || '').startsWith('audio/') &&
                  binaryObjectUrl ? (
                  <audio key={binaryObjectUrl} src={binaryObjectUrl} controls />
                ) : binaryObjectUrl ? (
                  <img
                    className="code-ide__image-preview"
                    src={binaryObjectUrl}
                    alt={activeFilePath}
                  />
                ) : (
                  <span className="code-ide__binary-fallback">
                    Binary asset ({activeData.mimeType || 'application/octet-stream'})
                  </span>
                )}
              </div>
              <div className="code-ide__binary-meta">
                <span>
                  {activeFilePath.split('/').pop()} · {formatBytes(activeData.size)} ·{' '}
                  {activeData.mimeType}
                </span>
                {binaryObjectUrl && (
                  <a
                    href={binaryObjectUrl}
                    download={activeFilePath.split('/').pop() || 'download'}
                    className="code-ide__download-link"
                  >
                    Download
                  </a>
                )}
              </div>
            </div>
          ) : (
            <div className="code-ide__cm-host" ref={cmHostRef} />
          )}
        </section>
      </div>

      {/* Bottom IDE Telemetry Status Bar */}
      <footer className="code-ide__status-bar">
        <div className="code-ide__status-group">
          <span className="code-ide__status-path">
            {activeFilePath || 'No file open'}
          </span>
          {isDirty && (
            <span className="code-ide__status-dirty">Unsaved</span>
          )}
          {activeData?.size > 0 && (
            <span>{formatBytes(activeData.size)}</span>
          )}
        </div>
        <div className="code-ide__status-group">
          {canRenderTextEditor && (
            <>
              <span>
                Ln {cursorInfo.line}, Col {cursorInfo.col}
                {cursorInfo.selected > 0
                  ? ` (${cursorInfo.selected} selected)`
                  : ''}
              </span>
              <span>Spaces: 2</span>
              <span>UTF-8</span>
            </>
          )}
          <span>{getLanguageLabel(activeFilePath)}</span>
        </div>
      </footer>
    </div>
  );
}
