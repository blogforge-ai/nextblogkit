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
    { label: 'Settings', href: `${adminPath}/settings`, icon: '⚙️' },
  ];
}

export function AdminLayout({ children, apiKey, apiPath, adminPath = '/admin/blog', basePath = '/blog' }: AdminLayoutProps) {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [inputKey, setInputKey] = useState('');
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

    const stored = sessionStorage.getItem('blogpanel_api_key');
    const key = stored || apiKey;
    if (!key) {
      setInitializing(false);
      return;
    }

    const base = apiPath || getApiBase();
    fetch(`${base}/settings`, {
      headers: { Authorization: `Bearer ${key}` },
    })
      .then((res) => {
        if (res.ok) {
          setIsAuthenticated(true);
        } else {
          sessionStorage.removeItem('blogpanel_api_key');
        }
      })
      .catch(() => {
        // Network error — still allow if key exists (offline tolerance)
        if (key) setIsAuthenticated(true);
      })
      .finally(() => setInitializing(false));
  }, [apiKey, apiPath]);

  const [loginError, setLoginError] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputKey.trim()) return;

    setLoginError('');
    setLoginLoading(true);

    try {
      const base = apiPath || getApiBase();
      const res = await fetch(`${base}/settings`, {
        headers: { Authorization: `Bearer ${inputKey}` },
      });

      if (res.ok) {
        sessionStorage.setItem('blogpanel_api_key', inputKey);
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
          <p className="nbp-login-subtitle">Enter your API key to continue</p>
          <form onSubmit={handleLogin}>
            <input
              type="password"
              value={inputKey}
              onChange={(e) => setInputKey(e.target.value)}
              placeholder="Enter API key"
              className="nbp-login-input"
              autoFocus
              disabled={loginLoading}
            />
            {loginError && <p className="nbp-login-error">{loginError}</p>}
            <button type="submit" className="nbp-login-btn" disabled={loginLoading}>
              {loginLoading ? 'Verifying...' : 'Sign In'}
            </button>
          </form>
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
          {buildNavItems(adminPath).map((item) => (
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
          <button
            onClick={() => {
              sessionStorage.removeItem('blogpanel_api_key');
              setIsAuthenticated(false);
            }}
            className="nbp-sidebar-link"
          >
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
