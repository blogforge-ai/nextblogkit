'use client';

import { useEffect, useState, useCallback } from 'react';
import { useAdminApi } from './hooks';

type RedirectSource = 'slug-change' | 'manual';
type RedirectStatusCode = 301 | 302;

interface RedirectItem {
  _id: string;
  from: string;
  to: string;
  statusCode: RedirectStatusCode;
  source: RedirectSource;
  createdBy: string;
  createdAt: string;
}

/**
 * Admin surface for `src/api/redirects.ts` (Task 5). Modeled on
 * `AuditLog.tsx` (fetch-on-mount table) plus `ApiTokensSection`'s
 * create-form / error-surface flow in `SettingsPage.tsx`.
 *
 * `GET /redirects` is public and minimal for the edge middleware
 * (`{ from, to, statusCode }`, no auth, ETag'd) but returns the full record —
 * `_id`, `source`, `createdBy`, `createdAt` — once authenticated. This
 * component always goes through `useAdminApi`, which always attaches the
 * admin's Bearer key, so it always gets the full shape.
 */
export function RedirectManager() {
  const api = useAdminApi();
  const [redirects, setRedirects] = useState<RedirectItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [statusCode, setStatusCode] = useState<RedirectStatusCode>(301);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState('');

  const loadRedirects = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/redirects');
      setRedirects(res.data || []);
    } catch (err: any) {
      setError(err.message || 'Failed to load redirects');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadRedirects();
  }, [loadRedirects]);

  const handleCreate = async () => {
    if (!from.trim() || !to.trim()) return;
    setCreating(true);
    setError('');
    try {
      await api.post('/redirects', { from: from.trim(), to: to.trim(), statusCode });
      setFrom('');
      setTo('');
      setStatusCode(301);
      void loadRedirects();
    } catch (err: any) {
      // Hygiene refusals (SELF_REDIRECT / SHADOWS_LIVE_POST / ...) arrive as
      // a 400 `{ error: { code, message } }`; `useAdminApi` turns that into
      // `err.message` already, so there is nothing code-specific to branch on
      // here — the message is written to be shown as-is.
      setError(err.message || 'Failed to create redirect');
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this redirect? Anything still linking to the old URL will start 404ing.')) return;
    setDeleting(id);
    setError('');
    try {
      await api.del(`/redirects?id=${id}`);
      setRedirects((prev) => prev.filter((r) => r._id !== id));
    } catch (err: any) {
      setError(err.message || 'Failed to delete redirect');
    } finally {
      setDeleting(null);
    }
  };

  const formatDate = (d: string) =>
    new Date(d).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

  return (
    <div className="nbp-redirect-manager">
      <div className="nbp-page-header">
        <h1 className="nbp-page-title">Redirects</h1>
      </div>

      {error && <div className="nbp-error">{error}</div>}

      <div className="nbp-category-form">
        <h3>Add Redirect</h3>
        <div className="nbp-form-row">
          <input
            type="text"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="nbp-input"
            placeholder="From (e.g. /old-page)"
          />
          <input
            type="text"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="nbp-input"
            placeholder="To (e.g. /new-page)"
          />
        </div>
        <div className="nbp-form-row" style={{ alignItems: 'center' }}>
          <label className="nbp-checkbox-label">
            <input
              type="radio"
              name="nbp-redirect-status-code"
              checked={statusCode === 301}
              onChange={() => setStatusCode(301)}
            />
            301 — Permanent
          </label>
          <label className="nbp-checkbox-label">
            <input
              type="radio"
              name="nbp-redirect-status-code"
              checked={statusCode === 302}
              onChange={() => setStatusCode(302)}
            />
            302 — Temporary
          </label>
        </div>
        <div className="nbp-form-actions">
          <button
            onClick={handleCreate}
            className="nbp-btn nbp-btn-primary"
            disabled={creating || !from.trim() || !to.trim()}
          >
            {creating ? 'Creating...' : 'Add Redirect'}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="nbp-loading">Loading redirects...</div>
      ) : redirects.length === 0 ? (
        <div className="nbp-empty-state">
          <p>No redirects yet.</p>
        </div>
      ) : (
        <table className="nbp-table">
          <thead>
            <tr>
              <th>From &rarr; To</th>
              <th>Type</th>
              <th>Source</th>
              <th>Created by</th>
              <th>Created at</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {redirects.map((r) => (
              <tr key={r._id}>
                <td>
                  <span>{r.from}</span> &rarr; <span>{r.to}</span>
                </td>
                <td>{r.statusCode}</td>
                <td>
                  {r.source === 'slug-change' ? (
                    <span className="nbp-badge nbp-badge-gray">slug change</span>
                  ) : (
                    <span className="nbp-text-muted">manual</span>
                  )}
                </td>
                <td>{r.createdBy}</td>
                <td className="nbp-text-muted">{formatDate(r.createdAt)}</td>
                <td>
                  <button
                    onClick={() => handleDelete(r._id)}
                    disabled={deleting === r._id}
                    className="nbp-btn nbp-btn-sm nbp-btn-danger"
                  >
                    {deleting === r._id ? 'Deleting...' : 'Delete'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
