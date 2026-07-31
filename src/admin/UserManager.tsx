'use client';

import { useEffect, useState, useCallback } from 'react';
import { useAdminApi } from './hooks';

type UserRole = 'admin' | 'editor' | 'author';

interface UserItem {
  _id: string;
  email: string;
  name: string;
  role: UserRole;
  active: boolean;
  lastLoginAt?: string;
  createdAt: string;
}

/** What's shown once in the reveal panel below — a create or a reset, never both at once. */
interface RevealedSecret {
  label: string;
  password: string;
}

/**
 * Convenience default for the "Generate" button only — deliberately not a
 * copy of `MIN_PASSWORD_LENGTH` (`src/lib/passwords.ts`), which this
 * component does not import: that module also pulls in `node:crypto` for
 * scrypt hashing, and importing it here would drag a Node built-in into a
 * `'use client'` bundle for the sake of one number. `CreateUserSchema` /
 * `ResetPasswordSchema` are the actual enforcement point — a password this
 * generator wouldn't produce (too short, admin typed one by hand) is
 * rejected there and its message renders through the same `nbp-error` path
 * as any other validation failure.
 *
 * Excludes visually-ambiguous characters (0/O, 1/l/I) — this string is
 * handed to someone else, often read aloud or typed back from a screenshot.
 */
function generateTemporaryPassword(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const length = 16;
  const values = new Uint32Array(length);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(values);
  } else {
    // Only reachable in an environment with no Web Crypto at all — not a
    // security boundary this codebase otherwise relies on client-side.
    for (let i = 0; i < length; i++) values[i] = Math.floor(Math.random() * 0xffffffff);
  }
  return Array.from(values, (v) => alphabet[v % alphabet.length]).join('');
}

/**
 * Admin surface for `src/api/users.ts` (Task 5) — who else can sign in to
 * this panel, and as what role. Modeled on `RedirectManager.tsx`'s
 * fetch-on-mount table / create-form / error shape, with the reveal-once
 * secret flow lifted from `ApiTokensSection` (`SettingsPage.tsx`): a
 * temporary password is only ever visible in the response to the request
 * that set it, so it is shown here exactly once, with a copy control, and
 * never persisted to component state beyond that.
 */
