import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { API_BASE_URL } from '../../config';
import {
  downloadAuthenticatedUrl,
  fetchAuthenticatedBlobUrl,
} from '../../lib/app-auth';
import { PermissionPolicySelect } from './AgentaPermissionsSection';
import MarkdownRenderer from '../MarkdownRenderer';
/* ==========================================================================
   Icons (Phosphor-matched 14-16px SVGs)
   ========================================================================== */

const FolderIcon = ({ size = 14, filled = false }) =>
  filled ? (
    <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
      <path d="M216,72H131.31L104,44.69A15.86,15.86,0,0,0,92.69,40H40A16,16,0,0,0,24,56V200.62A15.4,15.4,0,0,0,39.38,216H216.89A15.13,15.13,0,0,0,232,200.89V88A16,16,0,0,0,216,72Z" />
    </svg>
  ) : (
    <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
      <path d="M216,72H131.31L104,44.69A15.86,15.86,0,0,0,92.69,40H40A16,16,0,0,0,24,56V200.62A15.4,15.4,0,0,0,39.38,216H216.89A15.13,15.13,0,0,0,232,200.89V88A16,16,0,0,0,216,72ZM40,56H92.69l16,16H40ZM216,200H40V88H216Z" />
    </svg>
  );

const FolderOpenIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M245,110.64A16,16,0,0,0,232,104H216V88a16,16,0,0,0-16-16H130.67L102.94,51.2a16.14,16.14,0,0,0-9.6-3.2H40A16,16,0,0,0,24,64V208h0a8,8,0,0,0,8,8H211.1a8,8,0,0,0,7.59-5.47l28.49-85.47A16.05,16.05,0,0,0,245,110.64ZM93.34,64l27.73,20.8a16.12,16.12,0,0,0,9.6,3.2H200v16H69.77a16,16,0,0,0-15.18,10.94L40,158.7V64Z" />
  </svg>
);

const CaretLeftIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="15 18 9 12 15 6" />
  </svg>
);

const CaretRightIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

const CaretDownIcon = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const SearchSmallIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

const GridViewIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M104,40H56A16,16,0,0,0,40,56v48a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V56A16,16,0,0,0,104,40Zm0,64H56V56h48v48Zm96-64H152a16,16,0,0,0-16,16v48a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V56A16,16,0,0,0,200,40Zm0,64H152V56h48v48Zm-96,32H56a16,16,0,0,0-16,16v48a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V152A16,16,0,0,0,104,136Zm0,64H56V152h48v48Zm96-64H152a16,16,0,0,0-16,16v48a16,16,0,0,0,16,16h48a16,16,0,0,0,16-16V152A16,16,0,0,0,200,136Zm0,64H152V152h48v48Z" />
  </svg>
);

const ListViewIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M80,64a8,8,0,0,1,8-8H216a8,8,0,0,1,0,16H88A8,8,0,0,1,80,64Zm136,56H88a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16Zm0,64H88a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16ZM44,52A12,12,0,1,0,56,64,12,12,0,0,0,44,52Zm0,64a12,12,0,1,0,12,12A12,12,0,0,0,44,116Zm0,64a12,12,0,1,0,12,12A12,12,0,0,0,44,180Z" />
  </svg>
);

const SidebarRailIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
    <line x1="9" y1="3" x2="9" y2="21" />
  </svg>
);

const SlidersIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M40,88H73a32,32,0,0,0,62,0h81a8,8,0,0,0,0-16H135a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16Zm64-24A16,16,0,1,1,88,80,16,16,0,0,1,104,64ZM216,168H199a32,32,0,0,0-62,0H40a8,8,0,0,0,0,16h97a32,32,0,0,0,62,0h17a8,8,0,0,0,0-16Zm-48,24a16,16,0,1,1,16-16A16,16,0,0,1,168,192Z" />
  </svg>
);

const FolderPlusIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    <line x1="12" y1="11" x2="12" y2="17" />
    <line x1="9" y1="14" x2="15" y2="14" />
  </svg>
);

const FilePlusIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <line x1="12" y1="18" x2="12" y2="12" />
    <line x1="9" y1="15" x2="15" y2="15" />
  </svg>
);

const UploadIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="17 8 12 3 7 8" />
    <line x1="12" y1="3" x2="12" y2="15" />
  </svg>
);

const DownloadIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

const CopyIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);

const PencilIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
  </svg>
);

const TrashIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);

const ArrowsOutIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="15 3 21 3 21 9" />
    <polyline points="9 21 3 21 3 15" />
    <line x1="21" y1="3" x2="14" y2="10" />
    <line x1="3" y1="21" x2="10" y2="14" />
  </svg>
);

const ArrowsInIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="4 14 10 14 10 20" />
    <polyline points="20 10 14 10 14 4" />
    <line x1="14" y1="10" x2="21" y2="3" />
    <line x1="3" y1="21" x2="10" y2="14" />
  </svg>
);

const RefreshSpinIcon = ({ size = 12, spinning = false }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={spinning ? 'ag-drive-spin' : ''}
  >
    <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.19" />
  </svg>
);

/* ==========================================================================
   Agenta Drive Helpers (`driveKinds.ts`, `driveTree.ts`, `renderers.tsx`)
   ========================================================================== */

export function resolveDriveFileKind(filePath = '') {
  const lower = String(filePath).toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.mdx')) return 'markdown';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) return 'csv';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.gif') ||
    lower.endsWith('.webp') ||
    lower.endsWith('.svg') ||
    lower.endsWith('.ico')
  ) {
    return 'image';
  }
  if (lower.endsWith('.mp4') || lower.endsWith('.webm') || lower.endsWith('.mov')) return 'video';
  if (lower.endsWith('.mp3') || lower.endsWith('.wav') || lower.endsWith('.ogg')) return 'audio';
  if (lower.endsWith('.pdf')) return 'pdf';
  if (
    lower.endsWith('.js') ||
    lower.endsWith('.jsx') ||
    lower.endsWith('.ts') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.css') ||
    lower.endsWith('.py') ||
    lower.endsWith('.rs') ||
    lower.endsWith('.go') ||
    lower.endsWith('.sh') ||
    lower.endsWith('.yml') ||
    lower.endsWith('.yaml') ||
    lower.endsWith('.toml') ||
    lower.endsWith('.sql')
  ) {
    return 'code';
  }
  if (lower.endsWith('.txt') || lower.endsWith('.log') || lower.endsWith('.env.example')) {
    return 'text';
  }
  return 'code';
}

