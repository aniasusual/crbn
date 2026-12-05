import { useState, useEffect, useCallback, useMemo } from 'react';
import { API_BASE_URL } from '../../config';
import { getAgentaSessionHeaders } from '../../lib/agenta-session';
import {
  cleanHumanText,
  cleanLeadCompanyName,
  parseStatusCell,
} from '../../lib/dashboard-distiller';

function stripProtocol(url) {
  if (!url || typeof url !== 'string') return '';
  return url.trim().replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

export default function DepartmentOpsPanels({
  projectName,
  department,
  mode = 'default',
  hasCuratedPipeline = false,
}) {
  const [truth, setTruth] = useState(null);
  const [liveUrlInput, setLiveUrlInput] = useState('');
  const [editingUrl, setEditingUrl] = useState(false);
  const [savingUrl, setSavingUrl] = useState(false);
  const [urlNotice, setUrlNotice] = useState(null);

  const [releaseOverview, setReleaseOverview] = useState(null);
  const [togglingAutoCommit, setTogglingAutoCommit] = useState(false);
  const [runningRelease, setRunningRelease] = useState(false);
  const [releaseNotice, setReleaseNotice] = useState(null);

  const [governance, setGovernance] = useState(null);
  const [leads, setLeads] = useState(null);
  const [leadsExpanded, setLeadsExpanded] = useState(false);
  const [crmDrawerOpen, setCrmDrawerOpen] = useState(false);
  const [leadsQuery, setLeadsQuery] = useState('');
  const [campaigns, setCampaigns] = useState(null);

  const isHq = department === 'hq';
  const isFinance = department === 'finance';
  const isSales = department === 'sales';
  const isGrowth = department === 'growth';

  const loadPanels = useCallback(async () => {
    if (!projectName) return;
    const base = `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company`;
    try {
      const headers = await getAgentaSessionHeaders();
      const jobs = [];

      if (isHq) {
        jobs.push(
          fetch(`${base}/product-truth`, { headers })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d) {
                setTruth(d);
                setLiveUrlInput(d.live_url || '');
              }
            })
            .catch(() => {}),
          fetch(`${base}/releases`, { headers })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d) setReleaseOverview(d);
            })
            .catch(() => {})
        );
      }

      if (isHq || isFinance) {
        jobs.push(
          fetch(`${base}/governance`, { headers })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d) setGovernance(d);
            })
            .catch(() => {})
        );
      }

      if (isSales) {
        jobs.push(
          fetch(`${base}/leads`, { headers })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d && Array.isArray(d.leads)) setLeads(d.leads);
            })
            .catch(() => {})
        );
      }

      if (isGrowth) {
        jobs.push(
          fetch(`${base}/ads/campaigns`, { headers })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d && Array.isArray(d.campaigns)) setCampaigns(d.campaigns);
            })
            .catch(() => {})
        );
      }

      await Promise.all(jobs);
    } catch {}
  }, [projectName, isHq, isFinance, isSales, isGrowth]);

  useEffect(() => {
    setEditingUrl(false);
    setUrlNotice(null);
    setReleaseNotice(null);
    setLeadsExpanded(false);
    setCrmDrawerOpen(false);
    setLeadsQuery('');
    loadPanels();
  }, [loadPanels, department]);

  const handleSaveLiveUrl = async (e) => {
    e.preventDefault();
    if (!projectName || savingUrl) return;
    setSavingUrl(true);
    setUrlNotice(null);
    try {
      const headers = await getAgentaSessionHeaders();
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/live-url`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ live_url: liveUrlInput.trim() || null }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUrlNotice({ ok: false, text: data.detail || 'Could not update URL.' });
      } else {
        setEditingUrl(false);
        setUrlNotice({
          ok: true,
          text: data.live_url ? 'Deployment URL saved.' : 'Reverted to local preview.',
        });
        await loadPanels();
      }
    } finally {
      setSavingUrl(false);
    }
  };

  const handleToggleAutoCommit = async () => {
    if (!projectName || togglingAutoCommit) return;
    setTogglingAutoCommit(true);
    setReleaseNotice(null);
    try {
      const headers = await getAgentaSessionHeaders();
      const nextVal = !releaseOverview?.auto_trigger_on_commit;
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/releases/settings`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ autoTriggerOnCommit: nextVal }),
        }
      );
      if (res.ok) {
        await loadPanels();
      }
    } finally {
      setTogglingAutoCommit(false);
    }
  };

  const handleTriggerReleaseNotes = async () => {
    if (!projectName || runningRelease) return;
    setRunningRelease(true);
    setReleaseNotice(null);
    try {
      const headers = await getAgentaSessionHeaders();
      const res = await fetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/releases/generate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setReleaseNotice('Release notes queued.');
      } else {
        setReleaseNotice(data?.dispatch?.error || data?.detail || 'Could not start release.');
      }
    } finally {
      setRunningRelease(false);
    }
  };

  const filteredLeads = useMemo(() => {
    if (!Array.isArray(leads)) return [];
    const q = leadsQuery.trim().toLowerCase();
    if (!q) return leads;
    return leads.filter((l) => {
      const hay = `${l.company || ''} ${l.domain || ''} ${l.contact_email || ''} ${l.contact_name || ''} ${l.stage || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [leads, leadsQuery]);

  if (!projectName) return null;

  const depStatus = truth?.deployment?.status || 'none';
  const liveHref = truth?.live_url || truth?.deployment?.url || '';
  const spend = governance?.spend;
  const pct = Math.min(100, Math.max(0, Number(spend?.pct_used || 0)));
  const spendTone = spend?.circuit_breaker_tripped
    ? 'error'
    : spend?.threshold_80_reached
    ? 'warning'
    : 'success';

  /* ========================================================================
     1. HQ Compact Vitals Strip (Deployment + Release + Daily Spend in 1 row)
     ======================================================================== */
  if (isHq && mode === 'hq-vitals') {
    const unreleasedCount = Number(releaseOverview?.release_state?.unreleased_commit_count || 0);
    const lastVersion = releaseOverview?.release_state?.last_version || null;

    return (
      <div className="dept-vitals-wrap">
        <div className="dept-vitals-grid">
          {/* Tile 1: Production Deployment */}
          <div className="dept-vital-tile">
            <div className="dept-vital-tile__top">
              <span className="dept-vital-tile__label">Production</span>
              <span
                className={`dept-badge dept-badge--${
                  depStatus === 'live'
                    ? 'success'
                    : depStatus === 'auth_protected'
                    ? 'warning'
                    : depStatus === 'unreachable'
                    ? 'error'
                    : 'neutral'
                }`}
              >
                {depStatus === 'live'
                  ? 'Live'
                  : depStatus === 'auth_protected'
                  ? 'Protected'
                  : depStatus === 'unreachable'
                  ? 'Unreachable'
                  : 'Local'}
              </span>
            </div>

            <div className="dept-vital-tile__main">
              {liveHref ? (
                <a
                  href={liveHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="dept-vital-tile__link"
                  title={liveHref}
                >
                  <span>{stripProtocol(liveHref)}</span>
                  <span aria-hidden="true">↗</span>
                </a>
              ) : (
                <span className="dept-vital-tile__muted">No live URL set</span>
              )}
              <button
                type="button"
                className="dept-text-btn"
                onClick={() => {
                  setUrlNotice(null);
                  setEditingUrl((v) => !v);
                }}
              >
                {editingUrl ? 'Cancel' : liveHref ? 'Edit' : 'Set URL'}
              </button>
            </div>
          </div>

          {/* Tile 2: Releases & Automation */}
          <div className="dept-vital-tile">
            <div className="dept-vital-tile__top">
              <span className="dept-vital-tile__label">Release</span>
              <span
                className={`dept-badge dept-badge--${
                  unreleasedCount > 0 ? 'warning' : 'success'
                }`}
              >
                {unreleasedCount > 0 ? `${unreleasedCount} unreleased` : 'Synced'}
              </span>
            </div>

            <div className="dept-vital-tile__main">
              <span className="dept-vital-tile__val">
                {lastVersion || 'Initial build'}
              </span>
              <div className="dept-vital-tile__actions">
                <label className="dept-inline-toggle" title="Auto-generate release notes on git commits">
                  <input
                    type="checkbox"
                    checked={Boolean(releaseOverview?.auto_trigger_on_commit)}
                    disabled={togglingAutoCommit}
                    onChange={handleToggleAutoCommit}
                  />
                  <span>Auto</span>
                </label>
                <button
                  type="button"
                  className="dept-text-btn"
                  disabled={runningRelease}
                  onClick={handleTriggerReleaseNotes}
                >
                  {runningRelease ? 'Running…' : 'Cut notes'}
                </button>
              </div>
            </div>
            {releaseNotice && <span className="dept-vital-tile__note">{releaseNotice}</span>}
          </div>

          {/* Tile 3: Daily Spend Guardrail */}
          {spend && (
            <div className="dept-vital-tile">
              <div className="dept-vital-tile__top">
                <span className="dept-vital-tile__label">Daily Spend</span>
                <span className={`dept-badge dept-badge--${spendTone}`}>
                  {spend.circuit_breaker_tripped
                    ? 'Cap paused'
                    : `$${Number(spend.total_usd || 0).toFixed(2)} / $${spend.daily_cap_usd}`}
                </span>
              </div>

              <div className="dept-meter">
                <div
                  className={`dept-meter__fill dept-meter__fill--${spendTone}`}
                  style={{ transform: `scaleX(${pct / 100})` }}
                />
              </div>

              <div className="dept-vital-tile__sub">
                <span>AI ${Number(spend.by_category?.llm || 0).toFixed(2)}</span>
                <span>Media ${Number(spend.by_category?.media || 0).toFixed(2)}</span>
                <span>Ads ${Number(spend.by_category?.ads || 0).toFixed(2)}</span>
              </div>
            </div>
          )}
        </div>

        {editingUrl && (
          <form className="dept-inline-url-form" onSubmit={handleSaveLiveUrl}>
            <input
              type="url"
              className="dept-input"
              placeholder="https://your-app.vercel.app"
              value={liveUrlInput}
              onChange={(e) => setLiveUrlInput(e.target.value)}
              autoFocus
            />
            <button
              type="submit"
              className="dept-btn dept-btn--primary"
              disabled={savingUrl}
            >
              {savingUrl ? 'Checking…' : 'Save'}
            </button>
            {liveHref && (
              <button
                type="button"
                className="dept-btn"
                disabled={savingUrl}
                onClick={() => setLiveUrlInput('')}
              >
                Clear
              </button>
            )}
          </form>
        )}
        {urlNotice && <span className="dept-inline-notice">{urlNotice.text}</span>}
      </div>
    );
  }

  /* ========================================================================
     2. Finance Hero Spend & Budget Guardrail Card
     ======================================================================== */
  if (isFinance) {
    if (!spend) return null;
    const deadLetterCount = Array.isArray(governance?.deadLetters)
      ? governance.deadLetters.length
      : 0;

    return (
      <section className="dept-card dept-spend-card">
        <div className="dept-spend-card__top">
          <div className="dept-spend-card__heading">
            <h3 className="dept-card__title">Daily Spend &amp; Budget Cap</h3>
            <p className="dept-spend-card__caption">
              Automatic circuit breaker pauses paid execution if daily spend reaches 100%.
            </p>
          </div>
          <div className="dept-spend-card__figure-wrap">
            <span className="dept-spend-card__figure">
              ${Number(spend.total_usd || 0).toFixed(2)}
            </span>
            <span className="dept-spend-card__cap">
              / ${spend.daily_cap_usd} daily cap
            </span>
          </div>
        </div>

        <div className="dept-meter dept-meter--lg">
          <div
            className={`dept-meter__fill dept-meter__fill--${spendTone}`}
            style={{ transform: `scaleX(${pct / 100})` }}
          />
        </div>

        <div className="dept-spend-breakdown">
          <div className="dept-spend-stat">
            <span className="dept-spend-stat__label">AI Inference</span>
            <span className="dept-spend-stat__val">
              ${Number(spend.by_category?.llm || 0).toFixed(2)}
            </span>
          </div>
          <div className="dept-spend-stat">
            <span className="dept-spend-stat__label">Creative Media</span>
            <span className="dept-spend-stat__val">
              ${Number(spend.by_category?.media || 0).toFixed(2)}
            </span>
          </div>
          <div className="dept-spend-stat">
            <span className="dept-spend-stat__label">Paid Ads</span>
            <span className="dept-spend-stat__val">
              ${Number(spend.by_category?.ads || 0).toFixed(2)}
            </span>
          </div>
          <div className="dept-spend-stat">
            <span className="dept-spend-stat__label">Circuit Breaker</span>
            <span className={`dept-badge dept-badge--${spendTone}`}>
              {spend.circuit_breaker_tripped
                ? 'Paused at cap'
                : spend.threshold_80_reached
                ? 'Above 80% alert'
                : 'Protected'}
            </span>
          </div>
        </div>

        {deadLetterCount > 0 && (
          <div className="dept-alert-row">
            <span className="dept-badge dept-badge--error">
              {deadLetterCount} halted loop{deadLetterCount > 1 ? 's' : ''}
            </span>
            <span>Loop-breaker halted repeated agent event dispatch to protect spend.</span>
          </div>
        )}
      </section>
    );
  }

  /* ========================================================================
     3. Growth Active Paid Ad Campaigns (Only rendered when campaigns exist)
     ======================================================================== */
  if (isGrowth) {
    if (!Array.isArray(campaigns) || campaigns.length === 0) {
      return null;
    }

    return (
      <section className="dept-card">
        <div className="dept-card__header">
          <h3 className="dept-card__title">Paid Ad Campaigns</h3>
          <span className="dept-card__count">{campaigns.length} staged</span>
        </div>
        <div className="dept-campaign-list">
          {campaigns.map((camp) => {
            const isLive = camp.status === 'LIVE_ON_PLATFORM' || camp.status === 'ACTIVE';
            const isExportReady = camp.status === 'APPROVED_READY_TO_EXPORT';
            const isAutoPaused = camp.status === 'AUTO_PAUSED';
            const tone = isLive
              ? 'success'
              : isAutoPaused
              ? 'error'
              : 'warning';
            const badgeText = isAutoPaused
              ? 'Auto-paused'
              : isLive
              ? 'Live on Platform'
              : isExportReady
              ? 'Approved · Ready to Export'
              : 'Staged Draft';
            const launchPackHref =
              camp.launch_pack_path && projectName
                ? `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/launch-pack?path=${encodeURIComponent(camp.launch_pack_path)}`
                : null;
            return (
              <div key={camp.id} className="dept-campaign-row">
                <div className="dept-campaign-row__main">
                  <span className="dept-campaign-row__name">
                    {cleanHumanText(camp.name)}
                  </span>
                  <span className="dept-campaign-row__meta">
                    {camp.platform} · ${camp.daily_budget_usd}/day cap
                  </span>
                </div>
                <div className="dept-campaign-row__right">
                  {Array.isArray(camp.variants) && camp.variants.length > 0 && (
                    <span className="dept-card__count">
                      {camp.variants.length} variant{camp.variants.length > 1 ? 's' : ''}
                    </span>
                  )}
                  {camp.external_url && (
                    <a
                      href={camp.external_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="dept-text-btn"
                    >
                      View live ↗
                    </a>
                  )}
                  {!isLive && launchPackHref && (
                    <a
                      href={launchPackHref}
                      download
                      className="dept-text-btn"
                    >
                      Download Launch Pack
                    </a>
                  )}
                  <span className={`dept-badge dept-badge--${tone}`}>
                    {badgeText}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  /* ========================================================================
     4. Sales Deduplicated CRM Directory (Primary when no curated table, else quiet toggle)
     ======================================================================== */
  if (isSales) {
    if (!Array.isArray(leads) || leads.length === 0) {
      return null;
    }

    if (hasCuratedPipeline && !crmDrawerOpen) {
      return (
        <div className="dept-quiet-bar">
          <span className="dept-quiet-bar__text">
            {leads.length} deduplicated prospects synced in CRM directory
          </span>
          <button
            type="button"
            className="dept-text-btn"
            onClick={() => setCrmDrawerOpen(true)}
          >
            Browse all {leads.length} leads
          </button>
        </div>
      );
    }

    const visibleLeads = leadsExpanded ? filteredLeads : filteredLeads.slice(0, 8);

    return (
      <section className="dept-card">
        <div className="dept-card__header">
          <div className="dept-card__title-group">
            <h3 className="dept-card__title">CRM Leads Directory</h3>
            <span className="dept-card__count">{filteredLeads.length} accounts</span>
          </div>
          <div className="dept-card__header-actions">
            {leads.length > 6 && (
              <input
                type="search"
                className="dept-search-input"
                placeholder="Filter accounts…"
                value={leadsQuery}
                onChange={(e) => setLeadsQuery(e.target.value)}
              />
            )}
            {hasCuratedPipeline && (
              <button
                type="button"
                className="dept-text-btn"
                onClick={() => setCrmDrawerOpen(false)}
              >
                Collapse
              </button>
            )}
          </div>
        </div>

        <div className="dept-table-wrap">
          <table className="dept-table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Contact</th>
                <th>ICP</th>
                <th>Stage</th>
              </tr>
            </thead>
            <tbody>
              {visibleLeads.map((lead) => {
                const companyName = cleanLeadCompanyName(lead.company, lead.domain);
                const contact = cleanHumanText(lead.contact_email || lead.contact_name || '—');
                const stageMeta = parseStatusCell(lead.stage || 'new');
                return (
                  <tr key={lead.id}>
                    <td>
                      <div className="dept-cell-primary">{companyName}</div>
                      {lead.domain && (
                        <div className="dept-cell-sub">{lead.domain}</div>
                      )}
                    </td>
                    <td className="dept-cell-mono">{contact}</td>
                    <td>
                      <span className="dept-score-pill">{lead.icp_score ?? '—'}</span>
                    </td>
                    <td>
                      <span className={`dept-badge dept-badge--${stageMeta.tone}`}>
                        {stageMeta.badge || lead.stage || 'New'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {filteredLeads.length > 8 && (
          <div className="dept-card__footer">
            <button
              type="button"
              className="dept-text-btn"
              onClick={() => setLeadsExpanded((v) => !v)}
            >
              {leadsExpanded
                ? 'Show top 8 accounts'
                : `Show all ${filteredLeads.length} accounts`}
            </button>
          </div>
        )}
      </section>
    );
  }

  return null;
}
