import { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { DepartmentSquircleIcon } from './DepartmentDock';
import './BuildCompanyControl.css';

const CompanyGlyph = () => (
  <svg
    viewBox="0 0 16 16"
    width="13"
    height="13"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.55"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="2.25" y="2.25" width="7.25" height="11.5" rx="1.4" />
    <path d="M9.5 6.25h3a1.25 1.25 0 0 1 1.25 1.25v6.25H9.5" />
    <line x1="4.75" y1="5.25" x2="7" y2="5.25" />
    <line x1="4.75" y1="8" x2="7" y2="8" />
    <line x1="4.75" y1="10.75" x2="7" y2="10.75" />
  </svg>
);

export default function BuildCompanyControl({
  companyExists = false,
  isAgentRunning = false,
  effectiveLiveUrl = null,
  checkpointCount = 0,
  nudgeDismissed = false,
  onOpenOnboarding,
  onDismissNudge,
}) {
  const triggerRef = useRef(null);
  const popoverRef = useRef(null);
  const prevLiveUrlRef = useRef(effectiveLiveUrl);
  const [showDeployNudge, setShowDeployNudge] = useState(false);
  const [nudgePos, setNudgePos] = useState({ top: 0, left: 0 });

  const updateNudgePos = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const width = 316;
    let left = rect.right - width;
    if (left < 12) left = 12;
    if (left + width > window.innerWidth - 12) {
      left = Math.max(12, window.innerWidth - width - 12);
    }
    setNudgePos({
      top: rect.bottom + 8,
      left,
    });
  }, []);

  // Show one-time post-deploy celebration nudge when live URL becomes active during session
  useEffect(() => {
    const prev = prevLiveUrlRef.current;
    prevLiveUrlRef.current = effectiveLiveUrl;
    if (!companyExists && !nudgeDismissed && !prev && effectiveLiveUrl) {
      updateNudgePos();
      setShowDeployNudge(true);
    }
    if (companyExists || nudgeDismissed) {
      setShowDeployNudge(false);
    }
  }, [effectiveLiveUrl, companyExists, nudgeDismissed, updateNudgePos]);

  useEffect(() => {
    if (!showDeployNudge) return undefined;
    updateNudgePos();
    const onResize = () => updateNudgePos();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [showDeployNudge, updateNudgePos]);

  if (companyExists) {
    return null;
  }

  const showMaturityDot =
    !nudgeDismissed && !isAgentRunning && (Boolean(effectiveLiveUrl) || checkpointCount >= 6);

  return (
    <div className="build-co-ctl">
      <button
        ref={triggerRef}
        type="button"
        className="build-co-ctl__btn build-co-ctl__btn--primary"
        disabled={Boolean(isAgentRunning)}
        onClick={() => {
          setShowDeployNudge(false);
          onOpenOnboarding?.('hq');
        }}
        title={
          isAgentRunning
            ? 'Wait for the current build step to finish before building your company'
            : 'Unlock Chief of Staff & all 6 company departments to grow your product'
        }
      >
        <CompanyGlyph />
        <span>Build Your Company</span>
        {showMaturityDot ? (
          <span
            className="build-co-ctl__dot build-co-ctl__dot--nudge"
            title="Your project is ready to unlock Growth, Product & Company agents"
          />
        ) : null}
      </button>

      {showDeployNudge && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popoverRef}
              className="build-co-nudge-pop"
              style={{ top: `${nudgePos.top}px`, left: `${nudgePos.left}px` }}
              role="dialog"
              aria-label="Company growth suggestion"
            >
              <div className="build-co-nudge-pop__head">
                <DepartmentSquircleIcon id="hq" size={32} />
                <span className="build-co-nudge-pop__title">Your app is live</span>
              </div>
              <p className="build-co-nudge-pop__desc">
                Unlock your company team to find users and grow.
              </p>
              <div className="build-co-nudge-pop__actions">
                <button
                  type="button"
                  className="build-co-nudge-pop__dismiss"
                  onClick={() => {
                    setShowDeployNudge(false);
                    onDismissNudge?.();
                  }}
                >
                  Later
                </button>
                <button
                  type="button"
                  className="build-co-nudge-pop__cta"
                  onClick={() => {
                    setShowDeployNudge(false);
                    onOpenOnboarding?.('hq');
                  }}
                >
                  Build Your Company
                </button>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
