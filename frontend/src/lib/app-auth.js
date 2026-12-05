import { API_BASE_URL, WS_BASE_URL } from '../config';

const SESSION_STORAGE_KEY = '80degrees_auth_session_v1';
const OAUTH_NONCE_STORAGE_KEY = '80degrees_oauth_client_nonce_v1';
export const LAST_AUTH_METHOD_KEY = '80degrees_last_auth_method';
export const LAST_AUTH_EMAIL_KEY = '80degrees_last_auth_email';

const OAUTH_ERROR_MESSAGES = {
  oauth_denied: 'Sign-in was cancelled or denied by the provider.',
  unverified_oauth_email: 'Your provider account must have a verified email address to sign in.',
  invalid_oauth_state: 'OAuth sign-in link expired or was already used. Please try again.',
  expired_oauth_state: 'OAuth sign-in session expired. Please try again.',
  missing_oauth_binding: 'Browser security check failed during OAuth callback. Please try again.',
  mismatched_oauth_binding: 'Browser security check failed during OAuth callback. Please try again.',
  oauth_exchange_failed: 'Could not complete authorization with provider. Please try again.',
  oauth_userinfo_failed: 'Could not verify profile from OAuth provider. Please try again.',
};

let memorySessionToken = null;
let memoryCsrfToken = null;
let interceptorInstalled = false;
const unauthorizedListeners = new Set();

function generateBrowserRandomToken() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now()}_${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

function readPersistedAuth() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.expiresAt && Number(parsed.expiresAt) <= Date.now()) {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writePersistedAuth(data) {
  if (typeof window === 'undefined') return;
  try {
    if (!data) {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
      memorySessionToken = null;
      memoryCsrfToken = null;
      return;
    }
    memorySessionToken = data.sessionToken || memorySessionToken || null;
    memoryCsrfToken = data.csrfToken || memoryCsrfToken || null;
    window.localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        sessionToken: memorySessionToken,
        csrfToken: memoryCsrfToken,
        expiresAt: data.expiresAt || null,
      })
    );
  } catch {}
}

export function rememberLastAuthMethod(method, email) {
  if (typeof window === 'undefined') return;
  try {
    if (method) window.localStorage.setItem(LAST_AUTH_METHOD_KEY, method);
    if (email) window.localStorage.setItem(LAST_AUTH_EMAIL_KEY, email);
  } catch {}
}

export function getRememberedAuthHints() {
  if (typeof window === 'undefined') return { lastMethod: null, lastEmail: '' };
  try {
    return {
      lastMethod: window.localStorage.getItem(LAST_AUTH_METHOD_KEY) || null,
      lastEmail: window.localStorage.getItem(LAST_AUTH_EMAIL_KEY) || '',
    };
  } catch {
    return { lastMethod: null, lastEmail: '' };
  }
}

