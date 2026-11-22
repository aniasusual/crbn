import { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { findModelInCatalog } from './ReasoningEffortSelector';
import './ComposerAdvancedMenu.css';

const EFFORT_META = {
  off: { short: 'Off', title: 'Off', desc: 'Disable extended thinking' },
  minimal: { short: 'Min', title: 'Minimal', desc: 'Fastest brief reasoning' },
  low: { short: 'Low', title: 'Low', desc: 'Light reasoning' },
  medium: { short: 'Med', title: 'Medium', desc: 'Balanced speed & depth' },
  high: { short: 'High', title: 'High', desc: 'Deep multi-step reasoning' },
  xhigh: { short: 'XHigh', title: 'Extra High', desc: 'Extended deep reasoning' },
  max: { short: 'Max', title: 'Max', desc: 'Maximum model capacity' },
};

function formatEffortMeta(effortKey) {
  const key = String(effortKey || '').toLowerCase();
  if (EFFORT_META[key]) return EFFORT_META[key];
  const label = key ? key.charAt(0).toUpperCase() + key.slice(1) : 'Auto';
  return { short: label, title: label, desc: 'Model reasoning tier' };
}

export default function ComposerAdvancedMenu({
  variant = 'welcome', // 'welcome' | 'chat'
  modelObj = null,
  models = [],
  selectedModel = null,
  selectedEffort = null,
  onSelectEffort,
  mcpCount = 0,
  onOpenMcp,
  pluginsCount = 0,
  onOpenPlugins,
}) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0, placeAbove: false });
  const rootRef = useRef(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  const resolvedModel = useMemo(() => {
    if (selectedModel && Array.isArray(models) && models.length > 0) {
      const exact = findModelInCatalog(models, selectedModel);
      if (exact) return exact;
    }
    if (modelObj && Array.isArray(modelObj.thinking_efforts)) return modelObj;
    return modelObj;
  }, [modelObj, models, selectedModel]);

  const efforts = useMemo(() => {
    if (!resolvedModel?.supports_thinking) return [];
    if (Array.isArray(resolvedModel.thinking_efforts) && resolvedModel.thinking_efforts.length > 0) {
      return resolvedModel.thinking_efforts;
    }
    return [];
  }, [resolvedModel]);

  const activeEffort = useMemo(() => {
    if (efforts.length === 0) return null;
    const cleanSelected = String(selectedEffort || '').trim().toLowerCase();
    if (cleanSelected && efforts.includes(cleanSelected)) {
      return cleanSelected;
    }
    const modelDef = String(resolvedModel?.default_thinking_effort || '').trim().toLowerCase();
    if (modelDef && efforts.includes(modelDef)) {
      return modelDef;
    }
    const nonOff = efforts.filter((e) => e !== 'off');
    return nonOff[Math.floor(nonOff.length / 2)] || efforts[0];
  }, [efforts, selectedEffort, resolvedModel?.default_thinking_effort]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e) => {
      const clickedRoot = rootRef.current && rootRef.current.contains(e.target);
      const clickedMenu = menuRef.current && menuRef.current.contains(e.target);
      if (!clickedRoot && !clickedMenu) {
        setOpen(false);
      }
    };
    const onEsc = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  const currentEffortMeta = activeEffort ? formatEffortMeta(activeEffort) : null;
  const totalExtensions = (mcpCount || 0) + (pluginsCount || 0);

  const handleToggle = (e) => {
    e.stopPropagation();
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const menuWidth = 276;
      const estimatedHeight = efforts.length > 0 ? 210 : 190;
      const spaceBelow = window.innerHeight - rect.bottom;
      const placeAbove = variant !== 'welcome' && spaceBelow < estimatedHeight + 12 && rect.top > estimatedHeight + 16;
      const clampedLeft = Math.max(10, Math.min(rect.left, window.innerWidth - menuWidth - 10));
      setMenuPos({
        top: placeAbove ? rect.top - 8 : rect.bottom + 8,
        left: clampedLeft,
        placeAbove,
      });
    }
    setOpen((prev) => !prev);
  };

  return (
    <div
      className={`crbn-adv-menu crbn-adv-menu--${variant}`}
      ref={rootRef}
    >
      <button
        ref={btnRef}
        type="button"
        className={`crbn-adv-menu__trigger ${open ? 'is-open' : ''}`}
        onClick={handleToggle}
        title="Advanced options: thinking level, MCP & plugins"
        aria-label="Advanced options"
        aria-expanded={open}
      >
        <svg
          className="crbn-adv-menu__trigger-icon"
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <line x1="4" y1="21" x2="4" y2="14" />
          <line x1="4" y1="10" x2="4" y2="3" />
          <line x1="12" y1="21" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12" y2="3" />
          <line x1="20" y1="21" x2="20" y2="16" />
          <line x1="20" y1="12" x2="20" y2="3" />
          <line x1="1" y1="14" x2="7" y2="14" />
          <line x1="9" y1="8" x2="15" y2="8" />
          <line x1="17" y1="16" x2="23" y2="16" />
        </svg>

        <span className="crbn-adv-menu__trigger-label">Options</span>

        {currentEffortMeta && (
          <span className="crbn-adv-menu__trigger-tag">
            {currentEffortMeta.short}
          </span>
        )}

        {totalExtensions > 0 && (
          <span className="crbn-adv-menu__trigger-badge">
            {totalExtensions}
          </span>
        )}

        <svg
          className="crbn-adv-menu__trigger-caret"
          width="9"
          height="9"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            className="crbn-adv-menu__popover"
            style={{
              left: `${menuPos.left}px`,
              top: `${menuPos.top}px`,
              transform: menuPos.placeAbove ? 'translateY(-100%)' : 'none',
            }}
            role="dialog"
            aria-label="Advanced composer options"
          >
            {/* Section 2: Thinking Level */}
            <div className="crbn-adv-menu__section">
              <div className="crbn-adv-menu__section-header">
                <span className="crbn-adv-menu__section-title">Thinking Level</span>
                <span className="crbn-adv-menu__section-hint">
                  {currentEffortMeta ? currentEffortMeta.desc : 'Standard'}
                </span>
              </div>

              {efforts.length > 0 ? (
                <div className="crbn-adv-menu__effort-pills" role="radiogroup" aria-label="Thinking level">
                  {efforts.map((eff) => {
                    const meta = formatEffortMeta(eff);
                    const isSelected = eff === activeEffort;
                    return (
                      <button
                        key={eff}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        className={`crbn-adv-menu__effort-pill ${
                          isSelected ? 'is-selected' : ''
                        }`}
                        onClick={() => onSelectEffort?.(eff)}
                        title={`${meta.title}: ${meta.desc}`}
                      >
                        {meta.short}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="crbn-adv-menu__effort-empty">
                  Fixed reasoning depth for the selected model
                </div>
              )}
            </div>

            <div className="crbn-adv-menu__divider" />

            {/* Section 3: Integrations & Extensions */}
            <div className="crbn-adv-menu__list">
              <button
                type="button"
                className="crbn-adv-menu__row"
                onClick={() => {
                  setOpen(false);
                  onOpenMcp?.();
                }}
              >
                <span className={`crbn-adv-menu__row-icon ${mcpCount > 0 ? 'is-mcp-active' : ''}`}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 22v-5" />
                    <path d="M9 8V2" />
                    <path d="M15 8V2" />
                    <path d="M18 8v5a6 6 0 0 1-12 0V8z" />
                  </svg>
                </span>
                <span className="crbn-adv-menu__row-body">
                  <span className="crbn-adv-menu__row-title">MCP Servers</span>
                  <span className="crbn-adv-menu__row-sub">Connect external tools & context</span>
                </span>
                <span className="crbn-adv-menu__row-right">
                  {mcpCount > 0 && (
                    <span className="crbn-adv-menu__row-badge crbn-adv-menu__row-badge--mcp">
                      {mcpCount}
                    </span>
                  )}
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </span>
              </button>

              <button
                type="button"
                className="crbn-adv-menu__row"
                onClick={() => {
                  setOpen(false);
                  onOpenPlugins?.();
                }}
              >
                <span className={`crbn-adv-menu__row-icon ${pluginsCount > 0 ? 'is-plugin-active' : ''}`}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                    <line x1="7" y1="7" x2="7.01" y2="7" />
                  </svg>
                </span>
                <span className="crbn-adv-menu__row-body">
                  <span className="crbn-adv-menu__row-title">Plugins</span>
                  <span className="crbn-adv-menu__row-sub">Manage workspace skills & extensions</span>
                </span>
                <span className="crbn-adv-menu__row-right">
                  {pluginsCount > 0 && (
                    <span className="crbn-adv-menu__row-badge crbn-adv-menu__row-badge--plugin">
                      {pluginsCount}
                    </span>
                  )}
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </span>
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
