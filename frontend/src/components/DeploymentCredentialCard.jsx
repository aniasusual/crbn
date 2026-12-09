import { useState, useMemo } from 'react';
import './DeploymentCredentialCard.css';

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

const KeyGlyph = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="5.5" cy="10.5" r="3" />
    <path d="M7.7 8.3L13.5 2.5" />
    <path d="M11.2 4.8l1.8 1.8" />
  </svg>
);

const ExternalGlyph = () => (
  <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9.5 2.5h4v4" />
    <path d="M13.5 2.5L7 9" />
    <path d="M11.5 9v3.25a1.25 1.25 0 0 1-1.25 1.25H3.75A1.25 1.25 0 0 1 2.5 12.25V5.75A1.25 1.25 0 0 1 3.75 4.5H7" />
  </svg>
);

const EyeGlyph = ({ visible }) =>
  visible ? (
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.5 8s2.4-4.25 6.5-4.25S14.5 8 14.5 8s-2.4 4.25-6.5 4.25S1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2" />
    </svg>
  ) : (
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 2l12 12" />
      <path d="M6.6 6.65a2 2 0 0 0 2.75 2.75" />
      <path d="M3.8 4.9C2.4 5.95 1.5 8 1.5 8s2.4 4.25 6.5 4.25c1.38 0 2.6-.47 3.6-1.12" />
      <path d="M10.5 4.2A6.6 6.6 0 0 0 8 3.75" />
    </svg>
  );

const CheckGlyph = () => (
  <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="3 8.5 6.5 12 13 4.5" />
  </svg>
);

export default function DeploymentCredentialCard({ request, onSubmit, onCancel }) {
  const keys = useMemo(() => (Array.isArray(request?.keys) ? request.keys : []), [request]);
  const [values, setValues] = useState({});
  const [revealed, setRevealed] = useState({});
  const [rememberGlobally, setRememberGlobally] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!request || keys.length === 0) return null;

  const allFilled = keys.every((k) => Boolean((values[k.env_key] || '').trim()));
  const primaryTokenUrl = keys.find((k) => k.token_url)?.token_url || null;

  const handleFieldChange = (envKey, val) => {
    setValues((prev) => ({ ...prev, [envKey]: val }));
  };

  const toggleReveal = (envKey) => {
    setRevealed((prev) => ({ ...prev, [envKey]: !prev[envKey] }));
  };

  const handleFormSubmit = (e) => {
    e.preventDefault();
    if (!allFilled || isSubmitting) return;
    setIsSubmitting(true);
    const cleaned = {};
    for (const k of keys) {
      const v = (values[k.env_key] || '').trim();
      if (v) cleaned[k.env_key] = v;
    }
    onSubmit?.(request.id, {
      cancelled: false,
      scope: rememberGlobally ? 'global' : 'project',
      values: cleaned,
    });
  };

  const handleCancelClick = () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    onCancel?.(request.id);
  };

  return (
    <form className="deploy-cred-card" onSubmit={handleFormSubmit}>
      <div className="deploy-cred-card__header">
        <div className="deploy-cred-card__header-left">
          <span className="deploy-cred-card__icon">
            <KeyGlyph />
          </span>
          <span className="deploy-cred-card__provider">{request.provider || 'Cloud Provider'}</span>
          {request.tier && <span className="deploy-cred-card__tier">{request.tier}</span>}
        </div>

        {primaryTokenUrl && (
          <button
            type="button"
            className="deploy-cred-card__token-link"
            onClick={() => openExternalUrl(primaryTokenUrl)}
          >
            <span>Get {request.provider || 'API'} Token</span>
            <ExternalGlyph />
          </button>
        )}
      </div>

      <div className="deploy-cred-card__body">
        {keys.map((k, idx) => {
          const isShown = Boolean(revealed[k.env_key]);
          const val = values[k.env_key] || '';
          return (
            <div key={k.env_key} className="deploy-cred-card__field">
              <div className="deploy-cred-card__field-top">
                <label className="deploy-cred-card__label" htmlFor={`dep-cred-${k.env_key}`}>
                  {k.label || k.env_key}
                </label>
                <div className="deploy-cred-card__field-meta">
                  <code className="deploy-cred-card__env-pill">{k.env_key}</code>
                  {k.token_url && k.token_url !== primaryTokenUrl && (
                    <button
                      type="button"
                      className="deploy-cred-card__inline-token-btn"
                      onClick={() => openExternalUrl(k.token_url)}
                    >
                      Open token page <ExternalGlyph />
                    </button>
                  )}
                </div>
              </div>

              {k.instructions && (
                <p className="deploy-cred-card__hint">{k.instructions}</p>
              )}

              <div className="deploy-cred-card__input-wrap">
                <input
                  id={`dep-cred-${k.env_key}`}
                  type={isShown ? 'text' : 'password'}
                  className="deploy-cred-card__input"
                  placeholder={k.placeholder || `Paste ${k.env_key}...`}
                  value={val}
                  onChange={(e) => handleFieldChange(k.env_key, e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus={idx === 0}
                />
                <button
                  type="button"
                  className="deploy-cred-card__eye-btn"
                  onClick={() => toggleReveal(k.env_key)}
                  aria-label={isShown ? 'Hide token' : 'Show token'}
                  title={isShown ? 'Hide token' : 'Show token'}
                >
                  <EyeGlyph visible={isShown} />
                </button>
              </div>
            </div>
          );
        })}

        <div className="deploy-cred-card__security-row">
          <button
            type="button"
            role="checkbox"
            aria-checked={rememberGlobally}
            className="deploy-cred-card__remember"
            onClick={() => setRememberGlobally((v) => !v)}
          >
            <span
              className={`deploy-cred-card__checkbox ${
                rememberGlobally ? 'deploy-cred-card__checkbox--checked' : ''
              }`}
            >
              {rememberGlobally && <CheckGlyph />}
            </span>
            <span>Remember on this machine for future deployments</span>
          </button>
          <span className="deploy-cred-card__vault-note">Stored outside Git (0600) · Redacted from AI chat</span>
        </div>
      </div>

      <div className="deploy-cred-card__footer">
        <button
          type="button"
          className="deploy-cred-card__btn-secondary"
          onClick={handleCancelClick}
          disabled={isSubmitting}
        >
          Use different platform
        </button>
        <button
          type="submit"
          className="deploy-cred-card__btn-primary"
          disabled={!allFilled || isSubmitting}
        >
          {isSubmitting ? 'Connecting...' : 'Connect & Deploy'}
        </button>
      </div>
    </form>
  );
}
