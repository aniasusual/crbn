import { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import MarkdownRenderer from '../MarkdownRenderer';

/* ==========================================================================
   Agenta Instructions Implementation (InstructionsFileRow + InstructionsDrawer
   + MarkdownEditor + MarkdownToolbar + Drag-and-Drop + Suggestions Rail)
   ========================================================================== */

const FileTextIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216Zm-32-80a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,136Zm0,32a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,168Z" />
  </svg>
);

const CaretRightIcon = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

const CaretDownIcon = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const LightbulbIcon = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 256 256" fill="currentColor">
    <path d="M176,232a8,8,0,0,1-8,8H88a8,8,0,0,1,0-16h80A8,8,0,0,1,176,232Zm40-128a87.55,87.55,0,0,1-33.64,69.21A16.24,16.24,0,0,0,176,186v6a16,16,0,0,1-16,16H96a16,16,0,0,1-16-16v-6a16,16,0,0,0-6.23-12.66A87.59,87.59,0,0,1,40,104.49C39.74,56.83,78.26,17.14,125.88,16A88,88,0,0,1,216,104Zm-16,0a72,72,0,0,0-73.74-72c-39,.92-70.47,33.39-70.26,72.39a71.65,71.65,0,0,0,27.64,56.3A32,32,0,0,1,96,186v6h64v-6a32.15,32.15,0,0,1,12.47-25.35A71.65,71.65,0,0,0,200,104Z" />
  </svg>
);

const RevertIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 7v6h6" />
    <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
  </svg>
);

