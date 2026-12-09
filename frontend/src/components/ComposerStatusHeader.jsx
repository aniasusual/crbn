import { useEffect, useMemo, useRef, useState } from 'react';
import './ComposerStatusHeader.css';

const CheckIcon = () => (
  <svg width="9.5" height="9.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const TasksGlyph = () => (
  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 4.5 4 6l2.5-2.5" />
    <line x1="8.5" y1="4.75" x2="13.5" y2="4.75" />
    <path d="M2.5 10.5 4 12l2.5-2.5" />
    <line x1="8.5" y1="10.75" x2="13.5" y2="10.75" />
  </svg>
);

const QueueGlyph = () => (
  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="2.5" y1="4.5" x2="13.5" y2="4.5" />
    <line x1="2.5" y1="8" x2="10.5" y2="8" />
    <line x1="2.5" y1="11.5" x2="8.5" y2="11.5" />
  </svg>
);

const ChevronTiny = ({ open }) => (
  <svg
    className={`composer-lip__chevron ${open ? 'is-open' : ''}`}
    width="9"
    height="9"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const CloseTiny = () => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

function isClosedStatus(status) {
  return status === 'completed' || status === 'abandoned';
}

function summarizeTodos(phases) {
  const validPhases = (Array.isArray(phases) ? phases : []).filter(
    (phase) => phase && Array.isArray(phase.tasks) && phase.tasks.length > 0
  );
  const allTasks = validPhases.flatMap((phase) => phase.tasks);
  const total = allTasks.length;
  const closed = allTasks.filter((t) => isClosedStatus(t.status)).length;
  const inProgressTask = allTasks.find((t) => t.status === 'in_progress') || null;
  const blockedTask = allTasks.find((t) => t.status === 'blocked') || null;
  const allClosed = total > 0 && closed === total;

  return {
    validPhases,
    total,
    closed,
    inProgressTask,
    blockedTask,
    allClosed,
  };
}

export default function ComposerStatusHeader({
  statusVariant = 'online',
  statusText = 'Agent is online',
  action = null,
  todoPhases = [],
  queuedItems = [],
}) {
  const [activeShelf, setActiveShelf] = useState(null); // null | 'todos' | 'queue'
  const [dismissedSignature, setDismissedSignature] = useState(null);
  const shelfRef = useRef(null);
  const activeTaskRef = useRef(null);

  const todoSummary = useMemo(() => summarizeTodos(todoPhases), [todoPhases]);
  const phasesSignature = useMemo(
    () => JSON.stringify(todoSummary.validPhases),
    [todoSummary.validPhases]
  );

  const hasVisibleTodos =
    todoSummary.total > 0 &&
    !(todoSummary.allClosed && dismissedSignature === phasesSignature);
  const hasQueued = Array.isArray(queuedItems) && queuedItems.length > 0;

  useEffect(() => {
    if (activeShelf === 'todos' && !hasVisibleTodos) {
      setActiveShelf(null);
    } else if (activeShelf === 'queue' && !hasQueued) {
      setActiveShelf(null);
    }
  }, [activeShelf, hasVisibleTodos, hasQueued]);

  useEffect(() => {
    if (activeShelf !== 'todos' || !shelfRef.current || !activeTaskRef.current) return;
    const container = shelfRef.current;
    const row = activeTaskRef.current;
    const containerRect = container.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const relTop = rowRect.top - containerRect.top + container.scrollTop;
    const relBottom = relTop + rowRect.height;
    if (relTop < container.scrollTop) {
      container.scrollTo({ top: Math.max(0, relTop - 6), behavior: 'smooth' });
    } else if (relBottom > container.scrollTop + container.clientHeight) {
      container.scrollTo({
        top: relBottom - container.clientHeight + 6,
        behavior: 'smooth',
      });
    }
  }, [phasesSignature, activeShelf]);

  const showPhaseHeaders =
    todoSummary.validPhases.length > 1 ||
    (todoSummary.validPhases.length === 1 &&
      todoSummary.validPhases[0].name &&
      todoSummary.validPhases[0].name !== 'Tasks' &&
      todoSummary.validPhases[0].name !== 'Todos');

  const inlineTaskText =
    hasVisibleTodos &&
    todoSummary.inProgressTask?.content &&
    activeShelf !== 'todos' &&
    !action
      ? todoSummary.inProgressTask.content
      : null;

  return (
    <div className="composer-header">
      {/* Permanent 28px Status Header Lip */}
      <div className={`composer-lip composer-lip--${statusVariant}`}>
        <div className="composer-lip__left">
          <span
            className={`composer-lip__dot composer-lip__dot--${statusVariant}`}
            aria-hidden="true"
          />
          <span className="composer-lip__status">{statusText}</span>
          {inlineTaskText && (
            <span className="composer-lip__inline-task" title={inlineTaskText}>
              · {inlineTaskText}
            </span>
          )}
          {action && (
            <button
              type="button"
              className="composer-lip__action-btn"
              onClick={action.onClick}
              title={action.title || action.label}
            >
              {action.label}
            </button>
          )}
        </div>

        {(hasVisibleTodos || hasQueued) && (
          <div className="composer-lip__right">
            {hasVisibleTodos && (
              <div className="composer-lip__chip-group">
                <button
                  type="button"
                  className={`composer-lip__chip ${
                    activeShelf === 'todos' ? 'is-open' : ''
                  } ${todoSummary.allClosed ? 'is-done' : ''}`}
                  onClick={() =>
                    setActiveShelf((prev) => (prev === 'todos' ? null : 'todos'))
                  }
                  aria-expanded={activeShelf === 'todos'}
                  title={
                    activeShelf === 'todos'
                      ? 'Collapse tasks'
                      : `View tasks (${todoSummary.closed}/${todoSummary.total})`
                  }
                >
                  <TasksGlyph />
                  <span>
                    {todoSummary.closed}/{todoSummary.total}
                  </span>
                  <ChevronTiny open={activeShelf === 'todos'} />
                </button>
                {todoSummary.allClosed && (
                  <button
                    type="button"
                    className="composer-lip__dismiss-btn"
                    onClick={() => setDismissedSignature(phasesSignature)}
                    title="Dismiss completed tasks"
                    aria-label="Dismiss completed tasks"
                  >
                    <CloseTiny />
                  </button>
                )}
              </div>
            )}

            {hasQueued && (
              <button
                type="button"
                className={`composer-lip__chip composer-lip__chip--queue ${
                  activeShelf === 'queue' ? 'is-open' : ''
                }`}
                onClick={() =>
                  setActiveShelf((prev) => (prev === 'queue' ? null : 'queue'))
                }
                aria-expanded={activeShelf === 'queue'}
                title={
                  activeShelf === 'queue'
                    ? 'Collapse queued messages'
                    : `Queued messages (${queuedItems.length})`
                }
              >
                <QueueGlyph />
                <span>{queuedItems.length} queued</span>
                <ChevronTiny open={activeShelf === 'queue'} />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Attached Shelf (Tasks or Queued Messages) */}
      {activeShelf === 'todos' && hasVisibleTodos && (
        <div className="composer-shelf" ref={shelfRef} role="region" aria-label="Agent tasks">
          {todoSummary.validPhases.map((phase, pIdx) => {
            const pTasks = phase.tasks || [];
            const pClosed = pTasks.filter((t) => isClosedStatus(t.status)).length;
            return (
              <div key={`${phase.name}-${pIdx}`} className="composer-shelf__phase">
                {showPhaseHeaders && (
                  <div className="composer-shelf__phase-head">
                    <span className="composer-shelf__phase-name">{phase.name}</span>
                    <span className="composer-shelf__phase-count">
                      {pClosed}/{pTasks.length}
                    </span>
                  </div>
                )}
                <div className="composer-shelf__list">
                  {pTasks.map((task, tIdx) => {
                    const st = task.status || 'pending';
                    const isCompleted = st === 'completed';
                    const isActive = st === 'in_progress';
                    const isBlocked = st === 'blocked';
                    const isAbandoned = st === 'abandoned';
                    const isDoneVisual = isCompleted || isAbandoned;
                    const noteText =
                      (isBlocked && task.blocker) ||
                      (Array.isArray(task.notes) && task.notes.length > 0
                        ? task.notes[task.notes.length - 1]
                        : null);

                    return (
                      <div
                        key={`${task.content}-${tIdx}`}
                        ref={isActive ? activeTaskRef : undefined}
                        className={`composer-shelf__task ${
                          isActive
                            ? 'is-active'
                            : isDoneVisual
                            ? 'is-done'
                            : isBlocked
                            ? 'is-blocked'
                            : ''
                        }`}
                      >
                        <span
                          className={`composer-shelf__ind composer-shelf__ind--${st}`}
                          aria-hidden="true"
                        >
                          {isCompleted ? (
                            <CheckIcon />
                          ) : isActive ? (
                            <span className="composer-shelf__pulse" />
                          ) : isBlocked ? (
                            '!'
                          ) : isAbandoned ? (
                            '–'
                          ) : null}
                        </span>
                        <div className="composer-shelf__task-body">
                          <span className="composer-shelf__task-label">{task.content}</span>
                          {noteText && (
                            <span className="composer-shelf__task-note">{noteText}</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {activeShelf === 'queue' && hasQueued && (
        <div className="composer-shelf" role="region" aria-label="Queued messages">
          <div className="composer-shelf__list">
            {queuedItems.map((item, idx) => (
              <div key={item.id || idx} className="composer-shelf__queue-row">
                <span className="composer-shelf__queue-idx">{idx + 1}.</span>
                <span className="composer-shelf__queue-text">{item.text}</span>
                <div className="composer-shelf__queue-actions">
                  {item.badge && (
                    <span
                      className={`composer-shelf__tag ${
                        item.isSteer ? 'composer-shelf__tag--steer' : ''
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                  {item.onSendNow && (
                    <button
                      type="button"
                      className="composer-shelf__mini-btn"
                      onClick={item.onSendNow}
                      title="Interrupt current turn and run now"
                    >
                      Send now
                    </button>
                  )}
                  {item.onEdit && (
                    <button
                      type="button"
                      className="composer-shelf__mini-btn"
                      onClick={item.onEdit}
                    >
                      Edit
                    </button>
                  )}
                  {item.onCancelEdit && (
                    <button
                      type="button"
                      className="composer-shelf__mini-btn"
                      onClick={item.onCancelEdit}
                    >
                      Cancel
                    </button>
                  )}
                  {item.removable && item.onRemove && (
                    <button
                      type="button"
                      className="composer-shelf__remove-btn"
                      onClick={item.onRemove}
                      title="Remove from queue"
                      aria-label="Remove from queue"
                    >
                      <CloseTiny />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
