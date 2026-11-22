import { useState, useEffect, useMemo } from 'react';
import AgentaToolIOBlock from './AgentaToolIOBlock';

const ChevronMiniIcon = ({ open }) => (
  <svg
    width="11"
    height="11"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{
      transform: open ? 'rotate(90deg)' : 'rotate(0deg)',
      transition: 'transform 0.15s ease',
      flexShrink: 0,
    }}
  >
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

function StepSvg({ icon }) {
  if (icon === 'file') {
    return (
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
      </svg>
    );
  }
  if (icon === 'shell') {
    return (
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="4 17 10 11 4 5" />
        <line x1="12" y1="19" x2="20" y2="19" />
      </svg>
    );
  }
  if (icon === 'search') {
    return (
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="11" cy="11" r="8" />
        <line x1="21" y1="21" x2="16.65" y2="16.65" />
      </svg>
    );
  }
  if (icon === 'mcp' || icon === 'gateway') {
    return (
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </svg>
    );
  }
  if (icon === 'client') {
    return (
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="9" />
        <line x1="12" y1="8" x2="12" y2="12" />
        <line x1="12" y1="16" x2="12.01" y2="16" />
      </svg>
    );
  }
  if (icon === 'thought') {
    return (
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="8" />
        <polyline points="12 8 12 12 15 14" />
      </svg>
    );
  }
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
    </svg>
  );
}

function StepGlyph({ icon, state, agentInitials, agentColor }) {
  if (icon === 'agent' && agentInitials) {
    return (
      <span
        className="ln-agent-chip ln-agent-chip--sm"
        style={{ '--agent-color': agentColor || '#5e6ad2' }}
      >
        {agentInitials.slice(0, 2)}
      </span>
    );
  }

  const stateClass =
    state === 'running'
      ? 'ag-step__icon--running'
      : state === 'error'
      ? 'ag-step__icon--error'
      : state === 'denied'
      ? 'ag-step__icon--denied'
      : '';

  return (
    <span className={`ag-step__icon ${stateClass}`}>
      <StepSvg icon={icon} />
    </span>
  );
}

function stepStateOf(part) {
  const s = part?.state;
  if (s === 'output-error') return 'error';
  if (s === 'output-denied') return 'denied';
  if (s === 'approval-requested') return 'waiting';
  if (s === 'output-available' || s === 'approval-responded') return 'done';
  return 'running';
}

