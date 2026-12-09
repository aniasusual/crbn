import React, { useState, useRef, useEffect } from 'react';
import './ContextGauge.css';

function getContextColor(pct) {
  const clamped = Math.min(100, Math.max(0, pct));
  if (clamped >= 85) {
    return {
      fill: '#ef4444',
      track: 'rgba(239, 68, 68, 0.16)',
      text: '#f87171',
      tier: 'critical',
    };
  }
  if (clamped >= 70) {
    return {
      fill: '#f97316',
      track: 'rgba(249, 115, 22, 0.16)',
      text: '#fb923c',
      tier: 'warning',
    };
  }
  if (clamped >= 50) {
    return {
      fill: '#eab308',
      track: 'rgba(234, 179, 8, 0.15)',
      text: '#facc15',
      tier: 'elevated',
    };
  }
  if (clamped >= 25) {
    return {
      fill: '#06b6d4',
      track: 'rgba(6, 182, 212, 0.15)',
      text: '#22d3ee',
      tier: 'moderate',
    };
  }
  return {
    fill: '#22c55e',
    track: 'rgba(34, 197, 94, 0.14)',
    text: '#4ade80',
    tier: 'normal',
  };
}

export default function ContextGauge({ telemetry }) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleOutsideClick);
    }
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isOpen]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    if (isOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  const totalTokens = telemetry?.total_tokens ?? 0;
  const contextWindow = telemetry?.context_window || 1048576;
  const rawPct =
    telemetry?.usage_pct !== undefined
      ? telemetry.usage_pct
      : (totalTokens / contextWindow) * 100;
  const usagePct = Math.round(rawPct);
  const clampedPct = Math.min(100, Math.max(0, rawPct));
  const fillWidth = totalTokens > 0 ? Math.min(100, Math.max(2, clampedPct)) : 1.5;

  const colorInfo = getContextColor(clampedPct);
  const status =
    telemetry?.status ||
    (usagePct >= 85 ? 'critical' : usagePct >= 70 ? 'warning' : 'normal');

  const formatTokens = (val) => {
    if (val >= 1000000) {
      return `${(val / 1000000).toFixed(1)}M`;
    }
    if (val >= 1000) {
      return `${(val / 1000).toFixed(1)}k`;
    }
    return String(val);
  };

  const remainingTokens = Math.max(0, contextWindow - totalTokens);

  return (
    <div
      className={`context-gauge-line context-gauge-line--${colorInfo.tier}`}
      ref={containerRef}
      style={{
        '--ctx-fill-color': colorInfo.fill,
        '--ctx-track-color': colorInfo.track,
        '--ctx-text-color': colorInfo.text,
      }}
    >
      <button
        type="button"
        className={`context-gauge-line__trigger ${isOpen ? 'is-open' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          setIsOpen((prev) => !prev);
        }}
        title={`Context Window: ${formatTokens(totalTokens)} / ${formatTokens(contextWindow)} (${usagePct}%)`}
        aria-label={`Context usage ${usagePct}%`}
        aria-expanded={isOpen}
      >
        <div className="context-gauge-line__bar">
          <div
            className="context-gauge-line__fill"
            style={{ width: `${fillWidth}%` }}
          />
        </div>
        <span className="context-gauge-line__meta">
          <span className="context-gauge-line__pct">{usagePct}%</span>
          <span className="context-gauge-line__tokens">
            {formatTokens(totalTokens)} / {formatTokens(contextWindow)}
          </span>
        </span>
      </button>

      {isOpen && (
        <div className="context-gauge__popover">
          <div className="context-gauge__popover-header">
            <span className="context-gauge__popover-title">Context Window</span>
            <span className={`context-gauge__popover-status context-gauge__popover-status--${status}`}>
              {colorInfo.tier}
            </span>
          </div>

          <div className="context-gauge__track">
            <div
              className="context-gauge__fill"
              style={{
                width: `${Math.min(100, Math.max(2, clampedPct))}%`,
                backgroundColor: colorInfo.fill,
              }}
            />
          </div>

          <div className="context-gauge__table">
            <div className="context-gauge__row">
              <span className="context-gauge__row-key">Used</span>
              <span className="context-gauge__row-val">
                {totalTokens.toLocaleString()} tokens ({usagePct}%)
              </span>
            </div>

            <div className="context-gauge__row">
              <span className="context-gauge__row-key">Available</span>
              <span className="context-gauge__row-val">
                {remainingTokens.toLocaleString()} tokens
              </span>
            </div>

            <div className="context-gauge__row">
              <span className="context-gauge__row-key">Capacity</span>
              <span className="context-gauge__row-val">
                {contextWindow.toLocaleString()} tokens
              </span>
            </div>

            {typeof telemetry?.turn_count === 'number' && telemetry.turn_count > 0 && (
              <div className="context-gauge__row">
                <span className="context-gauge__row-key">Turns</span>
                <span className="context-gauge__row-val">
                  {telemetry.turn_count}
                  {telemetry.compacted ? ' · Auto-compacted' : ''}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
