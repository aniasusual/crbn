import { useState, useMemo } from 'react';
import MarkdownRenderer from '../../MarkdownRenderer';
import AgentaActivityTimeline from './AgentaActivityTimeline';
import { openExternalUrl } from '../../../lib/agenta-chat-links';
import { downloadAuthenticatedUrl } from '../../../lib/app-auth';
const CopyIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
  </svg>
);

const CheckIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12"></polyline>
  </svg>
);

const ClipIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
  </svg>
);

const FileCodeIcon = ({ created = false }) => (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    {created ? (
      <>
        <line x1="12" y1="12" x2="12" y2="18" />
        <line x1="9" y1="15" x2="15" y2="15" />
      </>
    ) : (
      <line x1="9" y1="15" x2="15" y2="15" />
    )}
  </svg>
);

function formatTimestamp(iso) {
  const parsed = iso ? new Date(iso) : new Date();
  const timeValue = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  try {
    return timeValue.toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatTokens(usage) {
  if (!usage) return null;
  const total = Number(usage.total ?? 0);
  if (!total || total <= 0) return null;
  if (total >= 1000) return `${(total / 1000).toFixed(1)}k tok`;
  return `${total} tok`;
}

function formatCost(usage) {
  if (!usage) return null;
  const cost = Number(usage.cost ?? 0);
  if (!cost || cost <= 0) return null;
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(2)}`;
}

export default function AgentaTurnRow({
  turn,
  agent: _agent,
  waitingOnUser = false,
  onRewind = null,
  onOpenFile = null,
  onOpenMcpSetup = null,
  onOpenModelSetup = null,
}) {
  const [copied, setCopied] = useState(false);
  const [userExpanded, setUserExpanded] = useState(false);

  const knownFiles = useMemo(
    () =>
      Array.isArray(turn?.writtenFiles)
        ? turn.writtenFiles.map((f) => f.path).filter(Boolean)
        : [],
    [turn?.writtenFiles]
  );

  if (turn.hidden) return null;

  const timeString = formatTimestamp(turn.createdAt);
  const copyableText =
    turn.copyText ||
    turn.text ||
    (Array.isArray(turn.answerTexts)
      ? turn.answerTexts.map((a) => a.text).join('\n\n').trim()
      : '') ||
    turn.runError?.message ||
    '';

  const handleCopy = (e) => {
    e?.stopPropagation?.();
    if (!copyableText) return;
    navigator.clipboard?.writeText(copyableText).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (turn.isUser) {
    const isLongText = typeof turn.text === 'string' && turn.text.length > 520;
    const shownText =
      isLongText && !userExpanded ? `${turn.text.slice(0, 520)}…` : turn.text;

    return (
      <article className="chat-msg chat-msg--user">
        <div className="chat-msg__user-row">
          <div className="chat-msg__box chat-msg__box--user">
            {turn.files?.length > 0 && (
              <div className="ag-turn-attachments">
                {turn.files.map((file, idx) => {
                  const isImage = String(file.mediaType || '').startsWith('image/');
                  return (
                    <a
                      key={idx}
                      href={file.url || '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ag-turn-attachment-card"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (file.url) {
                          if (String(file.url).includes('/api/')) {
                            downloadAuthenticatedUrl(file.url, file.name || 'attachment').catch(() => {});
                          } else {
                            openExternalUrl(file.url);
                          }
                        } else if (typeof onOpenFile === 'function' && file.name) {
                          onOpenFile(file.path || file.name);
                        }
                      }}
                    >
                      {isImage && file.url ? (
                        <img
                          src={file.url}
                          alt={file.name}
                          className="ag-turn-attachment-card__thumb"
                        />
                      ) : (
                        <ClipIcon />
                      )}
                      <span>{file.name}</span>
                    </a>
                  );
                })}
              </div>
            )}

            {shownText && (
              <div className="chat-msg__content ln-turn__body">
                <MarkdownRenderer
                  content={shownText}
                  onOpenFile={onOpenFile}
                  knownFiles={knownFiles}
                />
                {isLongText && (
                  <button
                    type="button"
                    className="ag-dock-card__details-toggle"
                    onClick={() => setUserExpanded((v) => !v)}
                  >
                    {userExpanded ? 'Show less' : 'Show more'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="chat-msg__footer ag-turn-footer ag-turn-footer--user">
          <span className="chat-msg__time">{timeString}</span>
          {copyableText && (
            <button
              type="button"
              className="chat-msg__copy"
              onClick={handleCopy}
              title="Copy text"
              aria-label={copied ? 'Copied' : 'Copy text'}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </button>
          )}
        </div>
      </article>
    );
  }

  // Assistant Turn
  const tokenLabel = formatTokens(turn.usage);
  const costLabel = formatCost(turn.usage);
  const hasAnswer = turn.answerTexts.length > 0;
  return (
    <article className="chat-msg chat-msg--assistant ln-turn ln-turn--assistant">
      <AgentaActivityTimeline
        steps={turn.steps}
        streaming={turn.isStreamingTurn}
        answerStarted={hasAnswer}
        waitingOnUser={turn.isLast && waitingOnUser}
        durationMs={turn.durationMs}
        startedAt={turn.createdAt}
        onOpenFile={onOpenFile}
      />

      {hasAnswer && (
        <div className="ln-turn__body">
          {turn.answerTexts.map((ans) => (
            <MarkdownRenderer
              key={ans.key}
              content={ans.text}
              onOpenFile={onOpenFile}
              knownFiles={knownFiles}
            />
          ))}
        </div>
      )}
      {turn.mcpNotices?.map((notice, idx) => (
        <div key={idx} className="ag-mcp-notice">
          <div>
            <strong>MCP server &ldquo;{notice.serverName}&rdquo; unavailable:</strong>{' '}
            {notice.message || 'Could not connect during this turn.'}
          </div>
          {typeof onOpenMcpSetup === 'function' && (
            <button
              type="button"
              className="ag-dock-btn"
              onClick={() => onOpenMcpSetup(notice)}
            >
              Configure MCP
            </button>
          )}
        </div>
      ))}

      {!turn.isStreamingTurn && turn.writtenFiles?.length > 0 && (
        <div className="ag-turn-written-files">
          {turn.writtenFiles.map((f) => (
            <button
              key={f.path}
              type="button"
              className="ag-turn-file-chip"
              onClick={() => onOpenFile?.(f.path)}
              title={`Open ${f.path}`}
            >
              <FileCodeIcon created={f.operation === 'created'} />
              <span>{f.name}</span>
            </button>
          ))}
        </div>
      )}

      {turn.runError && (
        <div className="ag-run-error-callout">
          <div>
            <strong>Run failed:</strong> {turn.runError.message}
          </div>
          <div className="ag-dock-card__btn-group">
            {typeof onRewind === 'function' && (
              <button
                type="button"
                className="ag-dock-btn"
                onClick={() => onRewind(turn)}
              >
                Retry turn
              </button>
            )}
            {turn.runError.code === 'model_key_missing' &&
              typeof onOpenModelSetup === 'function' && (
                <button
                  type="button"
                  className="ag-dock-btn ag-dock-btn--primary"
                  onClick={onOpenModelSetup}
                >
                  Connect model
                </button>
              )}
          </div>
        </div>
      )}

      {turn.stopped && !hasAnswer && !turn.isStreamingTurn && (
        <p className="ln-turn__status-note">Stopped by user.</p>
      )}

      {turn.noResponse && (
        <p className="ln-turn__status-note">
          No response — the agent ended its turn without answering.
        </p>
      )}

      {!turn.isStreamingTurn && !(turn.isLast && waitingOnUser) && (
        <div className="chat-msg__footer ag-turn-footer">
          <span className="chat-msg__time">{timeString}</span>
          {(tokenLabel || costLabel) && (
            <span className="ag-turn-footer__metrics">
              {tokenLabel && <span>{tokenLabel}</span>}
              {costLabel && <span>{tokenLabel ? `· ${costLabel}` : costLabel}</span>}
            </span>
          )}
          {copyableText && (
            <button
              type="button"
              className="chat-msg__copy"
              onClick={handleCopy}
              title="Copy text"
              aria-label={copied ? 'Copied' : 'Copy text'}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </button>
          )}
          {typeof onRewind === 'function' && (
            <button
              type="button"
              className="ag-turn-footer__btn"
              onClick={() => onRewind(turn)}
            >
              Regenerate
            </button>
          )}
        </div>
      )}
    </article>
  );
}