export function onAuthUnauthorized(listener) {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

function notifyUnauthorized(reason = 'Your session expired. Please sign in again.') {
  writePersistedAuth(null);
  for (const fn of unauthorizedListeners) {
    try {
      fn(reason);
    } catch {}
  }
}

/**
 * Install a strictly origin-pinned fetch wrapper so every `/api/*` call to `API_BASE_URL`
 * carries `Authorization: Bearer` and `X-CSRF-Token` (plus `credentials: 'include'` on HTTP/HTTPS,
 * or `credentials: 'omit'` on packaged Electron `file://`), while NEVER leaking credentials
 * to any third-party origin.
 */
export function installAuthFetchInterceptor() {
  if (interceptorInstalled || typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return;
  }
  interceptorInstalled = true;

  const persisted = readPersistedAuth();
  if (persisted) {
    memorySessionToken = persisted.sessionToken || null;
    memoryCsrfToken = persisted.csrfToken || null;
  }

  let apiOrigin = '';
  try {
    apiOrigin = new URL(API_BASE_URL).origin;
  } catch {}

  const nativeFetch = window.fetch.bind(window);

  window.fetch = async (input, init = undefined) => {
    let targetUrlStr = '';
    try {
      if (typeof input === 'string') targetUrlStr = input;
      else if (input instanceof URL) targetUrlStr = input.toString();
      else if (input && typeof input.url === 'string') targetUrlStr = input.url;
    } catch {}

    let parsedUrl = null;
    try {
      const safeBase =
        window.location?.origin && window.location.origin !== 'null'
          ? window.location.origin
          : API_BASE_URL;
      parsedUrl = targetUrlStr ? new URL(targetUrlStr, safeBase) : null;
    } catch {}

    const isBackendRequest = Boolean(parsedUrl && apiOrigin && parsedUrl.origin === apiOrigin);
    if (!isBackendRequest) {
      return nativeFetch(input, init);
    }

    const headers = new Headers(
      (init && init.headers) || (input instanceof Request ? input.headers : undefined)
    );

    if (!memorySessionToken) {
      const latest = readPersistedAuth();
      if (latest?.sessionToken) {
        memorySessionToken = latest.sessionToken;
        memoryCsrfToken = latest.csrfToken || null;
      }
    }

    if (memorySessionToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${memorySessionToken}`);
    }
    if (memoryCsrfToken && !headers.has('X-CSRF-Token')) {
      headers.set('X-CSRF-Token', memoryCsrfToken);
    }

    const isFileProtocol =
      typeof window !== 'undefined' &&
      (window.location?.protocol === 'file:' || window.location?.origin === 'null');

    const nextInit = {
      ...init,
      headers,
      credentials: isFileProtocol ? 'omit' : init?.credentials || 'include',
    };

    const res = await nativeFetch(input, nextInit);

    const isPublicAuthRoute =
      parsedUrl.pathname.startsWith('/api/auth/') &&
      parsedUrl.pathname !== '/api/auth/ws-ticket' &&
      parsedUrl.pathname !== '/api/auth/refresh';

    if (res.status === 401 && !isPublicAuthRoute) {
      notifyUnauthorized('Your session expired. Please sign in again.');
    }
    return res;
  };
}

export async function bootstrapAuthSession() {
  installAuthFetchInterceptor();

  let oauthError = null;
  if (typeof window !== 'undefined' && window.location?.search) {
    const params = new URLSearchParams(window.location.search);
    const authCode = params.get('auth_code');
    const authErrCode = params.get('auth_error');

    if (authCode || authErrCode) {
      params.delete('auth_code');
      params.delete('auth_error');
      const cleanQuery = params.toString();
      const cleanUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash || ''}`;
      window.history.replaceState({}, '', cleanUrl);
    }

    if (authErrCode) {
      try {
        window.sessionStorage.removeItem(OAUTH_NONCE_STORAGE_KEY);
      } catch {}
      oauthError =
        OAUTH_ERROR_MESSAGES[authErrCode] ||
        'OAuth sign-in could not be completed. Please try again.';
    } else if (authCode) {
      let storedClientNonce = null;
      try {
        storedClientNonce = window.sessionStorage.getItem(OAUTH_NONCE_STORAGE_KEY);
        window.sessionStorage.removeItem(OAUTH_NONCE_STORAGE_KEY);
      } catch {}

      if (!storedClientNonce) {
        oauthError = 'Unsolicited sign-in callback blocked for your security. Please initiate sign-in from this window.';
      } else {
        try {
          const exRes = await fetch(`${API_BASE_URL}/api/auth/oauth/exchange`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: authCode, clientNonce: storedClientNonce }),
          });
          const exData = await exRes.json().catch(() => ({}));
          if (exRes.ok && exData?.user) {
            writePersistedAuth({
              sessionToken: exData.sessionToken,
              csrfToken: exData.csrfToken,
              expiresAt: exData.expiresAt,
            });
            const oauthProvider = (exData.user.providers || []).find(
              (p) => p === 'google' || p === 'github'
            );
            if (oauthProvider) {
              rememberLastAuthMethod(oauthProvider, exData.user.email);
            }
          } else {
            oauthError = exData?.error || 'OAuth sign-in could not be completed.';
          }
        } catch {
          oauthError = 'Could not reach authentication server to complete sign-in.';
        }
      }
    }
  }

  try {
    const [cfgRes, sessRes] = await Promise.all([
      fetch(`${API_BASE_URL}/api/auth/config`),
      fetch(`${API_BASE_URL}/api/auth/session`),
    ]);

    const cfgData = cfgRes.ok ? await cfgRes.json().catch(() => null) : null;
    const sessData = sessRes.ok ? await sessRes.json().catch(() => null) : null;

    if (sessData?.authenticated && sessData?.user) {
      if (sessData.sessionToken) {
        memorySessionToken = sessData.sessionToken;
      }
      if (sessData.csrfToken) {
        memoryCsrfToken = sessData.csrfToken;
      }
      if (memorySessionToken || memoryCsrfToken) {
        writePersistedAuth({
          sessionToken: memorySessionToken,
          csrfToken: memoryCsrfToken,
          expiresAt: sessData.expiresAt,
        });
      }
      return {
        authenticated: true,
        authRequired: cfgData?.authRequired ?? true,
        user: sessData.user,
        providers: cfgData?.providers || null,
        oauthError: null,
      };
    }

    writePersistedAuth(null);
    return {
      authenticated: false,
      authRequired: cfgData?.authRequired ?? true,
      user: null,
      providers: cfgData?.providers || null,
      oauthError,
    };
  } catch {
    return {
      authenticated: false,
      authRequired: true,
      user: null,
      providers: null,
      oauthError: oauthError || null,
    };
  }
}

