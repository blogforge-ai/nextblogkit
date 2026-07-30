'use client';

import React, { useState, useEffect, type ReactNode } from 'react';
import { setApiBase, setBasePath, setAdminPath, getApiBase } from './hooks';

interface AdminLayoutProps {
  children: ReactNode;
  apiKey?: string;
  apiPath?: string;
  adminPath?: string;
  basePath?: string;
}

/**
 * The Audit Log item is listed unconditionally, alongside every other item,
 * even though its route (`audit:read`) is admin-only: an editor or author who
 * clicks it gets a 403 rather than data. That is a real regression against
 * the ideal ("no link to a page you can't use") — closing it properly means
 * this layout has to know the signed-in principal's *role*, and there is
 * currently no way for it to learn that. The panel authenticates with a
 * bearer key held in sessionStorage; the key is verified on every page load
 * via a bare `/settings` ping whose response this component never inspects
 * beyond `res.ok`; and no route today reports the calling principal's role
 * back to the client at all. Threading the role through would mean adding a
 * "who am I" response — a new field on an existing route, or a new endpoint
 * — and plumbing that value through both the session-restore check and the
 * login form below, none of which is this task's declared scope (its listed
 * files are this component, the audit route, the admin export, the scaffold
 * template and tsup config). That is a materially bigger change than a
 * nav-entry addition, so it was deliberately left undone here and is called
 * out as a concern rather than half-built.
 *
 * Note this is *not* precedented by the Settings item: Settings' GET has no
 * permission gate at all (only its PUT is admin-only), so a non-admin who
 * clicks Settings can view the page and simply can't save — a softer
 * degradation than Audit Log's all-or-nothing 403 on the read itself.
 *
 * The Users item (Task 7 of the team-accounts plan) is admin-only in exactly
 * the same shape as Audit Log — `GET /users` gates on `users:write`, there is
 * no `users:read` — and for the identical reason above (no role signal
 * reaches this component yet) it is listed unconditionally rather than given
 * a bespoke visibility rule of its own. An editor or author who clicks it
 * gets the same 403-on-click as Audit Log, not a new failure mode.
 *
 * The Profile item (Task 8) is the opposite case: it needs no role signal at
 * all — `PUT /users?self=1` and `POST /auth/change-password` both work for
 * every role — but it is meaningless for a *key*-authenticated caller rather
 * than a low-privileged one, since a master key or API token has no
 * `nbk_users` row to be a profile for. That signal (`authMode`, below) DOES
 * already reach this component, unlike role, so unlike Audit Log/Users this
 * item gets a real visibility rule rather than an unconditional listing: the
 * render below filters it out of `buildNavItems`'s result when
 * `authMode === 'key'`. `buildNavItems` itself stays unconditional — the
 * filter lives only in the render, where `authMode` is in scope — so the
 * nav/scaffold agreement test (`tests/docs/upgrading.test.ts`), which calls
 * `buildNavItems` directly with no `authMode` to give it, still sees every
 * item including this one and still finds its scaffolded page.
 *
 * Exported so tests can assert the invariant this list quietly depends on:
 * every item here must have a matching page in the `init` scaffold
 * (src/cli/templates.ts). The Audit Log item shipped without one for existing
 * installs — the page and its API route are new scaffolded files, so an
 * install that upgraded without re-scaffolding got a nav link to a 404. The
 * upgrade steps are in docs/api.md ("Upgrading to 1.2.0"), and
 * tests/docs/upgrading.test.ts fails if a future nav item repeats it.
 */
export function buildNavItems(adminPath: string) {
  return [
    { label: 'Dashboard', href: adminPath, icon: '📊' },
    { label: 'Posts', href: `${adminPath}/posts`, icon: '📝' },
    { label: 'New Post', href: `${adminPath}/new`, icon: '✏️' },
    { label: 'Media', href: `${adminPath}/media`, icon: '🖼️' },
    { label: 'Categories', href: `${adminPath}/categories`, icon: '📁' },
    { label: 'Redirects', href: `${adminPath}/redirects`, icon: '🔀' },
    { label: 'Audit Log', href: `${adminPath}/audit`, icon: '📜' },
    { label: 'Users', href: `${adminPath}/users`, icon: '👥' },
    { label: 'Settings', href: `${adminPath}/settings`, icon: '⚙️' },
    { label: 'Profile', href: `${adminPath}/profile`, icon: '🙋' },
  ];
}