export function UserManager() {
  const api = useAdminApi();
  const [users, setUsers] = useState<UserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<UserRole>('author');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  // The success counterpart to `error` — a distinct state, not a second
  // meaning layered onto `error`, so a successful action (currently only
  // "Resync bylines") never renders through the `nbp-error` box. See
  // `.nbp-success` in globals.css.
  const [notice, setNotice] = useState('');
  const [revealed, setRevealed] = useState<RevealedSecret | null>(null);
  const [copied, setCopied] = useState(false);
  const [updatingRole, setUpdatingRole] = useState<string | null>(null);
  const [togglingActive, setTogglingActive] = useState<string | null>(null);
  const [resettingPassword, setResettingPassword] = useState<string | null>(null);
  const [resyncingBylines, setResyncingBylines] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/users');
      setUsers(res.data || []);
    } catch (err: any) {
      setError(err.message || 'Failed to load users');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleGeneratePassword = () => {
    setPassword(generateTemporaryPassword());
  };

  const handleCreate = async () => {
    if (!email.trim() || !name.trim() || !password) return;
    setCreating(true);
    setError('');
    setNotice('');
    try {
      const res = await api.post('/users', { email: email.trim(), name: name.trim(), role, password });
      setRevealed({ label: `Temporary password for ${res.data.email}`, password });
      setCopied(false);
      setEmail('');
      setName('');
      setRole('author');
      setPassword('');
      void loadUsers();
    } catch (err: any) {
      // EMAIL_EXISTS / VALIDATION_ERROR arrive as a 400/409 `{ error: { code,
      // message } }`; `useAdminApi` already turns that into `err.message`, so
      // (same as RedirectManager's hygiene refusals) there is nothing
      // code-specific to branch on — the message is written to be shown as-is.
      setError(err.message || 'Failed to create user');
    } finally {
      setCreating(false);
    }
  };

  const handleRoleChange = async (user: UserItem, nextRole: UserRole) => {
    setUpdatingRole(user._id);
    setError('');
    setNotice('');
    try {
      const res = await api.put(`/users?id=${user._id}`, { role: nextRole });
      setUsers((prev) => prev.map((u) => (u._id === user._id ? res.data : u)));
    } catch (err: any) {
      // A LAST_ACTIVE_ADMIN refusal (demoting the last active admin) lands
      // here. `users` is left untouched on failure, so the select simply
      // reflects the unchanged server-side role rather than the request that
      // didn't take — the error message is what tells the admin why.
      setError(err.message || 'Failed to change role');
    } finally {
      setUpdatingRole(null);
    }
  };

  const handleToggleActive = async (user: UserItem) => {
    const next = !user.active;
    const question = next
      ? `Reactivate ${user.email}? They will be able to sign in again.`
      : `Deactivate ${user.email}? They will be signed out everywhere and unable to sign in.`;
    if (!confirm(question)) return;
    setTogglingActive(user._id);
    setError('');
    setNotice('');
    try {
      const res = await api.put(`/users?id=${user._id}`, { active: next });
      setUsers((prev) => prev.map((u) => (u._id === user._id ? res.data : u)));
    } catch (err: any) {
      // Same LAST_ACTIVE_ADMIN guard as above, on the deactivate path — the
      // one place this refusal exists to prevent a permanent lockout, so it
      // must render, never fail silently.
      setError(err.message || 'Failed to update user');
    } finally {
      setTogglingActive(null);
    }
  };

  const handleResetPassword = async (user: UserItem) => {
    if (
      !confirm(`Reset ${user.email}'s password? They will be signed out everywhere and given a new temporary password.`)
    )
      return;
    setResettingPassword(user._id);
    setError('');
    setNotice('');
    try {
      const generated = generateTemporaryPassword();
      await api.post(`/users?action=reset-password&id=${user._id}`, { password: generated });
      setRevealed({ label: `New temporary password for ${user.email}`, password: generated });
      setCopied(false);
    } catch (err: any) {
      setError(err.message || 'Failed to reset password');
    } finally {
      setResettingPassword(null);
    }
  };

  /**
   * `POST ?action=resync-bylines` (`src/api/users.ts`) re-takes the byline
   * snapshot `createPost` took of this account's profile at write time, on
   * every post it owns. That snapshot goes stale the moment the account's
   * name/avatar/bio/url changes since — this is what un-stales it, and it
   * rewrites history: posts that already published under the old byline get
   * silently overwritten with the current one. The confirm() says so.
   *
   * The response's `updated` count is surfaced through `notice` /
   * `.nbp-success` — not `error` / `.nbp-error`. An admin who just succeeded
   * is owed a result that doesn't read as a failure.
   */
  const handleResyncBylines = async (user: UserItem) => {
    if (
      !confirm(
        `Resync ${user.email}'s byline on every post they've written? This overwrites the name/avatar/bio/url ` +
          `stored on those posts — including already-published ones — with ${user.email}'s current profile.`
      )
    )
      return;
    setResyncingBylines(user._id);
    setError('');
    setNotice('');
    try {
      const res = await api.post(`/users?action=resync-bylines&id=${user._id}`);
      const count = res.data.updated;
      setNotice(`Resynced ${count} post${count === 1 ? '' : 's'} to ${user.email}'s current byline.`);
    } catch (err: any) {
      setError(err.message || 'Failed to resync bylines');
    } finally {
      setResyncingBylines(null);
    }
  };

  const copyRevealed = () => {
    if (!revealed) return;
    void navigator.clipboard.writeText(revealed.password);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const formatDate = (d?: string) => {
    if (!d) return 'Never';
    return new Date(d).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="nbp-user-manager">
      <div className="nbp-page-header">
        <h1 className="nbp-page-title">Users</h1>
      </div>

      {error && <div className="nbp-error">{error}</div>}
      {notice && <div className="nbp-success">{notice}</div>}

      {revealed && (
        <div className="nbp-secret-reveal">
          <div className="nbp-secret-label">{revealed.label} — save it now, it will not be shown again</div>
          <div className="nbp-secret-row">
            <code className="nbp-secret-value">{revealed.password}</code>
            <button onClick={copyRevealed} className="nbp-btn nbp-btn-primary">
              {copied ? 'Copied!' : 'Copy'}
            </button>
          </div>
          <button onClick={() => setRevealed(null)} className="nbp-secret-dismiss">
            Dismiss
          </button>
        </div>
      )}

      <div className="nbp-category-form">
        <h3>Add User</h3>
        <div className="nbp-form-row">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="nbp-input"
            placeholder="Email"
          />
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="nbp-input"
            placeholder="Full name"
          />
        </div>
        <div className="nbp-form-row">
          <select value={role} onChange={(e) => setRole(e.target.value as UserRole)} className="nbp-select">
            <option value="author">Author — create &amp; edit own posts</option>
            <option value="editor">Editor — manage all posts, categories &amp; media</option>
            <option value="admin">Admin — everything, including settings, tokens &amp; users</option>
          </select>
          <input
            type="text"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="nbp-input"
            placeholder="Temporary password"
          />
          <button type="button" onClick={handleGeneratePassword} className="nbp-btn">
            Generate
          </button>
        </div>
        <div className="nbp-form-actions">
          <button
            onClick={handleCreate}
            className="nbp-btn nbp-btn-primary"
            disabled={creating || !email.trim() || !name.trim() || !password}
          >
            {creating ? 'Creating...' : 'Add User'}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="nbp-loading">Loading users...</div>
      ) : users.length === 0 ? (
        <div className="nbp-empty-state">
          <p>No users yet.</p>
        </div>
      ) : (
        <table className="nbp-table">
          <thead>
            <tr>
              <th>Email</th>
              <th>Name</th>
              <th>Role</th>
              <th>Status</th>
              <th>Last login</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u._id}>
                <td>{u.email}</td>
                <td>{u.name}</td>
                <td>
                  <select
                    value={u.role}
                    onChange={(e) => handleRoleChange(u, e.target.value as UserRole)}
                    disabled={updatingRole === u._id}
                    className="nbp-select"
                    aria-label={`Role for ${u.email}`}
                  >
                    <option value="author">Author</option>
                    <option value="editor">Editor</option>
                    <option value="admin">Admin</option>
                  </select>
                </td>
                <td>
                  {u.active ? (
                    <span className="nbp-badge nbp-badge-green">active</span>
                  ) : (
                    <span className="nbp-badge nbp-badge-gray">inactive</span>
                  )}
                </td>
                <td className="nbp-text-muted">{formatDate(u.lastLoginAt)}</td>
                <td>
                  <div className="nbp-actions">
                    <button
                      onClick={() => handleToggleActive(u)}
                      disabled={togglingActive === u._id}
                      className={`nbp-btn nbp-btn-sm ${u.active ? 'nbp-btn-danger' : ''}`}
                    >
                      {togglingActive === u._id ? 'Saving...' : u.active ? 'Deactivate' : 'Reactivate'}
                    </button>
                    <button
                      onClick={() => handleResetPassword(u)}
                      disabled={resettingPassword === u._id}
                      className="nbp-btn nbp-btn-sm"
                    >
                      {resettingPassword === u._id ? 'Resetting...' : 'Reset password'}
                    </button>
                    <button
                      onClick={() => handleResyncBylines(u)}
                      disabled={resyncingBylines === u._id}
                      className="nbp-btn nbp-btn-sm"
                    >
                      {resyncingBylines === u._id ? 'Resyncing...' : 'Resync bylines'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