export async function signInWithEmail(email, password) {
  const res = await fetch(`${API_BASE_URL}/api/auth/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || 'Invalid email or password.');
    err.code = data?.code || 'signin_failed';
    err.status = res.status;
    throw err;
  }
  writePersistedAuth({
    sessionToken: data.sessionToken,
    csrfToken: data.csrfToken,
    expiresAt: data.expiresAt,
  });
  rememberLastAuthMethod('email', data.user?.email || email);
  return data.user;
}

export async function signUpWithEmail(email, password, name) {
  const res = await fetch(`${API_BASE_URL}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, name }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || 'Could not create account.');
    err.code = data?.code || 'signup_failed';
    err.status = res.status;
    throw err;
  }
  writePersistedAuth({
    sessionToken: data.sessionToken,
    csrfToken: data.csrfToken,
    expiresAt: data.expiresAt,
  });
  rememberLastAuthMethod('email', data.user?.email || email);
  return data.user;
}

export async function signOutSession() {
  try {
    await fetch(`${API_BASE_URL}/api/auth/signout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
  } catch {}
  writePersistedAuth(null);
}

let activeRefreshInFlight = null;

/**
 * Renews the current session's sliding 30-day TTL on the backend (`POST /api/auth/refresh`),
 * updating persisted `expiresAt` and `Set-Cookie`, or triggers auto-logout if expired/revoked.
 */
export async function refreshAuthSession() {
  if (activeRefreshInFlight) return activeRefreshInFlight;
  activeRefreshInFlight = (async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res.status === 401) {
        return null;
      }
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (data?.authenticated && data?.user) {
        writePersistedAuth({
          sessionToken: data.sessionToken || memorySessionToken,
          csrfToken: data.csrfToken || memoryCsrfToken,
          expiresAt: data.expiresAt || null,
        });
        return data;
      }
      return null;
    } catch {
      return null;
    } finally {
      activeRefreshInFlight = null;
    }
  })();
  return activeRefreshInFlight;
}

/**
 * Starts background session renewal (every 30m + on tab/app focus after >5m idle)
 * so active sessions never expire mid-work and revoked/expired sessions log out promptly.
 */
export function startSessionKeepAlive() {
  if (typeof window === 'undefined') return () => {};
  let lastRefreshAt = Date.now();
  const FOCUS_THROTTLE_MS = 5 * 60 * 1000;
  const INTERVAL_MS = 30 * 60 * 1000;

  const maybeRefresh = () => {
    const persisted = readPersistedAuth();
    if (!persisted && !memorySessionToken) {
      notifyUnauthorized('Your session expired. Please sign in again.');
      return;
    }
    if (Date.now() - lastRefreshAt < FOCUS_THROTTLE_MS) return;
    lastRefreshAt = Date.now();
    void refreshAuthSession();
  };

  const onVisibilityOrFocus = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    maybeRefresh();
  };

  const timer = window.setInterval(() => {
    lastRefreshAt = Date.now();
    void refreshAuthSession();
  }, INTERVAL_MS);

  window.addEventListener('focus', onVisibilityOrFocus);
  document.addEventListener('visibilitychange', onVisibilityOrFocus);

  return () => {
    window.clearInterval(timer);
    window.removeEventListener('focus', onVisibilityOrFocus);
    document.removeEventListener('visibilitychange', onVisibilityOrFocus);
  };
}

export function buildOAuthStartUrl(provider) {
  const redirectOrigin =
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null' &&
    !window.location.origin.startsWith('file:')
      ? window.location.origin
      : 'http://localhost:5173';
  const clientNonce = generateBrowserRandomToken();
  try {
    window.sessionStorage.setItem(OAUTH_NONCE_STORAGE_KEY, clientNonce);
  } catch {}
  return `${API_BASE_URL}/api/auth/oauth/${encodeURIComponent(provider)}/start?redirect_origin=${encodeURIComponent(redirectOrigin)}&client_nonce=${encodeURIComponent(clientNonce)}`;
}

export function isElectronDesktopRuntime() {
  if (typeof window === 'undefined') return false;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  return Boolean(
    window.crbnDesktop?.openExternal ||
      window.process?.versions?.electron ||
      /Electron/i.test(ua) ||
      window.location?.protocol === 'file:' ||
      window.location?.origin === 'null'
  );
}

export async function startDesktopSocialOAuth(provider) {
  const clientNonce = generateBrowserRandomToken();
  const res = await fetch(
    `${API_BASE_URL}/api/auth/oauth/${encodeURIComponent(provider)}/desktop-start`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientNonce }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.authorizeUrl || !data?.pollToken) {
    throw new Error(data?.error || `Could not start ${provider} sign-in.`);
  }
  if (typeof window !== 'undefined') {
    let openedViaElectron = false;
    if (typeof window.crbnDesktop?.openExternal === 'function') {
      openedViaElectron = Boolean(await window.crbnDesktop.openExternal(data.authorizeUrl));
    }
    if (!openedViaElectron && typeof window.require === 'function') {
      try {
        const electronMod = window.require('electron');
        if (electronMod?.shell?.openExternal) {
          await electronMod.shell.openExternal(data.authorizeUrl);
          openedViaElectron = true;
        }
      } catch {}
    }
    if (!openedViaElectron) {
      window.open(data.authorizeUrl, '_blank', 'noopener,noreferrer');
    }
  }
  return {
    pollToken: data.pollToken,
    clientNonce,
  };
}

export async function pollDesktopSocialOAuth({ pollToken, clientNonce, provider }) {
  const res = await fetch(`${API_BASE_URL}/api/auth/oauth/desktop-poll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pollToken, clientNonce }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || 'Desktop sign-in failed.');
  }
  if (data.status === 'OK' && data.user) {
    writePersistedAuth({
      sessionToken: data.sessionToken,
      csrfToken: data.csrfToken,
      expiresAt: data.expiresAt,
    });
    rememberLastAuthMethod(provider, data.user.email);
    if (typeof window !== 'undefined') {
      try {
        if (typeof window.crbnDesktop?.focusWindow === 'function') {
          window.crbnDesktop.focusWindow();
        } else if (typeof window.require === 'function') {
          window.require('electron')?.ipcRenderer?.invoke?.('focus-window').catch?.(() => {});
        }
        window.focus?.();
      } catch {}
    }
    return { status: 'OK', user: data.user };
  }
  return { status: data.status || 'pending' };
}