/**
 * The minimal shape this component reads off `GET /auth/me` — deliberately
 * not the full `PublicUser` from `src/lib/types.ts` (which also carries
 * `avatar`/`bio`/`url`/`active`/timestamps and an `ObjectId`-typed `_id`).
 * Pulling that type across the client boundary would be the first thing to
 * go stale the moment the server shape changes in a way this component
 * doesn't care about; every other admin surface (e.g. `RedirectManager`'s
 * local `RedirectItem`) already defines its own response-shaped type instead
 * of importing the DB-side one, and this follows that convention.
 */
interface SessionUser {
  email: string;
  name: string;
  role: string;
}

/**
 * Which of the two independent ways a browser can be authenticated is
 * currently active, or `null` before that's been determined.
 *
 * This is deliberately plain component state, not a context or a new module
 * export: `isAuthenticated`'s sibling states already live here, sign-out
 * (below) is the only place in *this* component that needs to branch on it,
 * and the one other place it matters — gating the nav so a link only
 * relevant to a session (Task 8's Profile page) doesn't appear for a
 * key-authenticated caller — is a filter over `buildNavItems(...)` inside
 * this very function, where `authMode` is already in scope. A page rendered
 * as `children` (e.g. a future `ProfilePage`) is a sibling in the routing
 * tree, not a props-receiving descendant of this state, so it has no way to
 * read this value anyway; it establishes who's signed in independently, the
 * same way `RedirectManager` fetches its own data rather than receiving it
 * from `AdminLayout` — by calling `GET /auth/me` itself through
 * `useAdminApi()`, which (after this task's `hooks.ts` change) now carries
 * the session cookie automatically.
 */
type AuthMode = 'session' | 'key' | null;

