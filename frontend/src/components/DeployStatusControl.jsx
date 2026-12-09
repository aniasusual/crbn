import { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import './DeployStatusControl.css';

function openExternalUrl(href) {
  if (!href) return;
  if (typeof window !== 'undefined' && window.require) {
    try {
      const { shell } = window.require('electron');
      if (shell && shell.openExternal) {
        shell.openExternal(href);
        return;
      }
    } catch {}
  }
  window.open(href, '_blank', 'noopener,noreferrer');
}

function formatShortHost(rawUrl) {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).host;
  } catch {
    return rawUrl.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  }
}

function formatRelativeDeployTime(iso) {
  if (!iso) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function formatRoleLabel(role) {
  switch (role) {
    case 'frontend':
      return 'Frontend';
    case 'backend':
      return 'Backend API';
    case 'database':
      return 'Database';
    case 'mobile':
      return 'Mobile';
    case 'fullstack':
    default:
      return 'Full-Stack';
  }
}

const CloudDeployGlyph = () => (
  <svg viewBox="0 0 16 16" width="12.5" height="12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4.2 12.25h7.8a2.75 2.75 0 0 0 .35-5.48A4.25 4.25 0 0 0 4.1 5.6a2.6 2.6 0 0 0 .1 6.65Z" />
    <path d="M8 10.25V6.25" />
    <path d="M6.35 7.9L8 6.25l1.65 1.65" />
  </svg>
);

const ExternalTinyGlyph = () => (
  <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9.75 2.5h3.75v3.75" />
    <path d="M13.5 2.5L7.25 8.75" />
    <path d="M11.5 9.25v3a1.25 1.25 0 0 1-1.25 1.25h-6.5A1.25 1.25 0 0 1 2.5 12.25v-6.5A1.25 1.25 0 0 1 3.75 4.5h3" />
  </svg>
);

const ChevronDownGlyph = () => (
  <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="4.25 6.25 8 10 11.75 6.25" />
  </svg>
);

const CopyGlyph = () => (
  <svg viewBox="0 0 16 16" width="11.5" height="11.5" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.6" />
    <path d="M10.5 5.5V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8A1.3 1.3 0 0 0 2.5 3.8v5.4a1.3 1.3 0 0 0 1.3 1.3h1.7" />
  </svg>
);

const CheckGlyph = () => (
  <svg viewBox="0 0 16 16" width="11.5" height="11.5" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="3.25 8.5 6.5 11.75 12.75 4.75" />
  </svg>
);

const GlobeGlyph = () => (
  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="8" cy="8" r="5.75" />
    <path d="M2.5 8h11" />
    <path d="M8 2.25c1.6 1.55 2.45 3.6 2.45 5.75S9.6 12.2 8 13.75c-1.6-1.55-2.45-3.6-2.45-5.75S6.4 3.8 8 2.25Z" />
  </svg>
);

export default function DeployStatusControl({
  deployment = null,
  liveUrl = null,
  latestCheckpointCommit = null,
  isAgentRunning = false,
  isDeploying = false,
  onDeploy,
}) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0 });
  const [copiedKey, setCopiedKey] = useState(null);
  const [domainInput, setDomainInput] = useState('');
  const [isEditingDomain, setIsEditingDomain] = useState(false);

  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const popoverRef = useRef(null);

  const effectiveLiveUrl = deployment?.live_url || liveUrl || null;
  const customDomain = deployment?.custom_domain || null;
  const deployedCommit = deployment?.deployed_commit || null;

  const hasUnpublishedChanges = Boolean(
    effectiveLiveUrl &&
      deployedCommit &&
      latestCheckpointCommit &&
      latestCheckpointCommit !== 'init' &&
      !latestCheckpointCommit.toLowerCase().startsWith(deployedCommit.toLowerCase().slice(0, 8)) &&
      !deployedCommit.toLowerCase().startsWith(latestCheckpointCommit.toLowerCase().slice(0, 8))
  );

  const domainNeedsAttention = Boolean(
    customDomain && customDomain.status !== 'active'
  );

  const dashboardEntries = useMemo(() => {
    const rows = [];
    const seenUrls = new Set();
    const services = Array.isArray(deployment?.services) ? deployment.services : [];
    for (const svc of services) {
      if (!svc?.dashboard_url || seenUrls.has(svc.dashboard_url)) continue;
      seenUrls.add(svc.dashboard_url);
      rows.push({
        key: `${svc.provider}-${svc.role}-${svc.dashboard_url}`,
        label: `${svc.provider} · ${formatRoleLabel(svc.role)}`,
        url: svc.dashboard_url,
      });
    }
    if (deployment?.github_repo_url && !seenUrls.has(deployment.github_repo_url)) {
      rows.push({
        key: 'github-repo',
        label: 'GitHub Repository',
        url: deployment.github_repo_url,
      });
    }
    return rows;
  }, [deployment?.services, deployment?.github_repo_url]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e) => {
      const inRoot = rootRef.current && rootRef.current.contains(e.target);
      const inPop = popoverRef.current && popoverRef.current.contains(e.target);
      if (!inRoot && !inPop) {
        setOpen(false);
        setIsEditingDomain(false);
      }
    };
    const onEsc = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        setIsEditingDomain(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  const handleCopy = (key, text) => {
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1600);
  };

  const openPopover = () => {
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const popWidth = 336;
      const clampedLeft = Math.max(
        10,
        Math.min(rect.right - popWidth, window.innerWidth - popWidth - 10)
      );
      setMenuPos({
        top: rect.bottom + 8,
        left: clampedLeft,
      });
    }
    setOpen((prev) => !prev);
  };

  const triggerDeployAction = (payload) => {
    if (isAgentRunning) return;
    setOpen(false);
    setIsEditingDomain(false);
    onDeploy?.(payload);
  };

  const handleDomainFormSubmit = (e) => {
    e.preventDefault();
    const cleaned = domainInput
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '');
    if (!cleaned || !cleaned.includes('.') || isAgentRunning) return;
    setDomainInput('');
    triggerDeployAction({ mode: 'custom_domain', customDomain: cleaned });
  };

  if (!effectiveLiveUrl && !isDeploying) {
    return (
      <div className="deploy-ctl" ref={rootRef}>
        <button
          type="button"
          className="deploy-ctl__publish-btn"
          disabled={isAgentRunning}
          onClick={() => triggerDeployAction({ mode: 'initial' })}
          title={
            isAgentRunning
              ? 'Wait for the current build turn to finish before deploying'
              : 'Deploy frontend, backend, database, and custom domain'
          }
        >
          <CloudDeployGlyph />
          <span>Deploy</span>
        </button>
      </div>
    );
  }

  if (isDeploying && !effectiveLiveUrl) {
    return (
      <div className="deploy-ctl" ref={rootRef}>
        <span className="deploy-ctl__deploying-pill" role="status">
          <span className="deploy-ctl__spinner" aria-hidden="true" />
          <span>Deploying...</span>
        </span>
      </div>
    );
  }

  const activeCustomHost =
    customDomain?.status === 'active' ? customDomain.domain : null;
  const pillLabel = isDeploying
    ? 'Deploying...'
    : activeCustomHost || 'Live';

  return (
    <div className="deploy-ctl" ref={rootRef}>
      <div className="deploy-ctl__live-capsule" ref={triggerRef}>
        <button
          type="button"
          className="deploy-ctl__live-main"
          onClick={() => openExternalUrl(effectiveLiveUrl)}
          title={`Open ${effectiveLiveUrl}`}
        >
          {isDeploying ? (
            <span className="deploy-ctl__spinner" aria-hidden="true" />
          ) : (
            <span
              className={`deploy-ctl__dot ${
                hasUnpublishedChanges || domainNeedsAttention
                  ? 'deploy-ctl__dot--amber'
                  : 'deploy-ctl__dot--green'
              }`}
              aria-hidden="true"
            />
          )}
          <span className="deploy-ctl__live-label">{pillLabel}</span>
          <ExternalTinyGlyph />
        </button>
        <button
          type="button"
          className={`deploy-ctl__live-chevron ${open ? 'is-open' : ''}`}
          onClick={openPopover}
          aria-label="Deployment details and custom domain"
          aria-expanded={open}
          title="Deployment links, custom domain & redeploy"
        >
          <ChevronDownGlyph />
        </button>
      </div>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            className="deploy-pop"
            style={{ top: `${menuPos.top}px`, left: `${menuPos.left}px` }}
          >
            {/* Header Status */}
            <div className="deploy-pop__header">
              <div className="deploy-pop__status-row">
                <span
                  className={`deploy-pop__status-badge ${
                    hasUnpublishedChanges
                      ? 'deploy-pop__status-badge--amber'
                      : 'deploy-pop__status-badge--green'
                  }`}
                >
                  {isDeploying
                    ? 'Deploying update'
                    : hasUnpublishedChanges
                    ? 'Changes ready to deploy'
                    : 'Production live'}
                </span>
                {deployment?.deployed_at && (
                  <span className="deploy-pop__meta-time">
                    {formatRelativeDeployTime(deployment.deployed_at)}
                    {deployedCommit ? ` · ${deployedCommit.slice(0, 7)}` : ''}
                  </span>
                )}
              </div>
            </div>

            {/* Live Endpoints */}
            <div className="deploy-pop__section">
              <div className="deploy-pop__url-card">
                <button
                  type="button"
                  className="deploy-pop__url-open"
                  onClick={() => openExternalUrl(effectiveLiveUrl)}
                  title={effectiveLiveUrl}
                >
                  <span className="deploy-pop__url-host">{formatShortHost(effectiveLiveUrl)}</span>
                  <ExternalTinyGlyph />
                </button>
                <button
                  type="button"
                  className="deploy-pop__copy-btn"
                  onClick={() => handleCopy('live', effectiveLiveUrl)}
                  aria-label="Copy live URL"
                  title="Copy live URL"
                >
                  {copiedKey === 'live' ? <CheckGlyph /> : <CopyGlyph />}
                </button>
              </div>

              {deployment?.provider_url &&
                deployment.provider_url !== effectiveLiveUrl && (
                  <div className="deploy-pop__sub-url">
                    <span className="deploy-pop__sub-key">Default URL</span>
                    <button
                      type="button"
                      className="deploy-pop__sub-link"
                      onClick={() => openExternalUrl(deployment.provider_url)}
                    >
                      {formatShortHost(deployment.provider_url)} <ExternalTinyGlyph />
                    </button>
                  </div>
                )}

              {deployment?.backend_url &&
                deployment.backend_url !== effectiveLiveUrl && (
                  <div className="deploy-pop__sub-url">
                    <span className="deploy-pop__sub-key">Backend API</span>
                    <button
                      type="button"
                      className="deploy-pop__sub-link"
                      onClick={() => openExternalUrl(deployment.backend_url)}
                    >
                      {formatShortHost(deployment.backend_url)} <ExternalTinyGlyph />
                    </button>
                  </div>
                )}
            </div>

            {/* Platform Dashboards */}
            {dashboardEntries.length > 0 && (
              <>
                <div className="deploy-pop__divider" />
                <div className="deploy-pop__section">
                  <span className="deploy-pop__section-label">Platform Dashboards</span>
                  <div className="deploy-pop__list">
                    {dashboardEntries.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        className="deploy-pop__row"
                        onClick={() => openExternalUrl(item.url)}
                      >
                        <span className="deploy-pop__row-title">{item.label}</span>
                        <ExternalTinyGlyph />
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* Custom Domain Section */}
            <div className="deploy-pop__divider" />
            <div className="deploy-pop__section">
              <div className="deploy-pop__section-head">
                <span className="deploy-pop__section-label">
                  <GlobeGlyph />
                  <span>Custom Domain</span>
                </span>
                {customDomain && !isEditingDomain && (
                  <button
                    type="button"
                    className="deploy-pop__text-action"
                    onClick={() => {
                      setDomainInput(customDomain.domain || '');
                      setIsEditingDomain(true);
                    }}
                  >
                    Change
                  </button>
                )}
              </div>

              {!customDomain || isEditingDomain ? (
                <form className="deploy-pop__domain-form" onSubmit={handleDomainFormSubmit}>
                  <input
                    type="text"
                    className="deploy-pop__domain-input"
                    placeholder="app.yourdomain.com"
                    value={domainInput}
                    onChange={(e) => setDomainInput(e.target.value)}
                    spellCheck={false}
                    autoComplete="off"
                  />
                  <button
                    type="submit"
                    className="deploy-pop__domain-submit"
                    disabled={
                      isAgentRunning ||
                      !domainInput.trim().includes('.')
                    }
                  >
                    Connect
                  </button>
                  {isEditingDomain && (
                    <button
                      type="button"
                      className="deploy-pop__text-action"
                      onClick={() => setIsEditingDomain(false)}
                    >
                      Cancel
                    </button>
                  )}
                </form>
              ) : (
                <div className="deploy-pop__domain-status-box">
                  <div className="deploy-pop__domain-top">
                    <button
                      type="button"
                      className="deploy-pop__domain-name"
                      onClick={() => openExternalUrl(customDomain.url || `https://${customDomain.domain}`)}
                    >
                      <span>{customDomain.domain}</span>
                      <ExternalTinyGlyph />
                    </button>
                    <span
                      className={`deploy-pop__domain-pill ${
                        customDomain.status === 'active'
                          ? 'deploy-pop__domain-pill--green'
                          : 'deploy-pop__domain-pill--amber'
                      }`}
                    >
                      {customDomain.status === 'active'
                        ? 'SSL Active'
                        : customDomain.status === 'pending_ssl'
                        ? 'Provisioning SSL'
                        : 'Pending DNS'}
                    </span>
                  </div>

                  {customDomain.status !== 'active' && (
                    <>
                      {Array.isArray(customDomain.dns_records) &&
                        customDomain.dns_records.length > 0 && (
                          <div className="deploy-pop__dns-table">
                            <div className="deploy-pop__dns-caption">
                              Add at your DNS provider (click row to copy value):
                            </div>
                            {customDomain.dns_records.map((rec, idx) => {
                              const copyId = `dns-${idx}`;
                              return (
                                <button
                                  key={`${rec.type}-${rec.name}-${idx}`}
                                  type="button"
                                  className="deploy-pop__dns-row"
                                  onClick={() => handleCopy(copyId, rec.value)}
                                  title={`Copy ${rec.value}`}
                                >
                                  <span className="deploy-pop__dns-type">{rec.type}</span>
                                  <span className="deploy-pop__dns-name">{rec.name}</span>
                                  <span className="deploy-pop__dns-val">{rec.value}</span>
                                  <span className="deploy-pop__dns-copy">
                                    {copiedKey === copyId ? <CheckGlyph /> : <CopyGlyph />}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      <button
                        type="button"
                        className="deploy-pop__verify-btn"
                        disabled={isAgentRunning}
                        onClick={() =>
                          triggerDeployAction({
                            mode: 'verify_domain',
                            customDomain: customDomain.domain,
                          })
                        }
                      >
                        Verify DNS & SSL
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Footer Redeploy & Switch Platform */}
            <div className="deploy-pop__divider" />
            <div className="deploy-pop__footer">
              <button
                type="button"
                className="deploy-pop__btn-secondary"
                disabled={isAgentRunning}
                onClick={() => triggerDeployAction({ mode: 'reconfigure' })}
              >
                Switch platform
              </button>
              <button
                type="button"
                className="deploy-pop__btn-primary"
                disabled={isAgentRunning}
                onClick={() => triggerDeployAction({ mode: 'redeploy' })}
              >
                <CloudDeployGlyph />
                <span>{hasUnpublishedChanges ? 'Deploy updates' : 'Redeploy'}</span>
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
