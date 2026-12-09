import { API_BASE_URL } from '../config';
import { getAgentaSessionHeaders } from '../lib/agenta-session';
import { useState, useEffect, useRef, useMemo, useCallback, lazy, Suspense } from 'react';
import DepartmentDock from './company/DepartmentDock';
import DeployStatusControl from './DeployStatusControl';
import './PreviewPanel.css';
const CodeExplorerView = lazy(() => import('./CodeExplorerView'));
const DepartmentDashboardView = lazy(() => import('./company/DepartmentDashboardView'));
// Compact 16x16 toolbar icons (rendered at 13px)
const IconPreview = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M1.5 8s2.35-4.5 6.5-4.5S14.5 8 14.5 8s-2.35 4.5-6.5 4.5S1.5 8 1.5 8Z" />
    <circle cx="8" cy="8" r="2" />
  </svg>
);

const IconCode = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="10.5 11.5 14 8 10.5 4.5" />
    <polyline points="5.5 4.5 2 8 5.5 11.5" />
  </svg>
);

const IconDesktop = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="1.75" y="2.5" width="12.5" height="8.5" rx="1.5" />
    <path d="M5.5 13.5h5" />
    <path d="M8 11v2.5" />
  </svg>
);

const IconTablet = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="1.75" width="10" height="12.5" rx="1.7" />
    <path d="M7.25 12h1.5" />
  </svg>
);

const IconMobile = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4.5" y="1.75" width="7" height="12.5" rx="1.6" />
    <circle cx="8" cy="12" r="0.65" fill="currentColor" stroke="none" />
  </svg>
);

const IconReload = ({ spinning = false }) => (
  <svg
    viewBox="0 0 16 16"
    width="13"
    height="13"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.55"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={spinning ? 'preview-sooth__icon-spin' : undefined}
    aria-hidden="true"
  >
    <path d="M13.5 8a5.5 5.5 0 1 1-1.45-3.72" />
    <path d="M13.5 2.5v2.75h-2.75" />
  </svg>
);

const IconExternal = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 8.75v3.5a1.5 1.5 0 0 1-1.5 1.5H3.75a1.5 1.5 0 0 1-1.5-1.5V5.5A1.5 1.5 0 0 1 3.75 4h3.5" />
    <path d="M9.75 2.25h4v4" />
    <path d="M7 9l6.75-6.75" />
  </svg>
);

const CanvasStudioGlyph = () => (
  <svg viewBox="0 0 48 48" width="44" height="44" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinecap="round" strokeLinejoin="round">
    <rect x="6" y="8" width="36" height="26" rx="4" />
    <path d="M14 26l7-7 8 8 5-5 8 8" />
    <circle cx="16" cy="16" r="2.5" />
    <path d="M18 38l6-4 6 4" />
    <line x1="24" y1="34" x2="24" y2="42" />
  </svg>
);

const BASE_PRESETS = [
  { id: 'desktop', label: 'Desktop', width: 1280, height: 800, canRotate: false },
  { id: 'tablet', label: 'Tablet', width: 768, height: 1024, canRotate: true },
  { id: 'mobile', label: 'Mobile', width: 375, height: 667, canRotate: true },
];

const IPHONE_PRESET = { id: 'mobile', label: 'iPhone 16 Pro', width: 393, height: 852, canRotate: true };