export default function AgentaActivityTimeline({
  steps = [],
  streaming = false,
  answerStarted = false,
  waitingOnUser = false,
  durationMs = null,
  startedAt = null,
  onOpenFile = null,
}) {
  const [expanded, setExpanded] = useState(() => streaming && !answerStarted);
  const [openStepKeys, setOpenStepKeys] = useState({});
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (streaming && !answerStarted) {
      setExpanded(true);
    } else if (!streaming && answerStarted) {
      setExpanded(false);
    }
  }, [streaming, answerStarted]);

  useEffect(() => {
    if (!streaming) return;
    const baseMs = startedAt ? Date.parse(startedAt) || Date.now() : Date.now();
    const update = () => {
      setElapsedSec(Math.max(1, Math.round((Date.now() - baseMs) / 1000)));
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [streaming, startedAt]);

  const headerInfo = useMemo(() => {
    if (waitingOnUser) {
      const approvalStep = steps.find(
        (s) => s.kind === 'tool' && s.part?.state === 'approval-requested'
      );
      return {
        label: approvalStep
          ? `Waiting for approval · ${approvalStep.display.activeSentence}`
          : 'Waiting for your input…',
        tone: 'waiting',
      };
    }

    if (streaming) {
      const activeStep = [...steps].reverse().find((s) => {
        if (s.kind === 'thought') return s.streaming;
        if (s.kind === 'tool' || s.kind === 'client') {
          const st = stepStateOf(s.part);
          return st === 'running' || st === 'waiting';
        }
        return false;
      });

      if (activeStep) {
        if (activeStep.kind === 'thought') {
          return {
            label: elapsedSec > 0 ? `Thinking (${elapsedSec}s)…` : 'Thinking…',
            tone: 'live',
          };
        }
        return {
          label: `${activeStep.display.activeSentence}${elapsedSec > 0 ? ` (${elapsedSec}s)` : '…'}`,
          tone: 'live',
        };
      }

      return {
        label: answerStarted
          ? 'Writing response…'
          : elapsedSec > 0
          ? `Working (${elapsedSec}s)…`
          : 'Working…',
        tone: 'live',
      };
    }

    const totalSec =
      typeof durationMs === 'number' && durationMs > 0
        ? Math.max(1, Math.round(durationMs / 1000))
        : elapsedSec;
    const toolCount = steps.filter((s) => s.kind === 'tool' || s.kind === 'client').length;
    const baseLabel = totalSec > 0 ? `Worked for ${totalSec}s` : 'Completed work';
    const suffix =
      toolCount > 0 ? ` · ${toolCount} ${toolCount === 1 ? 'step' : 'steps'}` : '';
    return {
      label: `${baseLabel}${suffix}`,
      tone: 'done',
    };
  }, [steps, streaming, answerStarted, waitingOnUser, durationMs, elapsedSec]);

  if (steps.length === 0 && !streaming) {
    return null;
  }

  const toggleStep = (key) => {
    setOpenStepKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="ag-activity">
      <button
        type="button"
        className="ag-activity__summary"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <span className="ag-activity__summary-left">
          <span
            className={`ag-activity__pulse ${
              headerInfo.tone === 'waiting'
                ? 'ag-activity__pulse--waiting'
                : headerInfo.tone === 'done'
                ? 'ag-activity__pulse--done'
                : ''
            }`}
          />
          <span
            className={`ag-activity__verb ${
              headerInfo.tone === 'live' ? 'ag-activity__verb--live' : ''
            }`}
          >
            {headerInfo.label}
          </span>
        </span>
        {steps.length > 0 && <ChevronMiniIcon open={expanded} />}
      </button>

      {expanded && steps.length > 0 && (
        <div className="ag-activity__steps">
          {steps.map((step) => {
            const isStepOpen = Boolean(openStepKeys[step.key]);

            if (step.kind === 'thought') {
              return (
                <div key={step.key} className="ag-step">
                  <button
                    type="button"
                    className="ag-step__row"
                    onClick={() => toggleStep(step.key)}
                  >
                    <StepGlyph
                      icon="thought"
                      state={step.streaming ? 'running' : 'done'}
                    />
                    <span className="ag-step__sentence">
                      {step.streaming ? 'Thinking…' : 'Thought process'}
                    </span>
                    <ChevronMiniIcon open={isStepOpen} />
                  </button>
                  {(isStepOpen || step.streaming) && (
                    <div className="ag-step__body">
                      <p className="ag-step__thought-text">{step.text}</p>
                    </div>
                  )}
                </div>
              );
            }

            const part = step.part || {};
            const st = stepStateOf(part);
            const display = step.display;
            const sentence =
              st === 'running' || st === 'waiting'
                ? display.activeSentence
                : display.doneSentence;

            return (
              <div key={step.key} className="ag-step">
                <button
                  type="button"
                  className="ag-step__row"
                  onClick={() => toggleStep(step.key)}
                >
                  <StepGlyph
                    icon={display.icon}
                    state={st}
                    agentInitials={display.agentInitials}
                    agentColor={display.agentColor}
                  />
                  <span className="ag-step__sentence">
                    {sentence}
                    {display.filePath && typeof onOpenFile === 'function' && (
                      <>
                        {' · '}
                        <span
                          role="link"
                          tabIndex={0}
                          className="ag-step__file-link"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenFile(display.filePath);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.stopPropagation();
                              onOpenFile(display.filePath);
                            }
                          }}
                        >
                          open
                        </span>
                      </>
                    )}
                  </span>

                  {st === 'waiting' && (
                    <span className="ag-step__status-pill ag-step__status-pill--waiting">
                      Needs approval
                    </span>
                  )}
                  {st === 'denied' && (
                    <span className="ag-step__status-pill ag-step__status-pill--denied">
                      Declined
                    </span>
                  )}
                  {st === 'error' && (
                    <span className="ag-step__status-pill ag-step__status-pill--denied">
                      Failed
                    </span>
                  )}
                  <ChevronMiniIcon open={isStepOpen} />
                </button>

                {isStepOpen && (
                  <div className="ag-step__body">
                    <AgentaToolIOBlock label="Tool" value={part.toolName || display.canonicalName} />
                    {part.input !== undefined && (
                      <AgentaToolIOBlock label="Input" value={part.input} />
                    )}
                    {part.state === 'output-available' && part.output !== undefined && (
                      <AgentaToolIOBlock label="Output" value={part.output} />
                    )}
                    {part.state === 'output-error' && part.errorText && (
                      <AgentaToolIOBlock label="Error" value={part.errorText} danger />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
