import { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import './ReasoningEffortSelector.css';

const EFFORT_META = {
  off: { short: 'Off', title: 'Off', desc: 'Disable extended thinking' },
  minimal: { short: 'Min', title: 'Minimal', desc: 'Fastest brief reasoning' },
  low: { short: 'Low', title: 'Low', desc: 'Light reasoning' },
  medium: { short: 'Medium', title: 'Medium', desc: 'Balanced speed & depth' },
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

export function findModelInCatalog(models, selectedModel) {
  if (!selectedModel || !Array.isArray(models) || models.length === 0) return null;
  const exactCanonical = models.find(
    (m) => m.canonical_id === selectedModel || `${m.provider}/${m.id}` === selectedModel
  );
  if (exactCanonical) return exactCanonical;
  const authBare = models.find((m) => m.has_auth && m.id === selectedModel);
  if (authBare) return authBare;
  return models.find((m) => m.id === selectedModel) || null;
}

export default function ReasoningEffortSelector({
  modelObj = null,
  models = [],
  selectedModel = null,
  selectedEffort = null,
  onSelectEffort,
  className = '',
}) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0, placeAbove: true });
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

  if (!resolvedModel?.supports_thinking || efforts.length === 0) {
    return null;
  }

  const currentMeta = formatEffortMeta(activeEffort);

  const handleToggle = (e) => {
    e.stopPropagation();
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const estimatedHeight = 40 + efforts.length * 42;
      const placeAbove = rect.top > estimatedHeight + 16;
      const clampedLeft = Math.max(8, Math.min(rect.left, window.innerWidth - 196));
      setMenuPos({
        top: placeAbove ? rect.top - 6 : rect.bottom + 6,
        left: clampedLeft,
        placeAbove,
      });
    }
    setOpen((prev) => !prev);
  };

  return (
    <div className={`crbn-effort ${className}`.trim()} ref={rootRef}>
      <button
        ref={btnRef}
        type="button"
        className={`crbn-effort__pill ${open ? 'is-open' : ''}`}
        onClick={handleToggle}
        title={`Reasoning effort: ${currentMeta.title}`}
        aria-label={`Reasoning effort: ${currentMeta.title}`}
      >
        <span className="crbn-effort__icon">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 2v4" />
            <path d="M12 18v4" />
            <path d="m4.93 4.93 2.83 2.83" />
            <path d="m16.24 16.24 2.83 2.83" />
            <path d="M2 12h4" />
            <path d="M18 12h4" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </span>
        <span>{currentMeta.short}</span>
        <span className="crbn-effort__caret">
          <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            className="crbn-effort__menu"
            style={{
              left: `${menuPos.left}px`,
              top: `${menuPos.top}px`,
              transform: menuPos.placeAbove ? 'translateY(-100%)' : 'none',
            }}
          >
            <div className="crbn-effort__menu-header">Reasoning effort</div>
            {efforts.map((eff) => {
              const meta = formatEffortMeta(eff);
              const isSelected = eff === activeEffort;
              return (
                <button
                  key={eff}
                  type="button"
                  className={`crbn-effort__item ${isSelected ? 'is-selected' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectEffort?.(eff);
                    setOpen(false);
                  }}
                >
                  <span className="crbn-effort__item-left">
                    <span className="crbn-effort__item-title">{meta.title}</span>
                    <span className="crbn-effort__item-desc">{meta.desc}</span>
                  </span>
                  {isSelected && (
                    <svg
                      className="crbn-effort__check"
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
}