const EyePreviewIcon = ({ size = 14 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const CopyMiniIcon = ({ copied = false, size = 13.5 }) =>
  copied ? (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  ) : (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );

// Exact SUGGESTIONS from Agenta's InstructionsDrawer.tsx
export const INSTRUCTION_SUGGESTIONS = [
  {
    label: 'Output format',
    snippet:
      '\n\n## Output format\nRespond with a short, direct answer in plain text.\n- Lead with the answer, then a one-line reason.\n- Use bullet points for steps or lists.\n',
  },
  {
    label: 'Tone & style',
    snippet:
      "\n\n## Tone & style\nWrite in a warm, professional voice.\n- Keep it concise and free of jargon.\n- Mirror the user's language and level of formality.\n",
  },
  {
    label: 'Guardrails',
    snippet:
      "\n\n## Guardrails\nStay within the agent's scope.\n- Never share internal data or credentials.\n- Don't give legal, medical, or financial advice.\n- If a request is unclear, ask one clarifying question.\n",
  },
];

const BLOCK_TYPES = [
  { key: 'paragraph', label: 'Normal text', prefix: '' },
  { key: 'h1', label: 'Heading 1', prefix: '# ' },
  { key: 'h2', label: 'Heading 2', prefix: '## ' },
  { key: 'h3', label: 'Heading 3', prefix: '### ' },
  { key: 'quote', label: 'Quote', prefix: '> ' },
  { key: 'code', label: 'Code block', prefix: '```\n', suffix: '\n```' },
];

/**
 * Exact port of Agenta's `mdPreview` from `itemDescriptors.tsx:391-402`.
 * Strips Markdown syntax to a short single-line preview for an instructions file row.
 */
export function mdPreview(md) {
  return (md ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

/**
 * Exact port of Agenta's `describeInstruction` from `itemDescriptors.tsx:405-415`.
 */
export function describeInstruction(filename, content) {
  return {
    name: filename,
    description: mdPreview(content) || 'Empty file',
    mono: 'md',
    color: '#0f766e',
    typeLabel: 'instructions',
    subtitle: 'Markdown instructions for the agent',
  };
}

const isMarkdownDropFile = (file) =>
  /\.(md|markdown|mdx|txt)$/i.test(file.name) ||
  file.type.startsWith('text/') ||
  file.type === 'application/json' ||
  file.type === '';

/**
 * 6x6 Table Size Picker from Agenta's `MarkdownToolbar.tsx:102-139`
 */
function TableSizePicker({ onPick }) {
  const MAX = 6;
  const [hover, setHover] = useState({ rows: 0, cols: 0 });
  return (
    <div className="ag-inst-table-picker" onMouseLeave={() => setHover({ rows: 0, cols: 0 })}>
      <div className="ag-inst-table-picker__grid">
        {Array.from({ length: MAX * MAX }, (_, i) => {
          const r = Math.floor(i / MAX) + 1;
          const c = (i % MAX) + 1;
          const on = r <= hover.rows && c <= hover.cols;
          return (
            <button
              key={i}
              type="button"
              aria-label={`${r} by ${c}`}
              className={`ag-inst-table-picker__cell ${on ? 'is-on' : ''}`}
              onMouseEnter={() => setHover({ rows: r, cols: c })}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onPick(r, c)}
            />
          );
        })}
      </div>
      <span className="ag-inst-table-picker__label">
        {hover.rows > 0 ? `${hover.rows} × ${hover.cols}` : 'Insert table'}
      </span>
    </div>
  );
}

/**
 * InstructionsFileRow — exact port of Agenta's `ItemRow.tsx:320-377`.
 */
export function InstructionsFileRow({
  filename = 'AGENTS.md',
  content = '',
  onOpen,
  isEdited = false,
  onRevert,
}) {
  const descriptor = useMemo(
    () => describeInstruction(filename, content),
    [filename, content]
  );
  const wordCount = useMemo(
    () => content.trim().split(/\s+/).filter(Boolean).length,
    [content]
  );
  const meta =
    wordCount > 0 ? `${wordCount} word${wordCount === 1 ? '' : 's'}` : 'empty';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      className={`ag-spec-instructions-card ${
        isEdited ? 'ag-spec-instructions-card--edited' : ''
      }`}
    >
      <span
        className="ag-spec-instructions-card__avatar"
        style={{ backgroundColor: descriptor.color }}
      >
        <FileTextIcon size={14} />
      </span>
      <div className="ag-spec-instructions-card__main">
        <div className="ag-spec-instructions-card__top">
          <span className="ag-spec-instructions-card__filename">{descriptor.name}</span>
          <span className="ag-spec-instructions-card__meta">{meta}</span>
          {isEdited && (
            <span
              className="ag-spec-instructions-card__status-tag"
              title="Edited — custom instructions active"
            >
              Edited
            </span>
          )}
        </div>
        <div className="ag-spec-instructions-card__preview">
          {descriptor.description}
        </div>
      </div>
      <div className="ag-spec-instructions-card__trailing">
        {isEdited && typeof onRevert === 'function' && (
          <button
            type="button"
            className="ag-spec-instructions-card__revert-btn"
            title="Revert to baseline instructions"
            aria-label="Revert instructions"
            onClick={(e) => {
              e.stopPropagation();
              onRevert();
            }}
          >
            <RevertIcon size={12} />
          </button>
        )}
        <span className="ag-spec-instructions-card__chevron">
          <CaretRightIcon size={15} />
        </span>
      </div>
    </div>
  );
}

/**
 * InstructionsDrawer — exact port of Agenta's `InstructionsDrawer.tsx` + `MarkdownEditor.tsx` + `MarkdownToolbar.tsx`
 */
export function InstructionsDrawer({
  open,
  filename = 'AGENTS.md',
  value = '',
  fullBuiltPrompt = null,
  onChange,
  onCancel,
  onSave,
  disabled = false,
  dirty = false,
}) {
  // In Agenta's InstructionsDrawer, defaultView="source", with top-right toggle switching "Source" <-> "Rich text"
  const [viewMode, setViewMode] = useState('source'); // 'source' | 'rendered'
  const [previewBuilt, setPreviewBuilt] = useState(false);
  const [copiedBuilt, setCopiedBuilt] = useState(false);
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const [currentBlockLabel, setCurrentBlockLabel] = useState('Normal text');
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkUrlDraft, setLinkUrlDraft] = useState('');
  const [tablePopoverOpen, setTablePopoverOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const textareaRef = useRef(null);

  useEffect(() => {
    if (open) {
      setPreviewBuilt(false);
      setCopiedBuilt(false);
      setBlockMenuOpen(false);
      setLinkPopoverOpen(false);
      setTablePopoverOpen(false);
      setTimeout(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(0, 0);
          textareaRef.current.scrollTop = 0;
        }
      }, 30);
    }
  }, [open]);

  const appendSnippet = useCallback(
    (snippet) => {
      onChange(`${value}${snippet}`);
    },
    [value, onChange]
  );

  // Apply markdown formatting around current selection in textarea
  const applyWrapFormat = useCallback(
    (prefix, suffix = prefix, placeholder = 'text') => {
      if (disabled) return;
      const el = textareaRef.current;
      if (!el || viewMode === 'rendered') {
        onChange(`${value}${prefix}${placeholder}${suffix}`);
        return;
      }
      const start = el.selectionStart ?? value.length;
      const end = el.selectionEnd ?? value.length;
      const selected = value.slice(start, end) || placeholder;
      const next = `${value.slice(0, start)}${prefix}${selected}${suffix}${value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
      });
    },
    [disabled, viewMode, value, onChange]
  );

  const applyLinePrefix = useCallback(
    (prefix, suffix = '') => {
      if (disabled) return;
      const el = textareaRef.current;
      if (!el || viewMode === 'rendered') {
        onChange(`${value}\n${prefix}Section${suffix}`);
        return;
      }
      const start = el.selectionStart ?? value.length;
      const end = el.selectionEnd ?? value.length;
      const selected = value.slice(start, end) || 'Heading';
      const prefixNewline = start > 0 && value[start - 1] !== '\n' ? '\n' : '';
      const inserted = `${prefixNewline}${prefix}${selected}${suffix}`;
      const next = `${value.slice(0, start)}${inserted}${value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => {
        el.focus();
      });
    },
    [disabled, viewMode, value, onChange]
  );

  const handleInsertTable = useCallback(
    (rows, cols) => {
      const headers = Array.from({ length: cols }, (_, c) => `Header ${c + 1}`).join(' | ');
      const divider = Array.from({ length: cols }, () => '---').join(' | ');
      const bodyRows = Array.from({ length: Math.max(1, rows - 1) }, () =>
        Array.from({ length: cols }, () => 'Cell').join(' | ')
      ).join('\n| ');
      const tableMd = `\n\n| ${headers} |\n| ${divider} |\n| ${bodyRows} |\n`;
      onChange(`${value}${tableMd}`);
      setTablePopoverOpen(false);
    },
    [value, onChange]
  );

  const handleInsertLink = useCallback(
    (e) => {
      e.preventDefault();
      const cleanUrl = linkUrlDraft.trim();
      if (!cleanUrl) return;
      applyWrapFormat('[', `](${cleanUrl})`, 'link text');
      setLinkUrlDraft('');
      setLinkPopoverOpen(false);
    },
    [linkUrlDraft, applyWrapFormat]
  );

  // Drag-and-drop .md / .txt replacement (from Agenta's MarkdownEditor.tsx:289-317)
  const handleDragOver = useCallback(
    (e) => {
      if (disabled) return;
      if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      setDragOver(true);
    },
    [disabled]
  );

  const handleDragLeave = useCallback((e) => {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setDragOver(false);
  }, []);

  const handleDrop = useCallback(
    (e) => {
      if (disabled) return;
      if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);
      const file = Array.from(e.dataTransfer.files || []).find(isMarkdownDropFile);
      if (!file) return;
      file.text().then((textContent) => {
        onChange(textContent);
      });
    },
    [disabled, onChange]
  );

  const hasBuiltPreview =
    filename === 'AGENTS.md' &&
    typeof fullBuiltPrompt === 'string' &&
    fullBuiltPrompt.trim().length > 0;
  const isReadOnlyBuiltView = previewBuilt && hasBuiltPreview;
  const effectiveDisabled = disabled || isReadOnlyBuiltView;
  const displayedContent = isReadOnlyBuiltView ? fullBuiltPrompt : value;
  const builtWordCount = useMemo(
    () =>
      hasBuiltPreview
        ? fullBuiltPrompt.trim().split(/\s+/).filter(Boolean).length
        : 0,
    [hasBuiltPreview, fullBuiltPrompt]
  );

  const handleCopyBuilt = useCallback(() => {
    if (!hasBuiltPreview) return;
    navigator.clipboard?.writeText(fullBuiltPrompt).then(() => {
      setCopiedBuilt(true);
      setTimeout(() => setCopiedBuilt(false), 1800);
    }).catch(() => {});
  }, [hasBuiltPreview, fullBuiltPrompt]);

  if (!open) return null;

  return (
    <div className="ag-inst-drawer-backdrop" onClick={onCancel}>
      <aside
        className="ag-inst-drawer"
        aria-label={filename}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <header className="ag-inst-drawer__header">
          <div className="ag-inst-drawer__header-left">
            <span className="ag-inst-drawer__avatar">
              <FileTextIcon size={14} />
            </span>
            <span className="ag-inst-drawer__filename">{filename}</span>
            {isReadOnlyBuiltView ? (
              <span className="ag-inst-drawer__readonly-pill">
                Read-only · Full Built Prompt ({builtWordCount} words · {fullBuiltPrompt.length.toLocaleString()} chars)
              </span>
            ) : (
              dirty && <span className="ag-inst-drawer__dirty-pill">Unsaved changes</span>
            )}
          </div>
          <button
            type="button"
            className="ag-inst-drawer__close-btn"
            onClick={onCancel}
            aria-label="Close instructions drawer"
          >
            ×
          </button>
        </header>

        {/* Drawer 2-Column Body: Left MarkdownEditor + Right Tips & Suggestions Rail */}
        <div className="ag-inst-drawer__body">
          <div
            className="ag-inst-editor-col"
            onDragOverCapture={isReadOnlyBuiltView ? undefined : handleDragOver}
            onDragLeaveCapture={isReadOnlyBuiltView ? undefined : handleDragLeave}
            onDropCapture={isReadOnlyBuiltView ? undefined : handleDrop}
          >
            <div className="ag-inst-editor-box">
              {/* Pinned MarkdownToolbar + Source/Rich text toggle */}
              <div className="ag-inst-toolbar">
                <div className="ag-inst-toolbar__left">
                  {isReadOnlyBuiltView ? (
                    <span className="ag-inst-toolbar__readonly-hint">
                      Final merged prompt sent to this agent (template + live runtime context)
                    </span>
                  ) : (
                    <>
                  {/* Block Type Dropdown */}
                  <div className="ag-inst-toolbar__dropdown-wrap">
                    <button
                      type="button"
                      disabled={effectiveDisabled}
                      className="ag-inst-toolbar__block-btn"
                      onClick={() => setBlockMenuOpen((v) => !v)}
                    >
                      <span>{currentBlockLabel}</span>
                      <CaretDownIcon size={11} />
                    </button>
                    {blockMenuOpen && (
                      <div className="ag-inst-toolbar__menu">
                        {BLOCK_TYPES.map((bt) => (
                          <button
                            key={bt.key}
                            type="button"
                            className="ag-inst-toolbar__menu-item"
                            onClick={() => {
                              setCurrentBlockLabel(bt.label);
                              setBlockMenuOpen(false);
                              if (bt.prefix) {
                                applyLinePrefix(bt.prefix, bt.suffix || '');
                              }
                            }}
                          >
                            {bt.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <span className="ag-inst-toolbar__sep" />

                  <button
                    type="button"
                    disabled={effectiveDisabled}
                    className="ag-inst-toolbar__btn"
                    title="Bold"
                    onClick={() => applyWrapFormat('**', '**', 'bold text')}
                  >
                    <strong>B</strong>
                  </button>
                  <button
                    type="button"
                    disabled={effectiveDisabled}
                    className="ag-inst-toolbar__btn"
                    title="Italic"
                    onClick={() => applyWrapFormat('*', '*', 'italic text')}
                  >
                    <em>I</em>
                  </button>
                  <button
                    type="button"
                    disabled={effectiveDisabled}
                    className="ag-inst-toolbar__btn"
                    title="Strikethrough"
                    onClick={() => applyWrapFormat('~~', '~~', 'strikethrough')}
                  >
                    <span style={{ textDecoration: 'line-through' }}>S</span>
                  </button>
                  <button
                    type="button"
                    disabled={effectiveDisabled}
                    className="ag-inst-toolbar__btn"
                    title="Inline code"
                    onClick={() => applyWrapFormat('`', '`', 'code')}
                  >
                    <code>{'</>'}</code>
                  </button>

                  <span className="ag-inst-toolbar__sep" />

                  <button
                    type="button"
                    disabled={effectiveDisabled}
                    className="ag-inst-toolbar__btn"
                    title="Bulleted list"
                    onClick={() => applyLinePrefix('- ')}
                  >
                    • List
                  </button>
                  <button
                    type="button"
                    disabled={effectiveDisabled}
                    className="ag-inst-toolbar__btn"
                    title="Numbered list"
                    onClick={() => applyLinePrefix('1. ')}
                  >
                    1. List
                  </button>

                  <span className="ag-inst-toolbar__sep" />

                  {/* Link Popover Trigger */}
                  <div className="ag-inst-toolbar__dropdown-wrap">
                    <button
                      type="button"
                      disabled={effectiveDisabled}
                      className="ag-inst-toolbar__btn"
                      title="Insert link"
                      onClick={() => {
                        setTablePopoverOpen(false);
                        setLinkPopoverOpen((v) => !v);
                      }}
                    >
                      Link
                    </button>
                    {linkPopoverOpen && (
                      <form className="ag-inst-toolbar__popover" onSubmit={handleInsertLink}>
                        <input
                          type="url"
                          className="ag-inst-toolbar__popover-input"
                          placeholder="https://example.com"
                          value={linkUrlDraft}
                          onChange={(e) => setLinkUrlDraft(e.target.value)}
                          autoFocus
                        />
                        <button type="submit" className="ag-inst-toolbar__popover-apply">
                          Apply
                        </button>
                      </form>
                    )}
                  </div>

                  {/* Table 6x6 Grid Picker Trigger */}
                  <div className="ag-inst-toolbar__dropdown-wrap">
                    <button
                      type="button"
                      disabled={effectiveDisabled}
                      className="ag-inst-toolbar__btn"
                      title="Insert table"
                      onClick={() => {
                        setLinkPopoverOpen(false);
                        setTablePopoverOpen((v) => !v);
                      }}
                    >
                      Table
                    </button>
                    {tablePopoverOpen && (
                      <div className="ag-inst-toolbar__popover">
                        <TableSizePicker onPick={handleInsertTable} />
                      </div>
                    )}
                  </div>
                    </>
                  )}
                </div>

                <div className="ag-inst-toolbar__right">
                  {hasBuiltPreview && (
                    <>
                      {isReadOnlyBuiltView && (
                        <button
                          type="button"
                          className="ag-inst-toolbar__icon-toggle"
                          onClick={handleCopyBuilt}
                          aria-label={copiedBuilt ? 'Copied full built prompt' : 'Copy full built prompt'}
                          title={copiedBuilt ? 'Copied' : 'Copy full built prompt'}
                        >
                          <CopyMiniIcon copied={copiedBuilt} />
                        </button>
                      )}
                      <button
                        type="button"
                        className={`ag-inst-toolbar__built-toggle ${
                          isReadOnlyBuiltView ? 'is-active' : ''
                        }`}
                        aria-pressed={isReadOnlyBuiltView}
                        aria-label={
                          isReadOnlyBuiltView
                            ? 'Return to editable template'
                            : 'Preview full built prompt'
                        }
                        onClick={() => {
                          setBlockMenuOpen(false);
                          setLinkPopoverOpen(false);
                          setTablePopoverOpen(false);
                          setPreviewBuilt((prev) => !prev);
                        }}
                        title={
                          isReadOnlyBuiltView
                            ? 'Return to editable template'
                            : 'Preview full built prompt (read-only)'
                        }
                      >
                        <EyePreviewIcon />
                      </button>
                    </>
                  )}

                  {/* Source <-> Rich text toggle */}
                  <button
                    type="button"
                    disabled={disabled}
                    className="ag-inst-toolbar__view-toggle"
                    onClick={() =>
                      setViewMode((prev) => (prev === 'source' ? 'rendered' : 'source'))
                    }
                  >
                    {viewMode === 'source' ? 'Rich text' : 'Source'}
                  </button>
                </div>
              </div>

              {/* Editor / Read-Only Built Preview Content Area */}
              {viewMode === 'rendered' ? (
                <div
                  className={`ag-inst-editor-rendered ${
                    isReadOnlyBuiltView ? 'ag-inst-editor-rendered--readonly' : ''
                  }`}
                  onClick={isReadOnlyBuiltView ? undefined : () => setViewMode('source')}
                  title={isReadOnlyBuiltView ? 'Read-only full built prompt' : 'Click to edit source'}
                >
                  <MarkdownRenderer content={displayedContent || '*Empty instructions*'} />
                </div>
              ) : (
                <textarea
                  ref={textareaRef}
                  className={`ag-inst-editor-textarea ${
                    isReadOnlyBuiltView ? 'ag-inst-editor-textarea--readonly' : ''
                  }`}
                  value={displayedContent}
                  readOnly={isReadOnlyBuiltView}
                  disabled={disabled}
                  onChange={isReadOnlyBuiltView ? undefined : (e) => onChange(e.target.value)}
                  placeholder="# Role&#10;&#10;Describe what the agent does and how it should behave…"
                  spellCheck={false}
                />
              )}
            </div>

            {dragOver && (
              <div className="ag-inst-drop-overlay">
                <span className="ag-inst-drop-overlay__badge">
                  Drop a Markdown file to replace the content
                </span>
              </div>
            )}
          </div>

          {/* Right Aid Rail (Exact match to Agenta's InstructionsDrawer.tsx:78-111) */}
          <div className="ag-inst-rail">
            {filename === 'AGENTS.md' && (
              <div className="ag-inst-rail__tips-card">
                <div className="ag-inst-rail__tips-title">
                  <LightbulbIcon size={14} />
                  <span>Writing a good AGENTS.md</span>
                </div>
                <ul className="ag-inst-rail__tips-list">
                  <li>Open with the agent&apos;s role and goal in one or two lines.</li>
                  <li>Keep short, labelled sections (Role, Tools, Guardrails).</li>
                  <li>Be concrete about the output format and hard limits.</li>
                  <li>Prefer imperative instructions over long prose.</li>
                </ul>
              </div>
            )}

            <div className="ag-inst-rail__suggestions">
              <div className="ag-inst-rail__suggestions-title">Suggested</div>
              <div className="ag-inst-rail__suggestions-chips">
                {INSTRUCTION_SUGGESTIONS.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    disabled={effectiveDisabled}
                    className="ag-inst-rail__chip"
                    onClick={() => appendSnippet(s.snippet)}
                  >
                    + {s.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Drawer Footer */}
        <footer className="ag-inst-drawer__footer">
          <button
            type="button"
            className="ag-spec-inline-form__btn"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="ag-spec-inline-form__btn ag-spec-inline-form__btn--primary"
            disabled={disabled || !dirty}
            onClick={onSave}
          >
            Save
          </button>
        </footer>
      </aside>
    </div>
  );
}
