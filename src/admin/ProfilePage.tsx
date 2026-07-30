'use client';

import { useEffect, useState, useCallback } from 'react';
import { useAdminApi } from './hooks';

/**
 * The shape `GET /auth/me` (`src/api/auth.ts`) returns for a `kind: 'user'`
 * principal — the fields this page can edit (`name`/`avatar`/`bio`/`url`,
 * via `PUT /users?self=1`) plus the ones it only displays (`email`, `role`).
 * Deliberately not the full `PublicUser` from `src/lib/types.ts` (which also
 * carries `active`/timestamps/an `ObjectId`-typed `_id`) — same reasoning as
 * `AdminLayout`'s local `SessionUser` type: every admin surface defines its
 * own response-shaped type rather than importing the DB-side one, so this
 * component doesn't go stale the moment that shape changes in a way it
 * doesn't care about.
 */
interface SelfUser {
  _id: string;
  email: string;
  name: string;
  avatar?: string;
  bio?: string;
  url?: string;
  role: string;
}

/**
 * What `GET /auth/me` returns instead for a master key or an API token —
 * `auth.ts`'s `me()` hands back the `Principal` itself in that case, and
 * neither `kind` ever appears on a `SelfUser` above, so its mere presence is
 * enough to tell the two apart without inspecting anything else.
 */
interface MachinePrincipal {
  kind: 'master' | 'token';
}

type MeResponse = SelfUser | MachinePrincipal;

function isMachinePrincipal(me: MeResponse): me is MachinePrincipal {
  return 'kind' in me;
}

/**
 * Self-service profile + password page (Task 8 of the team-accounts plan).
 * Two independent cards, modeled on `RedirectManager`/`UserManager`'s
 * fetch-on-mount / error-surface shape — independent because they save to
 * two entirely different endpoints and either can fail without the other:
 *
 *   - Profile (name/avatar/bio/url) saves via `PUT /users?self=1`
 *     (`src/api/users.ts`'s `updateSelf`), which requires no `users:write`
 *     grant — every role can reach this card fully.
 *   - Password (current + new) posts to `POST /auth/change-password`
 *     (`src/api/auth.ts`), surfacing that endpoint's messages as-is,
 *     including the minimum-length refusal for a too-short new password and
 *     the wrong-current-password refusal.
 *
 * Only meaningful for a session-authenticated caller: a master key or API
 * token has no `nbk_users` row, hence no profile and no password of its own.
 * `AdminLayout` (Task 6) tracks which of the two auth modes is active as
 * local component state that never reaches this page as a prop (see its
 * `AuthMode` comment) — a page rendered as `children` is a routing sibling,
 * not a descendant that could read it — so this page establishes the same
 * fact independently, the same way `RedirectManager` fetches its own data
 * rather than receiving it from a parent: by calling `GET /auth/me` itself
 * through `useAdminApi()` and checking the shape of what comes back. A
 * key-authenticated visitor gets a plain explanatory message instead of a
 * broken form reaching for fields (`email`, `name`, ...) a bare `Principal`
 * simply does not have.
 */