export function formatRelativeTime(mtimeMs) {
  if (!mtimeMs) return 'just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - Number(mtimeMs)) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function formatHumanSize(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

export function parseCsv(text = '', maxRows = 250, delimiter = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      if (rows.length >= maxRows) return rows;
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.length > 1 || row[0] !== '') rows.push(row);
  return rows;
}

/** Agenta DriveTypeMark — colored file badge by extension */
export function DriveTypeMark({ path = '', isFolder = false, size = 'sm' }) {
  if (isFolder) {
    return (
      <span className={`ag-drive-mark ag-drive-mark--folder ag-drive-mark--${size}`}>
        <FolderIcon size={size === 'lg' ? 22 : 15} filled />
      </span>
    );
  }
  const kind = resolveDriveFileKind(path);
  const badgeMap = {
    markdown: { label: 'M↓', tone: 'blue' },
    json: { label: '{}', tone: 'amber' },
    csv: { label: '⊞', tone: 'green' },
    html: { label: '<>', tone: 'orange' },
    image: { label: 'IMG', tone: 'purple' },
    video: { label: 'VID', tone: 'purple' },
    audio: { label: 'AUD', tone: 'amber' },
    code: { label: '</>', tone: 'cyan' },
    text: { label: 'TXT', tone: 'neutral' },
    pdf: { label: 'PDF', tone: 'red' },
  };
  const cfg = badgeMap[kind] || badgeMap.text;
  return (
    <span className={`ag-drive-mark ag-drive-mark--${cfg.tone} ag-drive-mark--${size}`}>
      {cfg.label}
    </span>
  );
}

const SKELETON_NAME_WIDTHS = ['62%', '44%', '72%'];

/* ==========================================================================
   Main Component: AgentaFilesSection
   Implements StorageFilesHeader + StorageSection + Docked DriveExplorer
   ========================================================================== */