export default function PreviewPanel({
  projectName,
  previewData,
  _onStopPreview,
  lastChangeTimestamp,
  template,
  isAgentRunning = false,
  runningDepartments = {},
  activeDepartment: controlledDepartment,
  onSelectDepartment: onSelectControlledDepartment,
  selectedAgentId = null,
  onSelectAgentId = null,
  onNavigateToAgent = null,
  dashboardUpdateSignal = null,
  selectedModel = null,
  reasoningEffort = null,
  onSelectReasoningEffort = null,
  models = [],
  providers = [],
  onRefreshModels = null,
  onOpenModelSelector = null,
  onSendTaskToEngineering = null,
  agentSpecSyncEvent = null,
  onAgentSpecSynced = null,
  openFileRequest = null,
  deployment = null,
  liveUrl = null,
  latestCheckpointCommit = null,
  isDeploying = false,
  onDeployProject = null,
}) {
  const isMobileApp = template === 'mobile_expo' || template?.includes('mobile');
  const [frameKey, setFrameKey] = useState(0);
  const [isServerReady, setIsServerReady] = useState(false);
  const [isBackendReady, setIsBackendReady] = useState(false);
  const [isReloading, setIsReloading] = useState(false);
  const [companyData, setCompanyData] = useState(null);
  const [blackboardMetrics, setBlackboardMetrics] = useState(null);
  const [unreadDepts, setUnreadDepts] = useState({});
  const [internalDepartment, setInternalDepartment] = useState('engineering');

  const activeDepartment = controlledDepartment || internalDepartment;
  const handleSelectDepartment = useCallback(
    (deptId) => {
      setInternalDepartment(deptId);
      onSelectControlledDepartment?.(deptId);
      setUnreadDepts((prev) => {
        if (!prev[deptId]) return prev;
        const next = { ...prev };
        delete next[deptId];
        return next;
      });
    },
    [onSelectControlledDepartment]
  );
  const canvasRef = useRef(null);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });

  const [viewMode, setViewMode] = useState(() => {
    try {
      return localStorage.getItem('80degrees_view_mode') || 'preview';
    } catch {
      return 'preview';
    }
  });

  const [viewportMode, setViewportMode] = useState(() => {
    return isMobileApp ? 'mobile' : 'desktop';
  });

  // Auto-default to the appropriate viewport mode for the active template
  useEffect(() => {
    if (isMobileApp) {
      setViewportMode('mobile');
    } else {
      setViewportMode('desktop');
    }
  }, [isMobileApp, projectName]);
  // Fetch or background-initialize company workspace for current project
  useEffect(() => {
    if (!projectName) {
      setCompanyData(null);
      setBlackboardMetrics(null);
      return;
    }
    let isMounted = true;
    (async () => {
      try {
        const sessionHeaders = await getAgentaSessionHeaders();
        const res = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company`,
          { headers: sessionHeaders }
        );
        if (!res.ok && res.status !== 404) {
          if (isMounted) setCompanyData(null);
          return;
        }
        const data = res.ok ? await res.json() : { exists: false };
        if (data.exists && data.company) {
          if (isMounted) {
            setCompanyData(data.company);
            if (data.company.blackboardMetrics) {
              setBlackboardMetrics(data.company.blackboardMetrics);
            }
          }
          return;
        }
        const formattedName = projectName
          .split(/[-_]+/)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ');
        const initRes = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...sessionHeaders,
            },
            body: JSON.stringify({
              name: formattedName,
              tagline: `Autonomous business for ${formattedName}`,
            }),
          }
        );
        if (initRes.ok && isMounted) {
          const initData = await initRes.json();
          if (initData?.company) {
            setCompanyData(initData.company);
          }
        }
      } catch {
        if (isMounted) setCompanyData(null);
      }
    })();
    return () => {
      isMounted = false;
    };
  }, [projectName]);

  // Mark unread dot on department squircle when live update arrives while viewing another stage
  useEffect(() => {
    const updatedDept = dashboardUpdateSignal?.department;
    if (!updatedDept || updatedDept === activeDepartment) return;
    setUnreadDepts((prev) => ({ ...prev, [updatedDept]: true }));
  }, [dashboardUpdateSignal, activeDepartment]);

  const departmentStates = useMemo(() => {
    const pendingApprovals = Number(
      blackboardMetrics?.pendingApprovals ??
        companyData?.blackboardMetrics?.pendingApprovals ??
        0
    );
    return {
      hq: {
        badge: pendingApprovals,
        isRunning: Boolean(runningDepartments.hq),
        hasUnread: Boolean(unreadDepts.hq),
      },
      engineering: {
        isRunning: Boolean(isAgentRunning || runningDepartments.engineering),
      },
      product: {
        isRunning: Boolean(runningDepartments.product),
        hasUnread: Boolean(unreadDepts.product),
      },
      growth: {
        isRunning: Boolean(runningDepartments.growth),
        hasUnread: Boolean(unreadDepts.growth),
      },
      sales: {
        isRunning: Boolean(runningDepartments.sales),
        hasUnread: Boolean(unreadDepts.sales),
      },
      support: {
        isRunning: Boolean(runningDepartments.support),
        hasUnread: Boolean(unreadDepts.support),
      },
      finance: {
        isRunning: Boolean(runningDepartments.finance),
        hasUnread: Boolean(unreadDepts.finance),
      },
    };
  }, [
    blackboardMetrics,
    companyData?.blackboardMetrics,
    unreadDepts,
    isAgentRunning,
    runningDepartments,
  ]);

  // Track canvas size for smooth device fitting
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect) {
          setCanvasSize({
            width: entry.contentRect.width,
            height: entry.contentRect.height,
          });
        }
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, [viewMode]);

  const handleSelectMode = useCallback((mode) => {
    setViewMode(mode);
    try {
      localStorage.setItem('80degrees_view_mode', mode);
    } catch {}
  }, []);

  const handleSelectViewport = useCallback((mode) => {
    setViewportMode(mode);
    try {
      localStorage.setItem('80degrees_viewport_mode', mode);
    } catch {}
  }, []);

  // When a file link is clicked in Engineering chat, switch to Code Inspector view
  useEffect(() => {
    if (!openFileRequest?.path) return;
    if (activeDepartment === 'engineering' && viewMode !== 'code') {
      handleSelectMode('code');
    }
  }, [openFileRequest, activeDepartment, viewMode, handleSelectMode]);

  // Server-side TCP Port Health Polling (zero browser ERR_CONNECTION_REFUSED or 404 console spam)
  useEffect(() => {
    const frontendUrl = previewData?.url || '';
    const backendUrl = previewData?.backend_url || '';
    const backendPort = previewData?.backend_port || '';

    if (!frontendUrl && !backendPort && !backendUrl) {
      setIsServerReady(false);
      setIsBackendReady(false);
      return;
    }

    let isMounted = true;
    let timerId = null;
    if (!frontendUrl) setIsServerReady(false);
    if (!backendPort && !backendUrl) setIsBackendReady(false);

    const runProbe = async () => {
      if (!isMounted) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        timerId = setTimeout(runProbe, 4000);
        return;
      }
      let allConfiguredReady = false;
      try {
        const params = new URLSearchParams();
        if (frontendUrl) params.set('frontendUrl', frontendUrl);
        if (backendUrl) params.set('backendUrl', backendUrl);
        if (backendPort) params.set('backendPort', String(backendPort));
        const res = await fetch(`${API_BASE_URL}/api/preview/probe?${params.toString()}`, {
          cache: 'no-store',
        });
        if (res.ok && isMounted) {
          const data = await res.json();
          const fReady = Boolean(frontendUrl && data?.frontendReady);
          const bReady = Boolean((backendPort || backendUrl) && data?.backendReady);
          setIsServerReady(fReady);
          setIsBackendReady(bReady);
          allConfiguredReady =
            (!frontendUrl || fReady) && (!(backendPort || backendUrl) || bReady);
        }
      } catch {
        // CRBN backend restarting; retry gently without touching preview ports directly
      }
      if (isMounted) {
        timerId = setTimeout(runProbe, allConfiguredReady ? 5000 : 800);
      }
    };

    runProbe();

    return () => {
      isMounted = false;
      clearTimeout(timerId);
    };
  }, [previewData?.url, previewData?.backend_port, previewData?.backend_url]);

  // Live Auto-Reload when AI agent writes/edits code or tab is refreshed
  useEffect(() => {
    if (!lastChangeTimestamp) return;

    setIsReloading(true);
    setFrameKey((k) => k + 1);
    const timer = setTimeout(() => setIsReloading(false), 500);

    return () => clearTimeout(timer);
  }, [lastChangeTimestamp]);

  const handleOpenExternal = useCallback(() => {
    if (!previewData?.url) return;
    if (typeof window !== 'undefined' && window.require) {
      try {
        const { shell } = window.require('electron');
        if (shell && shell.openExternal) {
          shell.openExternal(previewData.url);
          return;
        }
      } catch (e) {
        console.warn('Could not load electron shell', e);
      }
    }
    window.open(previewData.url, '_blank', 'noopener,noreferrer');
  }, [previewData?.url]);

  const handleManualReload = useCallback(() => {
    setIsReloading(true);
    setFrameKey((k) => k + 1);
    setTimeout(() => setIsReloading(false), 450);
  }, []);


  // Dimensions & scale calculation (clean fitting without auto-fit toggle)
  const currentConfig = useMemo(() => {
    const raw = isMobileApp
      ? IPHONE_PRESET
      : BASE_PRESETS.find((p) => p.id === viewportMode) || BASE_PRESETS[0];

    const w = raw.width;
    const h = raw.height;

    let scale = 1;
    if (canvasSize.width > 0 && canvasSize.height > 0) {
      const availW = Math.max(100, canvasSize.width - (isMobileApp ? 64 : 48));
      const availH = Math.max(100, canvasSize.height - (isMobileApp ? 72 : 48));
      const scaleW = availW / w;
      const scaleH = availH / h;
      scale = Math.min(1, scaleW, scaleH);
      scale = Math.max(0.3, Number(scale.toFixed(3)));
    }

    return {
      ...raw,
      width: w,
      height: h,
      dims: `${w} × ${h}`,
      scale,
    };
  }, [isMobileApp, viewportMode, canvasSize]);

  const runtimeStatusTitle = useMemo(() => {
    if (!previewData) return '';
    const frontStatus = isServerReady
      ? `Frontend active on :${previewData.port}`
      : `Starting frontend on :${previewData.port}…`;
    if (!previewData.backend_port) return frontStatus;
    const apiStatus = isBackendReady
      ? `API active on :${previewData.backend_port}`
      : `Starting API on :${previewData.backend_port}…`;
    return `${frontStatus} • ${apiStatus}`;
  }, [previewData, isServerReady, isBackendReady]);

  const isRuntimeHealthy =
    Boolean(previewData) &&
    isServerReady &&
    (!previewData?.backend_port || isBackendReady);

  // Clean empty state with sanctuary card
  if (!previewData && !projectName) {
    return (
      <div className="preview-sooth preview-sooth--empty">
        <div className="preview-sooth__viewport preview-sooth__viewport--empty">
          <div className="preview-sooth__sanctuary">
            <div className="preview-sooth__sanctuary-icon">
              <CanvasStudioGlyph />
            </div>
            <h3 className="preview-sooth__sanctuary-title">Creative Canvas</h3>
            <p className="preview-sooth__sanctuary-desc">
              Your live design preview will illuminate here as soon as you open a workspace or start crafting.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="preview-sooth">
      {/* Dedicated Vertical Apple OS Department Dock (HQ Parent + 6 Departments) */}
      {projectName && (
        <DepartmentDock
          activeDepartment={activeDepartment}
          onSelectDepartment={handleSelectDepartment}
          departmentStates={departmentStates}
        />
      )}

      <div className="preview-sooth__stage-shell">
      {activeDepartment !== 'engineering' ? (
        <Suspense fallback={<div className="preview-sooth__calm-state" />}>
        <DepartmentDashboardView
          projectName={projectName}
          department={activeDepartment}
          companyData={companyData}
          selectedAgentId={selectedAgentId}
          onSelectAgentId={onSelectAgentId}
          onNavigateToAgent={onNavigateToAgent}
          dashboardUpdateSignal={dashboardUpdateSignal}
          selectedModel={selectedModel}
          reasoningEffort={reasoningEffort}
          onSelectReasoningEffort={onSelectReasoningEffort}
          models={models}
          providers={providers}
          onRefreshModels={onRefreshModels}
          onOpenModelSelector={onOpenModelSelector}
          onSelectDepartment={handleSelectDepartment}
          onBlackboardMetricsUpdate={setBlackboardMetrics}
          onSendTaskToEngineering={onSendTaskToEngineering}
          agentSpecSyncEvent={agentSpecSyncEvent}
          onAgentSpecSynced={onAgentSpecSynced}
          openFileRequest={openFileRequest}
        />
        </Suspense>
      ) : (
        <>
      <div className="preview-sooth__top-bar">
        <div className="preview-sooth__top-bar-left">
          <div className="preview-sooth__icon-group" role="group" aria-label="View mode">
            <button
              type="button"
              className={`preview-sooth__icon-seg ${viewMode === 'preview' ? 'is-active' : ''}`}
              onClick={() => handleSelectMode('preview')}
              aria-pressed={viewMode === 'preview'}
              aria-label="Live Preview"
              title="Live Preview"
            >
              <IconPreview />
            </button>
            <button
              type="button"
              className={`preview-sooth__icon-seg ${viewMode === 'code' ? 'is-active' : ''}`}
              onClick={() => handleSelectMode('code')}
              aria-pressed={viewMode === 'code'}
              aria-label="Code Inspector"
              title="Code Inspector"
            >
              <IconCode />
            </button>
          </div>
          {previewData && (
            <span
              className="preview-sooth__status-indicator"
              role="status"
              aria-label={runtimeStatusTitle}
              title={runtimeStatusTitle}
            >
              <span
                className={`preview-sooth__badge-dot ${!isRuntimeHealthy ? 'preview-sooth__badge-dot--booting' : ''}`}
              />
            </span>
          )}
        </div>
        <div className="preview-sooth__top-bar-right">
          {viewMode === 'preview' && !isMobileApp && previewData && (
            <div className="preview-sooth__icon-group" role="group" aria-label="Viewport size">
              <button
                type="button"
                className={`preview-sooth__icon-seg ${viewportMode === 'desktop' ? 'is-active' : ''}`}
                onClick={() => handleSelectViewport('desktop')}
                aria-pressed={viewportMode === 'desktop'}
                aria-label="Desktop viewport"
                title="Desktop"
              >
                <IconDesktop />
              </button>
              <button
                type="button"
                className={`preview-sooth__icon-seg ${viewportMode === 'tablet' ? 'is-active' : ''}`}
                onClick={() => handleSelectViewport('tablet')}
                aria-pressed={viewportMode === 'tablet'}
                aria-label="Tablet viewport"
                title="Tablet (768 × 1024)"
              >
                <IconTablet />
              </button>
              <button
                type="button"
                className={`preview-sooth__icon-seg ${viewportMode === 'mobile' ? 'is-active' : ''}`}
                onClick={() => handleSelectViewport('mobile')}
                aria-pressed={viewportMode === 'mobile'}
                aria-label="Mobile viewport"
                title="Mobile (375 × 667)"
              >
                <IconMobile />
              </button>
            </div>
          )}
          {previewData?.url && (
            <>
              {viewMode === 'preview' && (
                <button
                  type="button"
                  className="preview-sooth__icon-btn"
                  onClick={handleManualReload}
                  aria-label="Reload preview"
                  title="Reload preview"
                >
                  <IconReload spinning={isReloading} />
                </button>
              )}
              <button
                type="button"
                className="preview-sooth__icon-btn"
                onClick={handleOpenExternal}
                aria-label="Open in browser"
                title="Open in browser"
              >
                <IconExternal />
              </button>
            </>
          )}
          {projectName && (
            <DeployStatusControl
              deployment={deployment}
              liveUrl={liveUrl}
              latestCheckpointCommit={latestCheckpointCommit}
              isAgentRunning={isAgentRunning}
              isDeploying={isDeploying}
              onDeploy={onDeployProject}
            />
          )}
        </div>
      </div>
      {/* Main Sanctuary: Viewport / Code Inspector */}
      <div className="preview-sooth__viewport">
        {viewMode === 'code' ? (
          <div className="preview-sooth__body">
            <Suspense fallback={<div className="preview-sooth__calm-state" />}>
              <CodeExplorerView
                projectName={projectName}
                lastChangeTimestamp={lastChangeTimestamp}
                requestedFile={openFileRequest}
              />
            </Suspense>
          </div>
        ) : (
          <div
            ref={canvasRef}
            className={`preview-sooth__canvas ${viewportMode !== 'desktop' ? 'preview-sooth__canvas--framed' : ''}`}
          >
            {!previewData ? (
              <div className="preview-sooth__calm-state">
                <div className="preview-sooth__calm-icon"><CanvasStudioGlyph /></div>
                <div className="preview-sooth__calm-title">Dev Server Inactive</div>
                <div className="preview-sooth__calm-subtitle">
                  Switch to <strong>Code</strong> mode to inspect files or launch your project.
                </div>
              </div>
            ) : !isServerReady ? (
              <div className="preview-sooth__calm-state">
                <div className="preview-sooth__breathing-halo">
                  <div className="preview-sooth__halo-ring" />
                  <div className="preview-sooth__halo-core" />
                </div>
                <div className="preview-sooth__calm-title">Warming up preview</div>
                <div className="preview-sooth__calm-subtitle">
                  Connecting dev runtime on port <code>:{previewData.port}</code>
                </div>
              </div>
) : !isMobileApp && viewportMode === 'desktop' ? (
              <iframe
                key={frameKey}
                src={previewData.url}
                className="preview-sooth__frame preview-sooth__frame--fluid"
                title="Live Application Preview"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-pointer-lock"
                allow="cross-origin-isolated; autoplay"
              />
) : (
              <div className="preview-sooth__stage">
                <div
                  className={`preview-sooth__chassis ${
                    isMobileApp ? 'preview-sooth__chassis--iphone' : ''
                  }`}
                  style={{
                    width: `${currentConfig.width}px`,
                    height: `${currentConfig.height}px`,
                    transform: `scale(${currentConfig.scale})`,
                    transformOrigin: 'top center',
                  }}
                >
                  {isMobileApp && (
                    <>
                      {/* Physical Side Buttons */}
                      <div className="preview-sooth__iphone-btn-action" aria-hidden="true" />
                      <div className="preview-sooth__iphone-btn-vol-up" aria-hidden="true" />
                      <div className="preview-sooth__iphone-btn-vol-down" aria-hidden="true" />
                      <div className="preview-sooth__iphone-btn-power" aria-hidden="true" />

                      {/* Top Bezel: Dynamic Island */}
                      <div className="preview-sooth__iphone-island" aria-hidden="true">
                        <div className="preview-sooth__iphone-camera-dot" />
                        <div className="preview-sooth__iphone-sensor-dot" />
                      </div>

                      {/* Bottom Bezel: Home Indicator Bar */}
                      <div className="preview-sooth__iphone-home-bar" aria-hidden="true" />
                    </>
                  )}

                  <iframe
                    key={frameKey}
                    src={previewData.url}
                    className="preview-sooth__frame preview-sooth__frame--contained"
                    title="Live Application Preview"
                    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-pointer-lock"
                    allow="cross-origin-isolated; autoplay"
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

        </>
      )}
      </div>
    </div>
  );
}