export function ProfilePage() {
  const api = useAdminApi();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [me, setMe] = useState<MeResponse | null>(null);

  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState('');
  const [bio, setBio] = useState('');
  const [url, setUrl] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profileSaved, setProfileSaved] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [passwordChanged, setPasswordChanged] = useState(false);

  const loadMe = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await api.get('/auth/me');
      const data = res.data as MeResponse;
      setMe(data);
      if (!isMachinePrincipal(data)) {
        setName(data.name || '');
        setAvatar(data.avatar || '');
        setBio(data.bio || '');
        setUrl(data.url || '');
      }
    } catch (err: any) {
      setLoadError(err.message || 'Failed to load your profile');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  const handleSaveProfile = async () => {
    if (!name.trim()) return;
    setSavingProfile(true);
    setProfileError('');
    setProfileSaved(false);
    try {
      const res = await api.put('/users?self=1', {
        name: name.trim(),
        avatar: avatar.trim(),
        bio: bio.trim(),
        url: url.trim(),
      });
      setMe((prev) => (prev && !isMachinePrincipal(prev) ? { ...prev, ...res.data } : prev));
      setProfileSaved(true);
      setTimeout(() => setProfileSaved(false), 2000);
    } catch (err: any) {
      // Nothing code-specific to branch on — a VALIDATION_ERROR from
      // `UpdateUserSchema` is written to be shown as-is, same as every other
      // admin surface's create/update refusal.
      setProfileError(err.message || 'Failed to update profile');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async () => {
    if (!currentPassword || !newPassword) return;
    setChangingPassword(true);
    setPasswordError('');
    setPasswordChanged(false);
    try {
      await api.post('/auth/change-password', { currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setPasswordChanged(true);
      setTimeout(() => setPasswordChanged(false), 2000);
    } catch (err: any) {
      // Covers both refusals `changePassword` (src/api/auth.ts) can send:
      // INVALID_PASSWORD (wrong current password) and the VALIDATION_ERROR
      // carrying `MIN_PASSWORD_LENGTH`'s message for a too-short new one.
      // Neither needs a distinct code-specific message here — `useAdminApi`
      // already turns the API's own message into `err.message`, and both are
      // written to be shown as-is.
      setPasswordError(err.message || 'Failed to change password');
    } finally {
      setChangingPassword(false);
    }
  };

  if (loading) return <div className="nbp-loading">Loading profile...</div>;

  const machine = me !== null && isMachinePrincipal(me);
  const selfUser = me !== null && !isMachinePrincipal(me) ? me : null;

  return (
    <div className="nbp-profile-page">
      <div className="nbp-page-header">
        <h1 className="nbp-page-title">Profile</h1>
      </div>

      {loadError && <div className="nbp-error">{loadError}</div>}

      {machine && (
        <div className="nbp-empty-state">
          <p>You&apos;re signed in with an API key, which has no profile or password of its own.</p>
          <p>Sign in with an email and password instead to edit your profile or change your password.</p>
        </div>
      )}

      {selfUser && (
        <div className="nbp-profile-grid">
          <div className="nbp-settings-section">
            <h2 className="nbp-section-title">Profile</h2>

            <div className="nbp-field">
              <label className="nbp-label" htmlFor="nbp-profile-email">Email</label>
              <input id="nbp-profile-email" type="email" value={selfUser.email} className="nbp-input" disabled readOnly />
            </div>
            <div className="nbp-field">
              <label className="nbp-label" htmlFor="nbp-profile-name">Name</label>
              <input
                id="nbp-profile-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="nbp-input"
              />
            </div>
            <div className="nbp-field">
              <label className="nbp-label" htmlFor="nbp-profile-avatar">Avatar URL</label>
              <input
                id="nbp-profile-avatar"
                type="url"
                value={avatar}
                onChange={(e) => setAvatar(e.target.value)}
                className="nbp-input"
                placeholder="https://..."
              />
            </div>
            <div className="nbp-field">
              <label className="nbp-label" htmlFor="nbp-profile-bio">Bio</label>
              <textarea
                id="nbp-profile-bio"
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                className="nbp-textarea"
                rows={3}
              />
            </div>
            <div className="nbp-field">
              <label className="nbp-label" htmlFor="nbp-profile-url">Profile URL</label>
              <input
                id="nbp-profile-url"
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                className="nbp-input"
                placeholder="https://..."
              />
            </div>

            {profileError && <div className="nbp-error">{profileError}</div>}

            <div className="nbp-form-actions">
              <button
                onClick={handleSaveProfile}
                className="nbp-btn nbp-btn-primary"
                disabled={savingProfile || !name.trim()}
              >
                {savingProfile ? 'Saving...' : profileSaved ? 'Saved!' : 'Save Profile'}
              </button>
            </div>
          </div>

          <div className="nbp-settings-section">
            <h2 className="nbp-section-title">Password</h2>

            <div className="nbp-field">
              <label className="nbp-label" htmlFor="nbp-password-current">Current Password</label>
              <input
                id="nbp-password-current"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="nbp-input"
                autoComplete="current-password"
              />
            </div>
            <div className="nbp-field">
              <label className="nbp-label" htmlFor="nbp-password-new">New Password</label>
              <input
                id="nbp-password-new"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="nbp-input"
                autoComplete="new-password"
              />
            </div>

            {passwordError && <div className="nbp-error">{passwordError}</div>}

            <div className="nbp-form-actions">
              <button
                onClick={handleChangePassword}
                className="nbp-btn nbp-btn-primary"
                disabled={changingPassword || !currentPassword || !newPassword}
              >
                {changingPassword ? 'Changing...' : passwordChanged ? 'Changed!' : 'Change Password'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