export default function AgentaFilesSection({ projectName, agent }) {
  const agentId = agent?.id || 'ops';
  const mountId = `mount-cwd-${agentId}`;
  const baseUrl = projectName
    ? `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/mounts`
    : null;

  // Summary state (Recent files region in right config panel)
  const [recents, setRecents] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryFetching, setSummaryFetching] = useState(false);
  const [summaryError, setSummaryError] = useState(false);
  const [stageDropActive, setStageDropActive] = useState(false);

  // Full DriveExplorer open state & navigation history
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [explorerExpanded, setExplorerExpanded] = useState(false);
  const [treeVisible, setTreeVisible] = useState(true);
  const [allEntries, setAllEntries] = useState([]);
  const [treeLoading, setTreeLoading] = useState(false);

  // Explorer selection & history stack (`useDriveSelection`)
  const [history, setHistory] = useState({ stack: [''], index: 0 });
  const selectedPath = history.stack[history.index] ?? '';

  // Explorer filters & view mode (`useDriveFilters`)
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState('grid'); // 'grid' | 'list'
  const [sortBy, setSortBy] = useState('name'); // 'name' | 'modified' | 'size'
  const [showHidden, setShowHidden] = useState(false);
  const [showGitignored, setShowGitignored] = useState(false);
  const [showFilterMenu, setShowFilterMenu] = useState(false);
  const [_showMoreMenu, setShowMoreMenu] = useState(false);
  const [expandedDirs, setExpandedDirs] = useState({
    '': true,
    company: true,
    'company/artifacts': true,
    'company/artifacts/growth': true,
  });

  // Active file preview & editor state (`useDriveFileEditor`)
  const [activeFileData, setActiveFileData] = useState(null);
  const [activeMediaObjectUrl, setActiveMediaObjectUrl] = useState('');
  const [fileLoading, setFileLoading] = useState(false);
  const [editorMode, setEditorMode] = useState('preview'); // 'preview' | 'edit'
  const [editorDraft, setEditorDraft] = useState('');
  const [saveStatus, setSaveStatus] = useState('clean'); // 'clean' | 'pending' | 'saving' | 'saved' | 'error'
  const [htmlViewMode, setHtmlViewMode] = useState('app'); // 'app' | 'code'
  const [detailsOpen, setDetailsOpen] = useState(false);

  // Inline create / rename state (`DriveNameField`)
  const [nameEdit, setNameEdit] = useState(null); // { mode: 'rename' | 'new-file' | 'new-folder', targetPath, draftName }
  const [contextMenu, setContextMenu] = useState(null); // { x, y, item }
  const [toastMessage, setToastMessage] = useState(null);

  const uploadInputRef = useRef(null);

  const showToast = useCallback((msg) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 2200);
  }, []);

  // 1. Fetch Recent Files summary (`order=recent&limit=5`)
  const fetchSummary = useCallback(
    async (isRetry = false) => {
      if (!baseUrl) return;
      if (isRetry) setSummaryFetching(true);
      try {
        const res = await fetch(
          `${baseUrl}/${encodeURIComponent(mountId)}/files?order=recent&limit=8&git_aware=true`
        );
        if (!res.ok) throw new Error('Failed to load mount summary');
        const data = await res.json();
        setRecents(Array.isArray(data.files) ? data.files : []);
        setTotalCount(typeof data.total === 'number' ? data.total : (data.files?.length ?? 0));
        setSummaryError(false);
      } catch {
        setSummaryError(true);
      } finally {
        setSummaryLoading(false);
        setSummaryFetching(false);
      }
    },
    [baseUrl, mountId]
  );

  // 2. Fetch full Drive tree when Explorer is open
  const fetchDriveTree = useCallback(async () => {
    if (!baseUrl) return;
    setTreeLoading(true);
    try {
      const params = new URLSearchParams({
        git_aware: 'true',
        include_gitignored: showGitignored ? 'true' : 'false',
        show_hidden: showHidden ? 'true' : 'false',
      });
      const res = await fetch(
        `${baseUrl}/${encodeURIComponent(mountId)}/files?${params.toString()}`
      );
      if (res.ok) {
        const data = await res.json();
        setAllEntries(Array.isArray(data.files) ? data.files : []);
        if (typeof data.total === 'number') setTotalCount(data.total);
      }
    } catch {} finally {
      setTreeLoading(false);
    }
  }, [baseUrl, mountId, showGitignored, showHidden]);

  useEffect(() => {
    setSummaryLoading(true);
    fetchSummary(false);
  }, [fetchSummary]);

  useEffect(() => {
    if (explorerOpen) {
      fetchDriveTree();
    }
  }, [explorerOpen, fetchDriveTree]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onFilesChanged = (evt) => {
      if (evt?.detail?.project && projectName && evt.detail.project !== projectName) return;
      fetchSummary(false);
      if (explorerOpen) {
        fetchDriveTree();
      }
    };
    window.addEventListener('crbn:workspace-files-changed', onFilesChanged);
    return () => window.removeEventListener('crbn:workspace-files-changed', onFilesChanged);
  }, [projectName, explorerOpen, fetchSummary, fetchDriveTree]);
  // Close context menu on outside click
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [contextMenu]);

  // Navigation helpers (`useDriveSelection`)
  const selectPath = useCallback((nextPath) => {
    const cleaned = String(nextPath ?? '').replace(/^\/+|\/+$/g, '');
    setHistory((prev) => {
      if (prev.stack[prev.index] === cleaned) return prev;
      const nextStack = prev.stack.slice(0, prev.index + 1);
      nextStack.push(cleaned);
      return { stack: nextStack, index: nextStack.length - 1 };
    });
    // Ensure parent directories are expanded in the tree rail
    if (cleaned) {
      const parts = cleaned.split('/');
      setExpandedDirs((prev) => {
        const next = { ...prev, '': true };
        let acc = '';
        for (let i = 0; i < parts.length - 1; i++) {
          acc = acc ? `${acc}/${parts[i]}` : parts[i];
          next[acc] = true;
        }
        return next;
      });
    }
  }, []);

  const canGoBack = history.index > 0;
  const canGoForward = history.index < history.stack.length - 1;
  const goBack = useCallback(() => {
    setHistory((prev) => (prev.index > 0 ? { ...prev, index: prev.index - 1 } : prev));
  }, []);
  const goForward = useCallback(() => {
    setHistory((prev) =>
      prev.index < prev.stack.length - 1 ? { ...prev, index: prev.index + 1 } : prev
    );
  }, []);

  const openExplorerAt = useCallback(
    (targetPath = '') => {
      setExplorerOpen(true);
      selectPath(targetPath);
    },
    [selectPath]
  );

  // Determine whether `selectedPath` is a folder or a file
  const entryByPath = useMemo(() => {
    const map = {};
    allEntries.forEach((e) => {
      map[e.path] = e;
    });
    return map;
  }, [allEntries]);

  const selectedEntry = selectedPath ? entryByPath[selectedPath] : null;
  const selectedIsFolder =
    selectedPath === '' ||
    Boolean(selectedEntry?.is_folder) ||
    allEntries.some((e) => e.path.startsWith(`${selectedPath}/`));

  const currentFolder = useMemo(() => {
    if (selectedIsFolder) return selectedPath;
    const idx = selectedPath.lastIndexOf('/');
    return idx === -1 ? '' : selectedPath.slice(0, idx);
  }, [selectedIsFolder, selectedPath]);

  // Load selected file content when a file is selected
  useEffect(() => {
    if (!explorerOpen || !baseUrl || !selectedPath || selectedIsFolder) {
      setActiveFileData(null);
      setActiveMediaObjectUrl('');
      return;
    }
    let cancelled = false;
    let createdObjectUrl = '';
    const controller = new AbortController();
    const kind = resolveDriveFileKind(selectedPath);
    const isRichBinary =
      kind === 'image' || kind === 'video' || kind === 'pdf' || kind === 'audio';

    setFileLoading(true);
    setActiveMediaObjectUrl('');

    if (isRichBinary) {
      const rawUrl = `${baseUrl}/${encodeURIComponent(
        mountId
      )}/files/download?path=${encodeURIComponent(selectedPath)}&raw=1`;
      fetchAuthenticatedBlobUrl(rawUrl, controller.signal)
        .then(({ objectUrl, mimeType, size }) => {
          if (cancelled) {
            URL.revokeObjectURL(objectUrl);
            return;
          }
          createdObjectUrl = objectUrl;
          const metaEntry = entryByPath[selectedPath];
          setActiveMediaObjectUrl(objectUrl);
          setActiveFileData({
            path: selectedPath,
            size: metaEntry?.size ?? size,
            mtime: metaEntry?.mtime ?? Date.now(),
            mimeType,
            isBinary: true,
          });
          setEditorMode('preview');
        })
        .catch((err) => {
          if (!cancelled && err?.name !== 'AbortError') {
            showToast('Could not load binary preview');
          }
        })
        .finally(() => {
          if (!cancelled) setFileLoading(false);
        });
    } else {
      fetch(
        `${baseUrl}/${encodeURIComponent(mountId)}/files/download?path=${encodeURIComponent(
          selectedPath
        )}`,
        { signal: controller.signal }
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (cancelled || !data) return;
          setActiveFileData(data);
          setEditorDraft(typeof data.content === 'string' ? data.content : '');
          setSaveStatus('clean');
          setEditorMode(kind === 'code' || kind === 'json' ? 'edit' : 'preview');
        })
        .catch((err) => {
          if (!cancelled && err?.name !== 'AbortError') {
            showToast('Could not load file');
          }
        })
        .finally(() => {
          if (!cancelled) setFileLoading(false);
        });
    }

    return () => {
      cancelled = true;
      controller.abort();
      if (createdObjectUrl) {
        try {
          URL.revokeObjectURL(createdObjectUrl);
        } catch {}
      }
    };
  }, [explorerOpen, baseUrl, mountId, selectedPath, selectedIsFolder, entryByPath, showToast]);

  // Save edited file (`saveMountText`)
  const handleSaveFile = useCallback(
    async (contentToSave = editorDraft) => {
      if (!baseUrl || !selectedPath || selectedIsFolder) return;
      setSaveStatus('saving');
      try {
        const res = await fetch(
          `${baseUrl}/${encodeURIComponent(mountId)}/files?path=${encodeURIComponent(
            selectedPath
          )}`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: contentToSave }),
          }
        );
        if (!res.ok) throw new Error('Save failed');
        setActiveFileData((prev) => (prev ? { ...prev, content: contentToSave } : prev));
        setSaveStatus('saved');
        fetchSummary(true);
        fetchDriveTree();
      } catch {
        setSaveStatus('error');
      }
    },
    [baseUrl, mountId, selectedPath, selectedIsFolder, editorDraft, fetchSummary, fetchDriveTree]
  );

  // Upload files (`uploadMountFile`)
  const handleUploadFileList = useCallback(
    async (fileList, destFolder = currentFolder) => {
      if (!baseUrl || !fileList || fileList.length === 0) return;
      const filesPayload = [];
      for (const file of Array.from(fileList)) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        filesPayload.push({
          name: file.name,
          relativePath: file.name,
          content: btoa(binary),
          encoding: 'base64',
        });
      }
      try {
        const res = await fetch(
          `${baseUrl}/${encodeURIComponent(mountId)}/files/upload`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folder: destFolder, files: filesPayload }),
          }
        );
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody?.detail || `Upload failed (HTTP ${res.status})`);
        }
        showToast(`Uploaded ${filesPayload.length} ${filesPayload.length === 1 ? 'file' : 'files'}`);
        await fetchSummary(true);
        await fetchDriveTree();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Upload failed');
      }
    },
    [baseUrl, mountId, currentFolder, showToast, fetchSummary, fetchDriveTree]
  );

  // Create new file or folder / Rename existing (`useDriveWrites`)
  const handleCommitNameEdit = useCallback(
    async (e) => {
      e?.preventDefault();
      if (!nameEdit || !baseUrl) return;
      const cleanName = nameEdit.draftName.trim().replace(/[/\\]/g, '');
      if (!cleanName) {
        setNameEdit(null);
        return;
      }

      try {
        if (nameEdit.mode === 'new-folder') {
          const targetPath = nameEdit.parentFolder
            ? `${nameEdit.parentFolder}/${cleanName}`
            : cleanName;
          const res = await fetch(
            `${baseUrl}/${encodeURIComponent(mountId)}/files/folder`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ path: targetPath }),
            }
          );
          if (!res.ok) {
            const errBody = await res.json().catch(() => ({}));
            throw new Error(errBody?.detail || `Could not create folder (HTTP ${res.status})`);
          }
          showToast(`Created folder ${cleanName}`);
          await fetchDriveTree();
          selectPath(targetPath);
        } else if (nameEdit.mode === 'new-file') {
          const targetPath = nameEdit.parentFolder
            ? `${nameEdit.parentFolder}/${cleanName}`
            : cleanName;
          const res = await fetch(
            `${baseUrl}/${encodeURIComponent(mountId)}/files?path=${encodeURIComponent(
              targetPath
            )}`,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                content: cleanName.endsWith('.md') ? `# ${cleanName.replace(/\.md$/, '')}\n\n` : '',
              }),
            }
          );
          if (!res.ok) {
            const errBody = await res.json().catch(() => ({}));
            throw new Error(errBody?.detail || `Could not create file (HTTP ${res.status})`);
          }
          showToast(`Created ${cleanName}`);
          await fetchSummary(true);
          await fetchDriveTree();
          selectPath(targetPath);
        } else if (nameEdit.mode === 'rename' && nameEdit.targetPath) {
          const slashIdx = nameEdit.targetPath.lastIndexOf('/');
          const parent = slashIdx === -1 ? '' : nameEdit.targetPath.slice(0, slashIdx);
          const toPath = parent ? `${parent}/${cleanName}` : cleanName;
          if (toPath !== nameEdit.targetPath) {
            const res = await fetch(
              `${baseUrl}/${encodeURIComponent(mountId)}/files/rename`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fromPath: nameEdit.targetPath, toPath }),
              }
            );
            if (!res.ok) {
              const errBody = await res.json().catch(() => ({}));
              throw new Error(errBody?.detail || `Rename failed (HTTP ${res.status})`);
            }
            showToast(`Renamed to ${cleanName}`);
            await fetchSummary(true);
            await fetchDriveTree();
            if (selectedPath === nameEdit.targetPath) {
              selectPath(toPath);
            }
          }
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not save file change');
      }
      setNameEdit(null);
    },
    [nameEdit, baseUrl, mountId, showToast, fetchDriveTree, fetchSummary, selectPath, selectedPath]
  );

  // Delete file or folder (`deleteMountPath`)
  const handleDeletePath = useCallback(
    async (targetPath) => {
      if (!baseUrl || !targetPath) return;
      try {
        const res = await fetch(
          `${baseUrl}/${encodeURIComponent(mountId)}/files?path=${encodeURIComponent(targetPath)}`,
          { method: 'DELETE' }
        );
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody?.detail || `Delete failed (HTTP ${res.status})`);
        }
        showToast(`Deleted ${targetPath.split('/').pop()}`);
        await fetchSummary(true);
        await fetchDriveTree();
        if (selectedPath === targetPath || selectedPath.startsWith(`${targetPath}/`)) {
          const slashIdx = targetPath.lastIndexOf('/');
          selectPath(slashIdx === -1 ? '' : targetPath.slice(0, slashIdx));
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Delete failed');
      }
    },
    [baseUrl, mountId, showToast, fetchSummary, fetchDriveTree, selectedPath, selectPath]
  );

  // Copy path & Download item
  const handleCopyPath = useCallback(
    (targetPath) => {
      if (!targetPath) return;
      navigator.clipboard?.writeText(targetPath);
      showToast('Path copied');
    },
    [showToast]
  );

  const handleDownloadPath = useCallback(
    (targetPath = selectedPath) => {
      if (!baseUrl) return;
      const cleanTarget = targetPath || '';
      const url = `${baseUrl}/${encodeURIComponent(
        mountId
      )}/files/download?path=${encodeURIComponent(cleanTarget)}&raw=1`;
      const suggestedName = cleanTarget.split('/').pop() || 'download';
      downloadAuthenticatedUrl(url, suggestedName).catch(() => showToast('Download failed'));
    },
    [baseUrl, mountId, selectedPath, showToast]
  );

  // Immediate children of current folder (or search results)
  const visibleFolderNodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? allEntries.filter((e) => e.path.toLowerCase().includes(q))
      : allEntries.filter((e) => {
          const slashIdx = e.path.lastIndexOf('/');
          const parent = slashIdx === -1 ? '' : e.path.slice(0, slashIdx);
          return parent === selectedPath;
        });

    return [...list].sort((a, b) => {
      if (a.is_folder !== b.is_folder) return a.is_folder ? -1 : 1;
      if (sortBy === 'modified') return (b.mtime || 0) - (a.mtime || 0);
      if (sortBy === 'size') return (b.size || 0) - (a.size || 0);
      return a.name.localeCompare(b.name);
    });
  }, [allEntries, search, selectedPath, sortBy]);

  // Hierarchical tree rows for left rail
  const flatTreeRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q) {
      return allEntries
        .filter((e) => e.path.toLowerCase().includes(q))
        .map((e) => ({ ...e, depth: 1 }));
    }

    const rows = [];
    const walkDir = (parentPath, depth) => {
      const children = allEntries
        .filter((e) => {
          const idx = e.path.lastIndexOf('/');
          const p = idx === -1 ? '' : e.path.slice(0, idx);
          return p === parentPath;
        })
        .sort((a, b) => {
          if (a.is_folder !== b.is_folder) return a.is_folder ? -1 : 1;
          return a.name.localeCompare(b.name);
        });

      for (const child of children) {
        rows.push({ ...child, depth });
        if (child.is_folder && expandedDirs[child.path]) {
          walkDir(child.path, depth + 1);
        }
      }
    };

    if (expandedDirs[''] !== false) {
      walkDir('', 1);
    }
    return rows;
  }, [allEntries, search, expandedDirs]);

  const countLabel =
    totalCount === 0 ? 'No files' : totalCount === 1 ? '1 file' : `${totalCount} files`;

  const breadcrumbSegments = useMemo(() => {
    if (!selectedPath) return [];
    const parts = selectedPath.split('/').filter(Boolean);
    return parts.map((name, idx) => ({
      name,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [selectedPath]);

  const selectedFileKind = resolveDriveFileKind(selectedPath);

  return (
    <>
      {/* ====================================================================
          1. StorageFilesHeader ("Recent files" Bar in Configuration Panel)
          ==================================================================== */}
      <div className="ag-spec-region-bar">
        <span className="ag-spec-region-bar__title">Recent files</span>
        <div className="ag-spec-region-bar__trailing">
          {summaryFetching && <RefreshSpinIcon size={11} spinning />}
          {!summaryLoading && !summaryError && (
            <span className="ag-spec-region-bar__meta" title="Total files">
              {countLabel}
            </span>
          )}
          <button
            type="button"
            className={`ag-drive-pane-toggle ${explorerOpen ? 'is-open' : ''}`}
            onClick={() => (explorerOpen ? setExplorerOpen(false) : openExplorerAt(''))}
            title={explorerOpen ? 'Hide files' : 'Show files'}
            aria-label={explorerOpen ? 'Hide files pane' : 'Show files pane'}
            aria-pressed={explorerOpen}
          >
            {explorerOpen ? <FolderOpenIcon size={14} /> : <FolderIcon size={14} />}
          </button>
        </div>
      </div>

      {/* ====================================================================
          2. StorageSection ("Recent files" Body in Configuration Panel)
          ==================================================================== */}
      <div
        className={`ag-spec-region-body ag-spec-region-body--files ${
          stageDropActive ? 'is-drop-active' : ''
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          setStageDropActive(true);
        }}
        onDragLeave={() => setStageDropActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setStageDropActive(false);
          if (e.dataTransfer?.files?.length) {
            openExplorerAt('');
            handleUploadFileList(e.dataTransfer.files, '');
          }
        }}
      >
        {summaryLoading ? (
          <div className="ag-drive-skeleton-list" aria-busy="true">
            {SKELETON_NAME_WIDTHS.map((width, idx) => (
              <div key={idx} className="ag-drive-skeleton-row">
                <span className="ag-drive-skeleton-icon" />
                <span className="ag-drive-skeleton-bar" style={{ width }} />
                <span className="ag-drive-skeleton-time" />
              </div>
            ))}
          </div>
        ) : summaryError ? (
          <div className="ag-drive-state-line">
            <span>Couldn&rsquo;t reach the file store. </span>
            <button
              type="button"
              className="ag-drive-retry-inline"
              onClick={() => fetchSummary(true)}
            >
              <RefreshSpinIcon size={12} spinning={summaryFetching} />
              <span>{summaryFetching ? 'Loading…' : 'Try again'}</span>
            </button>
          </div>
        ) : recents.length === 0 ? (
          <span className="ag-drive-state-line">
            No files yet — the agent gets its working folder on the first run.
          </span>
        ) : (
          recents.map((file) => {
            const baseName = file.path.split('/').pop() || file.path;
            return (
              <button
                key={file.path}
                type="button"
                className="ag-spec-file-row"
                title={file.path}
                onClick={() => openExplorerAt(file.path)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setContextMenu({ x: e.clientX, y: e.clientY, item: file });
                }}
              >
                <DriveTypeMark path={file.path} isFolder={file.is_folder} size="sm" />
                <span className="ag-spec-file-row__name">{baseName}</span>
                {file.origin === 'agent' && (
                  <span className="ag-drive-origin-tag">agent</span>
                )}
                <span className="ag-spec-file-row__time">
                  {formatRelativeTime(file.mtime)}
                </span>
              </button>
            );
          })
        )}
      </div>

      {/* ====================================================================
          3. Full Agenta DriveExplorer Drawer / Docked Pane
          ==================================================================== */}
      {explorerOpen && (
        <div
          className="ag-drive-overlay"
          onClick={() => {
            setShowFilterMenu(false);
            setShowMoreMenu(false);
          }}
        >
          <div
            className={`ag-drive-explorer ${explorerExpanded ? 'is-expanded' : ''}`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Row 1: DriveHeader (Back/Forward · Breadcrumb · Filters · Tree Toggle · Expand · Close) */}
            <div className="ag-drive-header">
              <div className="ag-drive-header__left">
                <button
                  type="button"
                  className="ag-drive-icon-btn"
                  disabled={!canGoBack}
                  onClick={goBack}
                  title="Back"
                  aria-label="Back"
                >
                  <CaretLeftIcon size={14} />
                </button>
                <button
                  type="button"
                  className="ag-drive-icon-btn"
                  disabled={!canGoForward}
                  onClick={goForward}
                  title="Forward"
                  aria-label="Forward"
                >
                  <CaretRightIcon size={14} />
                </button>

                {/* Clickable Breadcrumb */}
                <nav className="ag-drive-breadcrumb" aria-label="Drive path">
                  <button
                    type="button"
                    className={`ag-drive-breadcrumb__seg ${
                      selectedPath === '' ? 'is-current' : ''
                    }`}
                    onClick={() => selectPath('')}
                  >
                    <FolderIcon size={13} filled />
                    <span>All files</span>
                  </button>
                  {breadcrumbSegments.map((seg, idx) => {
                    const isLast = idx === breadcrumbSegments.length - 1;
                    return (
                      <span key={seg.path} className="ag-drive-breadcrumb__item">
                        <span className="ag-drive-breadcrumb__sep">/</span>
                        <button
                          type="button"
                          className={`ag-drive-breadcrumb__seg ${isLast ? 'is-current' : ''}`}
                          onClick={() => selectPath(seg.path)}
                        >
                          <span>{seg.name}</span>
                        </button>
                      </span>
                    );
                  })}
                </nav>
              </div>

              <div className="ag-drive-header__right">
                {/* View Filters Popover (Hidden & Gitignored toggles) */}
                <div className="ag-drive-menu-wrap">
                  <button
                    type="button"
                    className={`ag-drive-icon-btn ${
                      showHidden || showGitignored ? 'is-active' : ''
                    }`}
                    onClick={() => {
                      setShowFilterMenu((v) => !v);
                      setShowMoreMenu(false);
                    }}
                    title="View options"
                    aria-label="View options"
                  >
                    <SlidersIcon size={14} />
                  </button>
                  {showFilterMenu && (
                    <div className="ag-drive-dropdown">
                      <button
                        type="button"
                        className="ag-drive-dropdown__item"
                        onClick={() => setShowHidden((v) => !v)}
                      >
                        <span>Show hidden files (dotfiles)</span>
                        <span className="ag-drive-dropdown__check">
                          {showHidden ? '✓' : ''}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="ag-drive-dropdown__item"
                        onClick={() => setShowGitignored((v) => !v)}
                      >
                        <span>Show git-ignored files</span>
                        <span className="ag-drive-dropdown__check">
                          {showGitignored ? '✓' : ''}
                        </span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Toggle Tree Rail */}
                <button
                  type="button"
                  className={`ag-drive-icon-btn ${treeVisible ? 'is-active' : ''}`}
                  onClick={() => setTreeVisible((v) => !v)}
                  title={treeVisible ? 'Hide file tree' : 'Show file tree'}
                  aria-label="Toggle file tree"
                >
                  <SidebarRailIcon size={14} />
                </button>

                {/* Expand / Restore Drawer Width */}
                <button
                  type="button"
                  className="ag-drive-icon-btn"
                  onClick={() => setExplorerExpanded((v) => !v)}
                  title={explorerExpanded ? 'Restore size' : 'Expand files explorer'}
                  aria-label={explorerExpanded ? 'Restore size' : 'Expand files explorer'}
                >
                  {explorerExpanded ? <ArrowsInIcon size={14} /> : <ArrowsOutIcon size={14} />}
                </button>

                {/* Close Explorer */}
                <button
                  type="button"
                  className="ag-drive-icon-btn"
                  onClick={() => setExplorerOpen(false)}
                  title="Close files"
                  aria-label="Close files"
                >
                  ×
                </button>
              </div>
            </div>

            {/* Hidden File Input for Uploads */}
            <input
              ref={uploadInputRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files?.length) {
                  handleUploadFileList(e.target.files, currentFolder);
                }
                e.target.value = '';
              }}
            />

            {/* Row 2: Context-Sensitive DriveToolbar */}
            <div className="ag-drive-toolbar">
              {selectedIsFolder ? (
                <>
                  <div className="ag-drive-toolbar__left">
                    {/* Grid / List View Switcher */}
                    <div className="ag-drive-pill-tabs" role="tablist" aria-label="View mode">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === 'grid'}
                        className={`ag-drive-pill-tab ${viewMode === 'grid' ? 'is-active' : ''}`}
                        onClick={() => setViewMode('grid')}
                        title="Grid view"
                      >
                        <GridViewIcon size={13} />
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === 'list'}
                        className={`ag-drive-pill-tab ${viewMode === 'list' ? 'is-active' : ''}`}
                        onClick={() => setViewMode('list')}
                        title="List view"
                      >
                        <ListViewIcon size={13} />
                      </button>
                    </div>

                    {/* Sort Selector */}
                    <div className="ag-drive-sort-select-wrap">
                      <PermissionPolicySelect
                        value={sortBy}
                        size="sm"
                        ariaLabel="Sort files"
                        options={[
                          { value: 'name', title: 'Sort: Name' },
                          { value: 'modified', title: 'Sort: Modified' },
                          { value: 'size', title: 'Sort: Size' },
                        ]}
                        onChange={(val) => setSortBy(val)}
                      />
                    </div>
                  </div>

                  <div className="ag-drive-toolbar__right">
                    <button
                      type="button"
                      className="ag-drive-toolbar-btn"
                      onClick={() =>
                        setNameEdit({
                          mode: 'new-folder',
                          parentFolder: selectedPath,
                          draftName: 'New folder',
                        })
                      }
                    >
                      <FolderPlusIcon size={13} />
                      <span>New folder</span>
                    </button>
                    <button
                      type="button"
                      className="ag-drive-toolbar-btn"
                      onClick={() =>
                        setNameEdit({
                          mode: 'new-file',
                          parentFolder: selectedPath,
                          draftName: 'UNTITLED.md',
                        })
                      }
                    >
                      <FilePlusIcon size={13} />
                      <span>New file</span>
                    </button>
                    <button
                      type="button"
                      className="ag-drive-toolbar-btn"
                      onClick={() => uploadInputRef.current?.click()}
                    >
                      <UploadIcon size={13} />
                      <span>Upload</span>
                    </button>
                    <button
                      type="button"
                      className="ag-drive-toolbar-btn"
                      onClick={() => handleDownloadPath(selectedPath)}
                      title="Download folder archive"
                    >
                      <DownloadIcon size={13} />
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="ag-drive-toolbar__left">
                    <DriveTypeMark path={selectedPath} size="sm" />
                    <span className="ag-drive-toolbar__filename">
                      {selectedPath.split('/').pop()}
                    </span>

                    {selectedFileKind === 'markdown' && (
                      <div className="ag-drive-pill-tabs" role="tablist">
                        <button
                          type="button"
                          className={`ag-drive-pill-tab ag-drive-pill-tab--text ${
                            editorMode === 'preview' ? 'is-active' : ''
                          }`}
                          onClick={() => setEditorMode('preview')}
                        >
                          Preview
                        </button>
                        <button
                          type="button"
                          className={`ag-drive-pill-tab ag-drive-pill-tab--text ${
                            editorMode === 'edit' ? 'is-active' : ''
                          }`}
                          onClick={() => setEditorMode('edit')}
                        >
                          Edit
                        </button>
                      </div>
                    )}

                    {selectedFileKind === 'html' && (
                      <div className="ag-drive-pill-tabs" role="tablist">
                        <button
                          type="button"
                          className={`ag-drive-pill-tab ag-drive-pill-tab--text ${
                            htmlViewMode === 'app' ? 'is-active' : ''
                          }`}
                          onClick={() => setHtmlViewMode('app')}
                        >
                          App
                        </button>
                        <button
                          type="button"
                          className={`ag-drive-pill-tab ag-drive-pill-tab--text ${
                            htmlViewMode === 'code' ? 'is-active' : ''
                          }`}
                          onClick={() => setHtmlViewMode('code')}
                        >
                          Code
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="ag-drive-toolbar__right">
                    {saveStatus === 'saving' && (
                      <span className="ag-drive-save-status">Saving…</span>
                    )}
                    {saveStatus === 'saved' && (
                      <span className="ag-drive-save-status ag-drive-save-status--ok">
                        Saved
                      </span>
                    )}
                    {saveStatus === 'pending' && (
                      <button
                        type="button"
                        className="ag-drive-toolbar-btn ag-drive-toolbar-btn--primary"
                        onClick={() => handleSaveFile(editorDraft)}
                      >
                        Save changes
                      </button>
                    )}

                    <button
                      type="button"
                      className={`ag-drive-toolbar-btn ${detailsOpen ? 'is-active' : ''}`}
                      onClick={() => setDetailsOpen((v) => !v)}
                    >
                      Details
                    </button>
                    <button
                      type="button"
                      className="ag-drive-toolbar-btn"
                      onClick={() => handleCopyPath(selectedPath)}
                      title="Copy path"
                    >
                      <CopyIcon size={13} />
                    </button>
                    <button
                      type="button"
                      className="ag-drive-toolbar-btn"
                      onClick={() =>
                        setNameEdit({
                          mode: 'rename',
                          targetPath: selectedPath,
                          draftName: selectedPath.split('/').pop() || '',
                        })
                      }
                      title="Rename file"
                    >
                      <PencilIcon size={13} />
                    </button>
                    <button
                      type="button"
                      className="ag-drive-toolbar-btn"
                      onClick={() => handleDownloadPath(selectedPath)}
                      title="Download file"
                    >
                      <DownloadIcon size={13} />
                    </button>
                    <button
                      type="button"
                      className="ag-drive-toolbar-btn ag-drive-toolbar-btn--danger"
                      onClick={() => handleDeletePath(selectedPath)}
                      title="Delete file"
                    >
                      <TrashIcon size={13} />
                    </button>
                  </div>
                </>
              )}
            </div>

            {/* Inline Create / Rename Bar when active */}
            {nameEdit && (
              <form className="ag-drive-name-bar" onSubmit={handleCommitNameEdit}>
                <span className="ag-drive-name-bar__label">
                  {nameEdit.mode === 'new-folder'
                    ? 'New folder name:'
                    : nameEdit.mode === 'new-file'
                    ? 'New file name:'
                    : 'Rename to:'}
                </span>
                <input
                  type="text"
                  className="ag-drive-name-bar__input"
                  value={nameEdit.draftName}
                  onChange={(e) =>
                    setNameEdit((prev) => ({ ...prev, draftName: e.target.value }))
                  }
                  autoFocus
                />
                <button type="submit" className="ag-drive-toolbar-btn ag-drive-toolbar-btn--primary">
                  Save
                </button>
                <button
                  type="button"
                  className="ag-drive-toolbar-btn"
                  onClick={() => setNameEdit(null)}
                >
                  Cancel
                </button>
              </form>
            )}

            {/* Split Explorer Body: Tree Rail + Content Area */}
            <div className="ag-drive-body">
              {treeVisible && (
                <aside className="ag-drive-tree-rail" aria-label="File tree">
                  <div className="ag-drive-tree-search">
                    <SearchSmallIcon size={12} />
                    <input
                      type="text"
                      className="ag-drive-tree-search__input"
                      placeholder="Search files"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                    {search && (
                      <button
                        type="button"
                        className="ag-drive-tree-search__clear"
                        onClick={() => setSearch('')}
                      >
                        ×
                      </button>
                    )}
                  </div>

                  <div className="ag-drive-tree-list">
                    <button
                      type="button"
                      className={`ag-drive-tree-row ${selectedPath === '' ? 'is-selected' : ''}`}
                      onClick={() => selectPath('')}
                    >
                      <span
                        className="ag-drive-tree-row__caret"
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedDirs((p) => ({ ...p, '': p[''] === false }));
                        }}
                      >
                        <CaretDownIcon size={11} />
                      </span>
                      <FolderIcon size={14} filled />
                      <span className="ag-drive-tree-row__name">All files</span>
                    </button>

                    {flatTreeRows.map((node) => {
                      const isSelected = selectedPath === node.path;
                      const isExpanded = Boolean(expandedDirs[node.path]);
                      return (
                        <button
                          key={node.path}
                          type="button"
                          className={`ag-drive-tree-row ${isSelected ? 'is-selected' : ''}`}
                          style={{ paddingLeft: `${node.depth * 14 + 8}px` }}
                          onClick={() => {
                            if (node.is_folder) {
                              setExpandedDirs((p) => ({ ...p, [node.path]: true }));
                            }
                            selectPath(node.path);
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setContextMenu({ x: e.clientX, y: e.clientY, item: node });
                          }}
                        >
                          {node.is_folder ? (
                            <span
                              className={`ag-drive-tree-row__caret ${
                                !isExpanded ? 'is-collapsed' : ''
                              }`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedDirs((p) => ({
                                  ...p,
                                  [node.path]: !p[node.path],
                                }));
                              }}
                            >
                              <CaretDownIcon size={11} />
                            </span>
                          ) : (
                            <span className="ag-drive-tree-row__spacer" />
                          )}
                          <DriveTypeMark
                            path={node.path}
                            isFolder={node.is_folder}
                            size="sm"
                          />
                          <span className="ag-drive-tree-row__name">{node.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </aside>
              )}

              {/* Content Pane: FolderView (Grid / List) or File Preview / Editor */}
              <div
                className="ag-drive-content"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (e.dataTransfer?.files?.length) {
                    handleUploadFileList(e.dataTransfer.files, currentFolder);
                  }
                }}
              >
                {selectedIsFolder ? (
                  treeLoading && visibleFolderNodes.length === 0 ? (
                    <div className="ag-drive-empty-pane">Loading files…</div>
                  ) : visibleFolderNodes.length === 0 ? (
                    <div className="ag-drive-empty-pane">
                      <FolderIcon size={28} />
                      <span>Empty folder — drop files here or click New file.</span>
                    </div>
                  ) : viewMode === 'grid' ? (
                    <div className="ag-drive-grid">
                      {visibleFolderNodes.map((node) => (
                        <button
                          key={node.path}
                          type="button"
                          className="ag-drive-tile"
                          onClick={() => selectPath(node.path)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setContextMenu({ x: e.clientX, y: e.clientY, item: node });
                          }}
                        >
                          <div className="ag-drive-tile__preview">
                            <DriveTypeMark
                              path={node.path}
                              isFolder={node.is_folder}
                              size="lg"
                            />
                          </div>
                          <div className="ag-drive-tile__footer">
                            <span className="ag-drive-tile__name">{node.name}</span>
                            <span className="ag-drive-tile__meta">
                              {node.is_folder
                                ? `${node.item_count ?? 0} ${
                                    node.item_count === 1 ? 'item' : 'items'
                                  }`
                                : `${formatHumanSize(node.size)} · ${formatRelativeTime(
                                    node.mtime
                                  )}`}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="ag-drive-table">
                      <div className="ag-drive-table__head">
                        <span>Name</span>
                        <span>Origin</span>
                        <span>Size</span>
                        <span>Modified</span>
                      </div>
                      {visibleFolderNodes.map((node) => (
                        <button
                          key={node.path}
                          type="button"
                          className="ag-drive-table__row"
                          onClick={() => selectPath(node.path)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setContextMenu({ x: e.clientX, y: e.clientY, item: node });
                          }}
                        >
                          <span className="ag-drive-table__name-cell">
                            <DriveTypeMark
                              path={node.path}
                              isFolder={node.is_folder}
                              size="sm"
                            />
                            <span className="ag-drive-table__name">{node.name}</span>
                          </span>
                          <span>
                            <span className="ag-drive-origin-tag">{node.origin}</span>
                          </span>
                          <span className="ag-drive-table__meta">
                            {node.is_folder
                              ? `${node.item_count ?? 0} items`
                              : formatHumanSize(node.size)}
                          </span>
                          <span className="ag-drive-table__meta">
                            {formatRelativeTime(node.mtime)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )
                ) : fileLoading ? (
                  <div className="ag-drive-empty-pane">Loading file…</div>
                ) : (
                  <div className="ag-drive-file-view">
                    {/* Expandable File Metadata Strip */}
                    {detailsOpen && activeFileData && (
                      <div className="ag-drive-file-meta-bar">
                        <div>
                          <strong>Path:</strong> <code>{selectedPath}</code>
                        </div>
                        <div>
                          <strong>Size:</strong> {formatHumanSize(activeFileData.size)}
                        </div>
                        <div>
                          <strong>Modified:</strong> {formatRelativeTime(activeFileData.mtime)}
                        </div>
                        <div>
                          <strong>MIME:</strong> {activeFileData.mimeType}
                        </div>
                      </div>
                    )}

                    {/* Type-Dispatched Content Body */}
                    {selectedFileKind === 'image' && activeMediaObjectUrl ? (
                      <div className="ag-drive-media-box">
                        <img
                          src={activeMediaObjectUrl}
                          alt={selectedPath}
                          className="ag-drive-media-img"
                        />
                      </div>
                    ) : selectedFileKind === 'video' && activeMediaObjectUrl ? (
                      <div className="ag-drive-media-box">
                        <video
                          key={activeMediaObjectUrl}
                          src={activeMediaObjectUrl}
                          controls
                          playsInline
                          preload="metadata"
                          style={{
                            maxWidth: '100%',
                            maxHeight: '68vh',
                            borderRadius: 10,
                            background: '#000',
                          }}
                        />
                      </div>
                    ) : selectedFileKind === 'pdf' && activeMediaObjectUrl ? (
                      <iframe
                        key={activeMediaObjectUrl}
                        title={selectedPath}
                        src={activeMediaObjectUrl}
                        className="ag-drive-html-frame"
                      />
                    ) : selectedFileKind === 'audio' && activeMediaObjectUrl ? (
                      <div className="ag-drive-media-box">
                        <audio key={activeMediaObjectUrl} src={activeMediaObjectUrl} controls />
                      </div>
                    ) : selectedFileKind === 'csv' ? (
                      <div className="ag-drive-csv-wrap">
                        <table className="ag-drive-csv-table">
                          <tbody>
                            {parseCsv(editorDraft).map((r, rIdx) => (
                              <tr key={rIdx}>
                                {r.map((cell, cIdx) =>
                                  rIdx === 0 ? (
                                    <th key={cIdx}>{cell}</th>
                                  ) : (
                                    <td key={cIdx}>{cell}</td>
                                  )
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : selectedFileKind === 'html' && htmlViewMode === 'app' ? (
                      <iframe
                        title={selectedPath}
                        srcDoc={editorDraft}
                        sandbox="allow-scripts"
                        className="ag-drive-html-frame"
                      />
                    ) : selectedFileKind === 'markdown' && editorMode === 'preview' ? (
                      <div className="ag-drive-markdown-preview">
                        <MarkdownRenderer
                          content={editorDraft}
                          onOpenFile={(targetPath) => selectPath(targetPath)}
                        />
                      </div>
                    ) : (
                      <textarea
                        className="ag-drive-code-editor"
                        value={editorDraft}
                        onChange={(e) => {
                          setEditorDraft(e.target.value);
                          setSaveStatus('pending');
                        }}
                        spellCheck={false}
                      />
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          4. DriveItemContextMenu (Right-Click Menu for Any File / Folder)
          ==================================================================== */}
      {contextMenu && contextMenu.item && (
        <div
          className="ag-drive-context-menu"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="ag-drive-context-menu__item"
            onClick={() => {
              openExplorerAt(contextMenu.item.path);
              setContextMenu(null);
            }}
          >
            <FolderOpenIcon size={13} />
            <span>{contextMenu.item.is_folder ? 'Open folder' : 'Open file'}</span>
          </button>
          <button
            type="button"
            className="ag-drive-context-menu__item"
            onClick={() => {
              handleCopyPath(contextMenu.item.path);
              setContextMenu(null);
            }}
          >
            <CopyIcon size={13} />
            <span>Copy path</span>
          </button>
          <button
            type="button"
            className="ag-drive-context-menu__item"
            onClick={() => {
              handleDownloadPath(contextMenu.item.path);
              setContextMenu(null);
            }}
          >
            <DownloadIcon size={13} />
            <span>{contextMenu.item.is_folder ? 'Download archive' : 'Download'}</span>
          </button>
          <div className="ag-drive-context-menu__sep" />
          <button
            type="button"
            className="ag-drive-context-menu__item"
            onClick={() => {
              const p = contextMenu.item.path;
              setContextMenu(null);
              openExplorerAt(p);
              setNameEdit({
                mode: 'rename',
                targetPath: p,
                draftName: p.split('/').pop() || '',
              });
            }}
          >
            <PencilIcon size={13} />
            <span>Rename</span>
          </button>
          <button
            type="button"
            className="ag-drive-context-menu__item ag-drive-context-menu__item--danger"
            onClick={() => {
              const p = contextMenu.item.path;
              setContextMenu(null);
              handleDeletePath(p);
            }}
          >
            <TrashIcon size={13} />
            <span>Delete</span>
          </button>
        </div>
      )}

      {/* Toast Feedback */}
      {toastMessage && <div className="ag-drive-toast">{toastMessage}</div>}
    </>
  );
}
