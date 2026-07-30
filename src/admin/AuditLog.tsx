'use client';

import { useEffect, useState, useCallback } from 'react';
import { useAdminApi, getAdminPath } from './hooks';

interface AuditPrincipal {
  kind: 'master' | 'token';
  id?: string;
  name?: string;
  role?: string;
}

interface AuditResource {
  type: 'post' | 'category' | 'media' | 'settings' | 'token' | 'redirect' | 'user';
  id?: string;
  label?: string;
}

interface AuditEntry {
  _id: string;
  at: string;
  principal: AuditPrincipal;
  action: string;
  resource: AuditResource;
  summary: string;
}

const RESOURCE_TYPES = ['post', 'category', 'media', 'settings', 'token', 'redirect', 'user'] as const;

function principalLabel(principal: AuditPrincipal): string {
  if (principal.kind === 'master') return 'Master key';
  return `${principal.name ?? 'Unknown'} (${principal.role ?? 'unknown'})`;
}

export function AuditLog() {
  const api = useAdminApi();
  const adminPath = getAdminPath();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [principalId, setPrincipalId] = useState('');
  const [resourceType, setResourceType] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const limit = 20;

  const loadEntries = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      let path = `/audit?page=${page}&limit=${limit}`;
      if (principalId) path += `&principalId=${encodeURIComponent(principalId)}`;
      if (resourceType) path += `&resourceType=${resourceType}`;

      const res = await api.get(path);
      setEntries(res.data || []);
      setTotal(res.meta?.total || 0);
    } catch (err: any) {
      setError(err.message || 'Failed to load the audit log');
    } finally {
      setLoading(false);
    }
  }, [page, principalId, resourceType, api]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const totalPages = Math.ceil(total / limit);

  const resourceHref = (resource: AuditResource): string | null => {
    if (!resource.id) return null;
    switch (resource.type) {
      case 'post':
        return `${adminPath}/${resource.id}/edit`;
      case 'category':
        return `${adminPath}/categories`;
      case 'media':
        return `${adminPath}/media`;
      case 'token':
      case 'settings':
        return `${adminPath}/settings`;
      default:
        return null;
    }
  };

  return (
    <div className="nbp-audit-log">
      <div className="nbp-page-header">
        <h1 className="nbp-page-title">Audit Log</h1>
      </div>

      {/* Filters */}
      <div className="nbp-filters">
        <input
          type="text"
          placeholder="Filter by principal ID..."
          value={principalId}
          onChange={(e) => {
            setPrincipalId(e.target.value);
            setPage(1);
          }}
          className="nbp-input nbp-search-input"
        />
        <select
          value={resourceType}
          onChange={(e) => {
            setResourceType(e.target.value);
            setPage(1);
          }}
          className="nbp-select"
        >
          <option value="">All Resource Types</option>
          {RESOURCE_TYPES.map((type) => (
            <option key={type} value={type}>
              {type.charAt(0).toUpperCase() + type.slice(1)}
            </option>
          ))}
        </select>
      </div>

      {error && <div className="nbp-error">{error}</div>}

      {/* Table */}
      {loading ? (
        <div className="nbp-loading">Loading audit log...</div>
      ) : entries.length === 0 ? (
        <div className="nbp-empty-state">
          <p>No audit entries found.</p>
        </div>
      ) : (
        <table className="nbp-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Principal</th>
              <th>Action</th>
              <th>Resource</th>
              <th>Summary</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => {
              const href = resourceHref(entry.resource);
              return (
                <tr key={entry._id}>
                  <td>{new Date(entry.at).toLocaleString()}</td>
                  <td>{principalLabel(entry.principal)}</td>
                  <td>{entry.action}</td>
                  <td>
                    {href ? (
                      <a href={href}>{entry.resource.label || entry.resource.type}</a>
                    ) : (
                      entry.resource.label || entry.resource.type
                    )}
                  </td>
                  <td>{entry.summary}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="nbp-pagination-admin">
          <button
            onClick={() => setPage(page - 1)}
            disabled={page <= 1}
            className="nbp-btn nbp-btn-sm"
          >
            Previous
          </button>
          <span>
            Page {page} of {totalPages} ({total} entries)
          </span>
          <button
            onClick={() => setPage(page + 1)}
            disabled={page >= totalPages}
            className="nbp-btn nbp-btn-sm"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