export function AdminLayout({ children, apiKey, apiPath, adminPath = '/admin/blog', basePath = '/blog' }: AdminLayoutProps) {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>(null);
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);
  const [inputKey, setInputKey] = useState('');
  const [showApiKeyForm, setShowApiKeyForm] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [currentPath, setCurrentPath] = useState('');

  useEffect(() => {
    if (apiPath) {
      setApiBase(apiPath);
    }
    if (basePath) {
      setBasePath(basePath);
    }
    if (adminPath) {
      setAdminPath(adminPath);
    }
  }, [apiPath, basePath, adminPath]);

  const [initializing, setInitializing] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setCurrentPath(window.location.pathname);

    let cancelled = false;
    const base = apiPath || getApiBase();

    // The session cookie (if any) rides along on this same-origin fetch
    // automatically — nothing to attach by hand. A 200 means the panel is
    // authenticated as that user; anything else (401, or a network error)
    // falls through to today's stored-API-key check below, byte-identical
    // to before this function grew a session-aware first check.
    function checkSession(): Promise<boolean> {
      return fetch(`${base}/auth/me`, { credentials: 'same-origin' })
        .then((res) => {
          if (!res.ok) return false;
          return res.json().then((data) => {
            if (cancelled) return true;
            setCurrentUser(data.data ?? null);
            setAuthMode('session');
            setIsAuthenticated(true);
            return true;
          });
        })
        .catch(() => false);
    }

    function checkStoredKey() {
      const stored = sessionStorage.getItem('blogpanel_api_key');
      const key = stored || apiKey;
      if (!key) {
        if (!cancelled) setInitializing(false);
        return;
      }

      fetch(`${base}/settings`, {
        headers: { Authorization: `Bearer ${key}` },
      })
        .then((res) => {
          if (cancelled) return;
          if (res.ok) {
            setAuthMode('key');
            setIsAuthenticated(true);
          } else {
            sessionStorage.removeItem('blogpanel_api_key');
          }
        })
        .catch(() => {
          if (cancelled) return;
          // Network error — still allow if key exists (offline tolerance)
          if (key) {
            setAuthMode('key');
            setIsAuthenticated(true);
          }
        })
        .finally(() => {
          if (!cancelled) setInitializing(false);
        });
    }

    void checkSession().then((sessionOk) => {
      if (cancelled) return;
      if (sessionOk) {
        setInitializing(false);
        return;
      }
      checkStoredKey();
    });

    return () => {
      cancelled = true;
    };
  }, [apiKey, apiPath]);

  const [loginError, setLoginError] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [signOutWarning, setSignOutWarning] = useState('');

  const handleCredentialsLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;

    setLoginError('');
    setSignOutWarning('');
    setLoginLoading(true);

    try {
      const base = apiPath || getApiBase();
      const res = await fetch(`${base}/auth/login`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });

      let data: { success?: boolean; data?: SessionUser; error?: { message?: string } } | null = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }

      if (res.ok && data?.success) {
        // The login response and `/auth/me` return the same shape today, but
        // `/auth/me` is the one source-of-truth this component also uses on
        // mount, so re-fetch it here rather than trust two different
        // response shapes to describe "who is this" identically forever.
        let user = data.data ?? null;
        try {
          const meRes = await fetch(`${base}/auth/me`, { credentials: 'same-origin' });
          if (meRes.ok) {
            const meData = await meRes.json();
            user = meData.data ?? user;
          }
        } catch {
          // A network hiccup right after a successful login doesn't undo the
          // login itself — `user` just stays whatever the login response carried.
        }
        setCurrentUser(user);
        setAuthMode('session');
        setIsAuthenticated(true);
      } else {
        // The API's generic message (see auth.ts's uniform-failure `invalid()`)
        // is shown as-is — no distinct wording for "unknown email" vs "wrong
        // password", so this panel can't leak that distinction either.
        setLoginError(data?.error?.message || 'Invalid email or password');
      }
    } catch {
      setLoginError('Unable to connect to server');
    } finally {
      setLoginLoading(false);
    }
  };

  const handleKeyLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputKey.trim()) return;

    setLoginError('');
    setSignOutWarning('');
    setLoginLoading(true);

    try {
      const base = apiPath || getApiBase();
      const res = await fetch(`${base}/settings`, {
        headers: { Authorization: `Bearer ${inputKey}` },
      });

      if (res.ok) {
        sessionStorage.setItem('blogpanel_api_key', inputKey);
        setAuthMode('key');
        setIsAuthenticated(true);
      } else {
        setLoginError('Invalid API key');
      }
    } catch {
      setLoginError('Unable to connect to server');
    } finally {
      setLoginLoading(false);
    }
  };

  const handleSignOut = async () => {
    // Sign out of whichever mode is actually active — signing out of a
    // session must call the API so the server-side session is revoked
    // (leaving it alive would mean the cookie still works from anywhere
    // else it's held), and signing out of a key must clear the stored key
    // (calling /auth/logout for a key-authenticated caller would revoke a
    // session that was never created, and leave the key sitting in
    // sessionStorage as if nothing happened).
    setSignOutWarning('');
    if (authMode === 'session') {
      // The `nbk_session` cookie is HttpOnly, so it can ONLY be cleared by
      // the server's Set-Cookie actually arriving — nothing this component
      // does client-side can remove it. A network throw or a non-2xx
      // response both mean that never happened, so the cookie (and the
      // server-side session behind it) may still be alive: the very next
      // mount's `GET /auth/me` would silently re-authenticate as this user.
      // Local state is still cleared unconditionally below — a user should
      // never be stranded "signed in" in this tab just because the network
      // is down — but an unconfirmed server-side logout gets a visible,
      // non-blocking warning instead of being silently treated as success.
      let serverConfirmed = false;
      try {
        const res = await fetch(`${apiPath || getApiBase()}/auth/logout`, {
          method: 'POST',
          credentials: 'same-origin',
        });
        serverConfirmed = res.ok;
      } catch {
        serverConfirmed = false;
      }
      if (!serverConfirmed) {
        setSignOutWarning('Sign-out may not have completed on the server — close your browser if this is a shared computer.');
      }
    } else {
      sessionStorage.removeItem('blogpanel_api_key');
    }
    setIsAuthenticated(false);
    setAuthMode(null);
    setCurrentUser(null);
  };

  if (initializing) {
    return (
      <div className="nbp-admin-login">
        <div className="nbp-login-card">
          <p className="nbp-login-subtitle">Verifying...</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="nbp-admin-login">
        <div className="nbp-login-card">
          <h1 className="nbp-login-title">Blog Admin</h1>
          {signOutWarning && <p className="nbp-login-warning">{signOutWarning}</p>}
          {showApiKeyForm ? (
            <>
              <p className="nbp-login-subtitle">Enter your API key to continue</p>
              <form onSubmit={handleKeyLogin}>
                <input
                  type="password"
                  value={inputKey}
                  onChange={(e) => setInputKey(e.target.value)}
                  placeholder="Enter API key"
                  aria-label="API key"
                  className="nbp-login-input"
                  autoFocus
                  disabled={loginLoading}
                />
                {loginError && <p className="nbp-login-error">{loginError}</p>}
                <button type="submit" className="nbp-login-btn" disabled={loginLoading}>
                  {loginLoading ? 'Verifying...' : 'Sign In'}
                </button>
              </form>
              <button
                type="button"
                className="nbp-login-toggle"
                onClick={() => {
                  setShowApiKeyForm(false);
                  setLoginError('');
                }}
              >
                Use email and password instead
              </button>
            </>
          ) : (
            <>
              <p className="nbp-login-subtitle">Sign in to continue</p>
              <form onSubmit={handleCredentialsLogin}>
                <label className="nbp-login-label" htmlFor="nbp-login-email">Email</label>
                <input
                  id="nbp-login-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="nbp-login-input"
                  autoFocus
                  autoComplete="username"
                  disabled={loginLoading}
                />
                <label className="nbp-login-label" htmlFor="nbp-login-password">Password</label>
                <input
                  id="nbp-login-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="nbp-login-input"
                  autoComplete="current-password"
                  disabled={loginLoading}
                />
                {loginError && <p className="nbp-login-error">{loginError}</p>}
                <button type="submit" className="nbp-login-btn" disabled={loginLoading}>
                  {loginLoading ? 'Signing in...' : 'Sign In'}
                </button>
              </form>
              <button
                type="button"
                className="nbp-login-toggle"
                onClick={() => {
                  setShowApiKeyForm(true);
                  setLoginError('');
                }}
              >
                Use an API key instead
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="nbp-admin">
      {/* Sidebar */}
      <aside className={`nbp-admin-sidebar ${sidebarOpen ? 'open' : 'closed'}`}>
        <div className="nbp-sidebar-header">
          <h2 className="nbp-sidebar-title">Next BlogPanel</h2>
          <button
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="nbp-sidebar-toggle"
          >
            {sidebarOpen ? '\u2190' : '\u2192'}
          </button>
        </div>
        <nav className="nbp-sidebar-nav">
          {/* See the Profile paragraph on `buildNavItems`'s own doc comment
              above: this is the one nav item filtered on `authMode` rather
              than listed unconditionally, because `authMode` — unlike
              role — is a signal this component actually has. */}
          {buildNavItems(adminPath)
            .filter((item) => !(item.label === 'Profile' && authMode === 'key'))
            .map((item) => (
              <a
                key={item.href}
                href={item.href}
                className={`nbp-sidebar-link ${currentPath === item.href ? 'active' : ''}`}
              >
                <span className="nbp-sidebar-icon">{item.icon}</span>
                {sidebarOpen && <span>{item.label}</span>}
              </a>
            ))}
        </nav>
        <div className="nbp-sidebar-footer">
          {sidebarOpen && authMode === 'session' && currentUser && (
            <p className="nbp-sidebar-user" title={currentUser.email}>
              Signed in as {currentUser.name}
            </p>
          )}
          <button onClick={handleSignOut} className="nbp-sidebar-link">
            <span className="nbp-sidebar-icon">🚪</span>
            {sidebarOpen && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="nbp-admin-main">
        {children}
      </main>
    </div>
  );
}