/**
 * Mint a single-use 30s cryptographic WebSocket upgrade ticket so session tokens
 * never appear in WebSocket URLs and CSWSH / replay attacks are blocked.
 */
export async function resolveAuthenticatedWsUrl(baseUrl = WS_BASE_URL) {
  try {
    const res = await fetch(`${API_BASE_URL}/api/auth/ws-ticket`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.ticket) {
        const u = new URL(baseUrl);
        u.searchParams.set('ws_ticket', data.ticket);
        return u.toString();
      }
    }
  } catch {}
  return baseUrl;
}

/**
 * Fetches a protected backend binary resource (`/api/...`) through the authenticated
 * `window.fetch` interceptor (`Authorization: Bearer ...`) and returns a local `blob:` URL
 * safe for `<video>`, `<img>`, `<iframe pdf>`, and `<audio>` elements across origins/Electron.
 */
export async function fetchAuthenticatedBlobUrl(targetUrl, signal = undefined) {
  const res = await fetch(targetUrl, signal ? { signal } : undefined);
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errJson = await res.json();
      detail = errJson?.detail || errJson?.error || detail;
    } catch {}
    throw new Error(detail);
  }
  const rawBlob = await res.blob();
  const headerMime = res.headers.get('content-type')?.split(';')[0]?.trim();
  const blob =
    headerMime && (!rawBlob.type || rawBlob.type === 'application/octet-stream')
      ? new Blob([rawBlob], { type: headerMime })
      : rawBlob;
  return {
    objectUrl: URL.createObjectURL(blob),
    mimeType: blob.type || headerMime || 'application/octet-stream',
    size: blob.size,
  };
}

/**
 * Downloads a protected backend binary resource via authenticated `fetch` + temporary `blob:`
 * anchor click so downloads never open a raw tab without `Authorization: Bearer`.
 */
export async function downloadAuthenticatedUrl(targetUrl, suggestedFilename = 'download') {
  const { objectUrl } = await fetchAuthenticatedBlobUrl(targetUrl);
  try {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = suggestedFilename || 'download';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    setTimeout(() => {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {}
    }, 10_000);
  }
}
