import React, { useState, useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { API_BASE_URL } from '../config';
import './TabBar.css';
import ChromeTabBackground from './ui/ChromeTabBackground';

const DownloadIcon = () => (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

const CheckIcon = () => (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const SpinnerIcon = () => (
  <svg className="tab-bar__update-spin-icon" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" strokeOpacity="0.25" />
    <path d="M12 2a10 10 0 0 1 10 10" />
  </svg>
);

const AlertIcon = () => (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="8" x2="12" y2="12" />
    <line x1="12" y1="16" x2="12.01" y2="16" />
  </svg>
);


const SunDayIcon = () => (
  <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="10" cy="10" r="3.9" fill="currentColor" />
    <g stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <path d="M10 1.8v2M10 16.2v2M18.2 10h-2M3.8 10h-2" />
      <path d="M15.8 4.2l-1.4 1.4M5.6 14.4L4.2 15.8M15.8 15.8l-1.4-1.4M5.6 5.6L4.2 4.2" />
    </g>
  </svg>
);

const SunsetEveningIcon = () => (
  <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M5.5 12.8a4.5 4.5 0 0 1 9 0" fill="currentColor" />
    <g stroke="currentColor" strokeWidth="1.55" strokeLinecap="round">
      <path d="M10 3.2v2.1M15.8 6.6l-1.35 1.35M4.2 6.6l1.35 1.35" />
      <path d="M2.4 13.4h15.2" />
      <path d="M5.4 16.3h9.2" opacity="0.82" />
    </g>
  </svg>
);

const MoonNightIcon = () => (
  <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M15.6 12.8A6.15 6.15 0 0 1 7.2 4.4a6.15 6.15 0 1 0 8.4 8.4Z" fill="currentColor" />
    <path d="M14.8 3.5l.48 1.2 1.2.48-1.2.48-.48 1.2-.48-1.2-1.2-.48 1.2-.48z" fill="currentColor" />
  </svg>
);

const THEME_CYCLE = [
  { id: 'light', next: 'evening', title: 'Light mode — switch to Evening mode', icon: SunDayIcon },
  { id: 'evening', next: 'dark', title: 'Evening mode — switch to Dark mode', icon: SunsetEveningIcon },
  { id: 'dark', next: 'light', title: 'Dark mode — switch to Light mode', icon: MoonNightIcon },
];
export default function TabBar({
  tabs = [],
  activeTabId,
  isHomeActive = false,
  onSelectHome,
  onSelectTab,
  onCloseTab,
  onRefreshTab,
  onNewTab,
  theme = 'light',
  onSelectTheme,
  user = null,
  onSignOut = null,
}) {
  const [updateInfo, setUpdateInfo] = useState(null);
  const [updateStatus, setUpdateStatus] = useState('idle'); // 'idle' | 'updating' | 'ready' | 'error'
  const [updateStage, setUpdateStage] = useState('');
  const [updateError, setUpdateError] = useState('');
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef(null);
  const tabsScrollRef = useRef(null);

  useEffect(() => {
    if (!userMenuOpen) return;
    const handleClickOutside = (e) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [userMenuOpen]);
  useEffect(() => {
    const el = tabsScrollRef.current;
    if (!el) return;
    const handleWheel = (e) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  useEffect(() => {
    const el = tabsScrollRef.current;
    if (!el || isHomeActive || !activeTabId) return;
    const activeEl = el.querySelector('.tab-bar__tab--active');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }, [activeTabId, isHomeActive, tabs.length]);
  useEffect(() => {
    let isMounted = true;
    let pollInterval = null;

    const syncStatus = (status) => {
      if (!isMounted || !status) return;
      if (status.state === 'downloading') {
        setUpdateStatus('updating');
        setUpdateStage(`Downloading ${status.progress || 0}%`);
      } else if (status.state === 'extracting') {
        setUpdateStatus('updating');
        setUpdateStage('Extracting...');
      } else if (status.state === 'installing') {
        setUpdateStatus('updating');
        setUpdateStage('Installing...');
      } else if (status.state === 'ready') {
        setUpdateStatus('ready');
        setUpdateStage('');
        if (pollInterval) clearInterval(pollInterval);
      } else if (status.state === 'error') {
        setUpdateStatus('error');
        setUpdateError(status.error || 'Update failed');
        if (pollInterval) clearInterval(pollInterval);
      } else if (status.state === 'idle') {
        setUpdateStatus('idle');
        setUpdateStage('');
      }
    };

    const checkUpdates = async () => {
      try {
        const isDevQuery = typeof window !== 'undefined' && (window.location.search.includes('mockUpdate') || window.location.search.includes('devUpdate'));
        if (isDevQuery && isMounted) {
          setUpdateInfo((prev) => prev || {
            hasUpdate: true,
            latestVersion: 'Next',
            currentVersion: 'Current',
            releaseName: 'Dev Preview',
          });
        }

        const checkUrl = `${API_BASE_URL}/api/system/update/check${isDevQuery ? '?dev=1' : ''}`;
        const [checkRes, statusRes] = await Promise.all([
          fetch(checkUrl).catch(() => null),
          fetch(`${API_BASE_URL}/api/system/update/status`).catch(() => null),
        ]);

        if (checkRes && checkRes.ok) {
          const data = await checkRes.json();
          if (isMounted && data.hasUpdate) {
            setUpdateInfo(data);
          }
        }

        if (statusRes && statusRes.ok) {
          const status = await statusRes.json();
          if (status.state && status.state !== 'idle') {
            if (isMounted) {
              setUpdateInfo((prev) => prev || {
                hasUpdate: true,
                latestVersion: status.latestVersion,
                currentVersion: status.currentVersion,
              });
              syncStatus(status);
              if (['downloading', 'extracting', 'installing'].includes(status.state)) {
                pollInterval = setInterval(async () => {
                  try {
                    const pollRes = await fetch(`${API_BASE_URL}/api/system/update/status`);
                    if (pollRes.ok) {
                      const current = await pollRes.json();
                      syncStatus(current);
                    }
                  } catch {}
                }, 500);
              }
            }
          }
        }
      } catch {}
    };

    checkUpdates();
    const interval = setInterval(checkUpdates, 1000 * 60 * 60 * 2); // Every 2 hours
    return () => {
      isMounted = false;
      clearInterval(interval);
      if (pollInterval) clearInterval(pollInterval);
    };
  }, []);

  const handleApplyUpdate = async () => {
    if (updateStatus === 'updating') return;
    if (updateStatus === 'ready') {
      if (window.crbnDesktop?.restartApp) {
        window.crbnDesktop.restartApp();
      } else {
        window.location.reload();
      }
      return;
    }

    setUpdateStatus('updating');
    setUpdateStage('Starting update...');
    setUpdateError('');

    try {
      const isDevQuery = typeof window !== 'undefined' && (window.location.search.includes('mockUpdate') || window.location.search.includes('devUpdate'));
      const applyUrl = `${API_BASE_URL}/api/system/update/apply${isDevQuery ? '?dev=1' : ''}`;
      const res = await fetch(applyUrl, { method: 'POST' });
      const data = await res.json();
      if (!data.success && !data.status) {
        setUpdateStatus('error');
        setUpdateError(data.error || data.message || 'Update failed');
        return;
      }

      // Poll status until ready or error
      const pollInterval = setInterval(async () => {
        try {
          const statusRes = await fetch(`${API_BASE_URL}/api/system/update/status`);
          if (!statusRes.ok) return;
          const status = await statusRes.json();
          if (status.state === 'downloading') {
            setUpdateStage(`Downloading ${status.progress || 0}%`);
          } else if (status.state === 'extracting') {
            setUpdateStage('Extracting...');
          } else if (status.state === 'installing') {
            setUpdateStage('Installing...');
          } else if (status.state === 'ready') {
            clearInterval(pollInterval);
            setUpdateStatus('ready');
          } else if (status.state === 'error') {
            clearInterval(pollInterval);
            setUpdateStatus('error');
            setUpdateError(status.error || 'Update failed');
          }
        } catch {}
      }, 500);
    } catch (err) {
      setUpdateStatus('error');
      setUpdateError(err.message || 'Network error');
    }
  };

  const handleDevCycleState = (e) => {
    if (import.meta.env.DEV) {
      e.preventDefault();
      const states = ['idle', 'updating', 'ready', 'error'];
      const nextIdx = (states.indexOf(updateStatus) + 1) % states.length;
      const nextState = states[nextIdx];
      setUpdateStatus(nextState);
      if (nextState === 'updating') setUpdateStage('Downloading 42%');
      if (nextState === 'error') setUpdateError('Simulated error for styling test');
      if (!updateInfo) setUpdateInfo({ latestVersion: 'Next', currentVersion: 'Current' });
    }
  };
  return (
    <div className="tab-bar">
      <div className="tab-bar__left">
        {/* Pinned Home / Projects Tab */}
        <button
          type="button"
          className={`tab-bar__tab tab-bar__tab--home ${isHomeActive ? 'tab-bar__tab--active' : ''}`}
          onClick={onSelectHome}
          title="Projects / Welcome Screen"
          aria-label="Home"
        >
          {isHomeActive && <ChromeTabBackground />}
          <span className="tab-bar__tab-inner">
            <div className="tab-bar__tab-icon">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path>
                <polyline points="9 22 9 12 15 12 15 22"></polyline>
              </svg>
            </div>
            <span className="tab-bar__tab-name">Home</span>
          </span>
        </button>

        {/* Project Tabs Scrollable Row */}
        <div className="tab-bar__tabs-scroll" ref={tabsScrollRef}>
          {tabs.map((tab) => {
            const isActive = !isHomeActive && tab.id === activeTabId;
            const isGenerating = tab.agentStatus === 'generating' || tab.agentStatus === 'retrying';
            const isAwaiting = tab.agentStatus === 'awaiting_human';
            return (
              <div
                key={tab.id}
                className={`tab-bar__tab ${isActive ? 'tab-bar__tab--active' : ''}`}
                onClick={() => onSelectTab(tab.id)}
                title={tab.projectName || 'Project'}
              >
                {isActive && <ChromeTabBackground />}
                <span className="tab-bar__tab-inner">
                  <div className="tab-bar__tab-icon">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                      <polyline points="14 2 14 8 20 8"></polyline>
                    </svg>
                  </div>
                  <span className="tab-bar__tab-name">
                    {tab.projectName || 'Untitled'}
                  </span>
                </span>

                {/* Status Indicator Dot */}
                <div className="tab-bar__tab-status">
                  {tab.isConnected === false ? (
                    <span className="tab-bar__status-dot tab-bar__status-dot--offline" title="Agent is disconnected" />
                  ) : isGenerating ? (
                    <span className="tab-bar__status-dot tab-bar__status-dot--generating" title="Agent is working..." />
                  ) : isAwaiting ? (
                    <span className="tab-bar__status-dot tab-bar__status-dot--awaiting" title="Waiting for user input" />
                  ) : null}
                </div>

                {/* Refresh Tab Button */}
                <button
                  type="button"
                  className={`tab-bar__tab-refresh ${tab.isRefreshing ? 'tab-bar__tab-refresh--spinning' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRefreshTab?.(tab.id);
                  }}
                  title="Refresh tab & reconnect session"
                  aria-label={`Refresh ${tab.projectName}`}
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
                  </svg>
                </button>

                <button
                  type="button"
                  className="tab-bar__tab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  title="Close tab"
                  aria-label={`Close ${tab.projectName}`}
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18"></line>
                    <line x1="6" y1="6" x2="18" y2="18"></line>
                  </svg>
                </button>

              </div>
            );
          })}

          <button
            type="button"
            className="tab-bar__new-btn"
            onClick={onNewTab}
            title="Open or create project (+)"
            aria-label="New Project"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19"></line>
              <line x1="5" y1="12" x2="19" y2="12"></line>
            </svg>
          </button>
        </div>
      </div>

      <div className="tab-bar__right">
        {(() => {
          const currentTheme = THEME_CYCLE.find((t) => t.id === theme) || THEME_CYCLE[0];
          const ThemeIcon = currentTheme.icon;
          return (
            <button
              type="button"
              className="tab-bar__theme-toggle"
              data-theme-mode={currentTheme.id}
              onClick={() => onSelectTheme?.(currentTheme.next)}
              title={currentTheme.title}
              aria-label={currentTheme.title}
            >
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={currentTheme.id}
                  className="tab-bar__theme-icon"
                  initial={{ opacity: 0, rotate: -65, scale: 0.55, y: 3 }}
                  animate={{ opacity: 1, rotate: 0, scale: 1, y: 0 }}
                  exit={{ opacity: 0, rotate: 65, scale: 0.55, y: -3 }}
                  transition={{ type: 'spring', stiffness: 440, damping: 28 }}
                >
                  <ThemeIcon />
                </motion.span>
              </AnimatePresence>
            </button>
          );
        })()}
        {user && (
          <div className="tab-bar__user-wrap" ref={userMenuRef}>
            <button
              type="button"
              className="tab-bar__user-btn"
              onClick={() => setUserMenuOpen((o) => !o)}
              title={user.email || user.name || 'Account'}
              aria-label="Account menu"
              aria-expanded={userMenuOpen}
            >
              {user.avatarUrl ? (
                <img src={user.avatarUrl} alt="" className="tab-bar__user-avatar" />
              ) : (
                <span className="tab-bar__user-initial">
                  {(user.name || user.email || 'U').trim().charAt(0).toUpperCase()}
                </span>
              )}
            </button>
            {userMenuOpen && (
              <div className="tab-bar__user-menu" role="menu">
                <div className="tab-bar__user-info">
                  {user.name && <div className="tab-bar__user-name">{user.name}</div>}
                  <div className="tab-bar__user-email">{user.email}</div>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="tab-bar__signout-btn"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onSignOut?.();
                  }}
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        )}
        {updateInfo && (
            <button
              type="button"
              className={`tab-bar__update-btn tab-bar__update-btn--${updateStatus}`}
              onClick={handleApplyUpdate}
              onContextMenu={handleDevCycleState}
              title={updateError || (updateStatus === 'ready' ? 'Restart to apply update' : (import.meta.env.DEV ? `Update to v${updateInfo.latestVersion} (Right-click to cycle styles in dev)` : `Update to v${updateInfo.latestVersion}`))}
              aria-label={`Software Update ${updateInfo.latestVersion}`}
            >
              {updateStatus === 'idle' && (
                <>
                  <span className="tab-bar__update-dot" />
                  <DownloadIcon />
                  <span>Update to v{updateInfo.latestVersion}</span>
                </>
              )}
              {updateStatus === 'updating' && (
                <>
                  <SpinnerIcon />
                  <span>{updateStage || 'Updating...'}</span>
                </>
              )}
              {updateStatus === 'ready' && (
                <>
                  <CheckIcon />
                  <span>Restart to apply</span>
                </>
              )}
              {updateStatus === 'error' && (
                <>
                  <AlertIcon />
                  <span>Update failed (retry)</span>
                </>
              )}
            </button>
          )}
      </div>
    </div>
  );
}
