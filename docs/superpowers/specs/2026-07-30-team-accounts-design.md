# next-blogpanel 1.4.0 (part 3 of 3) — Team Accounts

**Date:** 2026-07-30
**Status:** Approved, ready for implementation planning
**Builds on:** the `isr-caching` branch, which already carries part 1 (ISR + revalidation) and part 2 (page variants).
**Release train:** the last of three specs shipping together as 1.4.0. Working version stays `1.3.0` during development; the bump happens once all three parts are merged.

## Summary

People log into the admin panel with an email and a password instead of pasting a shared API key. Each person is a real account with a role, a profile that becomes their byline, and a server-side session that an admin can revoke instantly. This is the arm 1.2.0 designed for: `Principal` is a discriminated union specifically so a `{ kind: 'user' }` member could be added without touching a single route, permission check, or audit call.

Decisions taken during brainstorm, each closing off a large alternative:

- **No email.** Admins create users with a temporary password handed over out of band; users change it after first login; admins reset forgotten ones the same way. No mail transport, no invite tokens, no reset-link expiry — and no new dependency. Email invites/resets are a later release if they earn one.
- **HttpOnly cookie sessions**, not a token in `sessionStorage`. JavaScript can never read the credential, which is the actual security gain over today's model.
- **Master-key bootstrap.** The first account is created by signing in with `BLOGPANEL_API_KEY` and using the Users page. No first-run setup screen — that would mean an unauthenticated user-creating route on every fresh deploy.
- **Byline snapshot plus an explicit resync action.** A post records its author at creation; an admin can later refresh a user's bylines on demand.
- **Server-side sessions**, not stateless JWTs: revocation is the feature, and a denylist for JWTs is the session table with extra steps. Human sessions are also kept separate from API tokens — conflating them would put people's logins in the API Tokens list and muddle two different lifetimes.

## Goals

1. A person signs into the admin panel with email and password; the credential is never readable by page JavaScript.
2. Deactivating a user, changing their role, or changing their password ends their active sessions immediately.
3. Every existing authentication path — master key, API tokens — keeps working byte-identically; an install that never creates a user sees no behavioural change beyond a login screen offering two methods.
4. A logged-in user's actions are attributed to them by name in the audit log, and their posts are owned by them for the existing ownership rules.
5. Posts created by a user carry that user's profile as the byline, and an admin can resync past bylines deliberately.
6. No new npm dependency: password hashing and session tokens use `node:crypto`.

## Non-goals

- **Email of any kind** — invites, password-reset links, notifications.
- **Public/reader accounts.** Users authenticate to the admin panel only. No reader login, no comment identity.
- **SSO/OAuth/2FA.** Later releases if demanded; the `Principal` union accommodates more kinds without route changes.
- **Hard-deleting users.** Deactivation only — a deleted user would orphan `ownerId` references and blank audit history.
- **Per-user API tokens.** Tokens stay machine credentials; people use sessions.

---

## 1. Data model

### `nbk_users`

| Field | Notes |
|---|---|
| `email` | Lowercased on write; **unique index**. The login identifier. |
| `passwordHash`, `passwordSalt` | scrypt output and its 16-byte random salt (§2). |
| `name` | Display name; becomes the byline name. |
| `avatar?`, `bio?`, `url?` | Profile fields, deliberately the same shape posts already store in `author`, so a byline snapshot is a straight copy. |
| `role` | The existing `'admin' \| 'editor' \| 'author'` — no new role vocabulary. |
| `active` | `false` blocks login and kills sessions. Users are never hard-deleted. |
| `createdAt`, `passwordChangedAt`, `lastLoginAt?` | `lastLoginAt` powers the Users table's "last seen" column. |

### `nbk_sessions`

| Field | Notes |
|---|---|
| `tokenHash` | sha256 of a 32-byte random token — the plaintext is set in the cookie and never stored, the same discipline `nbk_api_tokens` already follows. **Indexed.** |
| `userId` | Owner; indexed, so revoking all of a user's sessions is one delete. |
| `createdAt`, `expiresAt`, `lastSeenAt` | Absolute 30-day expiry. `lastSeenAt` is refreshed only when the stored value is more than a day old, so an active admin does not cause a write per request. **TTL index on `expiresAt`**, the same mechanism `migrate` already applies to the audit trail. |

## 2. Password and token crypto (`src/lib/passwords.ts`, `src/lib/sessions.ts`)

```ts
export function hashPassword(plain: string): { hash: string; salt: string };
export function verifyPassword(plain: string, hash: string, salt: string): boolean;
```

`scrypt` from `node:crypto` with explicit, single-sourced parameters (`N=16384, r=8, p=1, keylen=64`) and a 16-byte random salt per user. Verification compares with `timingSafeEqual`.

**This is deliberately not the `sha256` used for API tokens**, and the module says so in a header comment: sha256 is correct for a 256-bit random token and wrong for a human-chosen password. Nobody should later "unify" them.

Passwords must be at least 12 characters, enforced by the zod schema on every route that sets one.

Session tokens are `randomBytes(32).toString('hex')`, stored as sha256 — reusing the token discipline that already exists.

## 3. Auth routes (`src/api/auth.ts`, scaffolded at `{apiPath}/auth/…`)

| Route | Behaviour |
|---|---|
| `POST /auth/login` | Email + password → session + `Set-Cookie`. **Every failure returns the same `401 Invalid email or password`** — unknown email, wrong password, and deactivated account are indistinguishable, and the unknown-email path still performs a scrypt verification against a dummy hash so it is not measurably faster. Sets `lastLoginAt`. |
| `POST /auth/logout` | Deletes the session row, clears the cookie. Succeeds even with no valid session. |
| `GET /auth/me` | The current user (never the hash/salt), or 401. |
| `POST /auth/change-password` | Requires the current password; rotates hash and `passwordChangedAt`; deletes **all other** sessions and keeps the caller's. |

**The cookie**: name `nbk_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age` matching the session, and `Secure` whenever `BLOGPANEL_SITE_URL` is `https://` (so local http development still works).

## 4. `requireAuth` and CSRF (`src/api/middleware.ts`)

`Principal` gains its third member — the one 1.2.0 anticipated in writing:

```ts
| { kind: 'user'; id: string; email: string; name: string; role: Role }
```

`requireAuth` tries the session cookie **after** the master key and API token, so no existing request path changes: read the cookie → look up the session by hash → reject when expired or the user is inactive → return the user principal. Everything downstream (`can`, `canEditPost`, `recordAudit`) already speaks `Principal`. `toAuditPrincipal` gains a `user` arm so the audit log shows a person's name rather than a token's.

**CSRF.** Cookies are sent automatically, so cookie-authenticated **mutating** requests (POST/PUT/PATCH/DELETE) additionally require an `Origin` header matching the site's own origin; a mismatch is `403 CSRF_ORIGIN_MISMATCH`, named so the failure is diagnosable. `SameSite=Lax` already blocks cross-site form posts; this is defence in depth for the fetch case. **Bearer-token requests are exempt** — they carry no ambient credential, and failing CI pipelines over CSRF would be nonsense.

New permission action `users:write`, granted to `admin` only. The 1.2.0 route-enumeration test picks the new mutating routes up automatically.

## 5. Admin surfaces

- **Login** (`AdminLayout`): email + password by default, with a "Sign in with an API key" toggle revealing today's field. The key path is the master-key bootstrap and the break-glass credential; it must never disappear, and its existing `sessionStorage` flow is untouched.
- **Users page** (`/admin/blog/users`, `users:write`): table of email, name, role, status, last login; create (email, name, role, temporary password shown once for the admin to hand over); change role; deactivate/reactivate; reset password. No delete.
- **Profile page** (`/admin/blog/profile`, any signed-in user): edit own name, avatar, bio, url — the byline fields — and change password. The one page an `author` reaches besides posts.
- **Post editor**: no visible change; the byline comes from the profile automatically.

## 6. Bylines

`createPost` already receives the principal. When `principal.kind === 'user'`, the post's `author` object is copied from that user's profile instead of the Settings default author.

**Resync** is an explicit per-user admin action on the Users page: rewrite the `author` object on every post that user owns to their current profile, reporting how many posts changed. Explicit because silently rewriting historical bylines is exactly what "snapshot" exists to prevent; it also fires the existing revalidation so affected pages regenerate.

## 7. Migration and compatibility

`migrate` creates the new indexes (unique `email`, session `tokenHash`/`userId`, TTL on `expiresAt`) in its existing idempotent style. Nothing else changes: master key and API tokens authenticate exactly as before, existing posts keep their bylines and `ownerId`s, and an install that never creates a user is unaffected apart from a login screen offering a second method. Docs carry the same honest carve-out as parts 1 and 2 for installs that never re-scaffold: the auth routes must exist for password login to work, so a hand-upgrade needs those route files added.

## 8. Error handling

- Login failures are uniform and generic (§3) — no user enumeration.
- An expired or unknown session is simply "not authenticated"; the panel shows the login screen rather than an error.
- A deactivated user's live request fails at `requireAuth` on the next call, because the session lookup checks `active`.
- Password-setting routes reject under-length passwords with a field-level message.
- Session writes that fail (e.g. `lastSeenAt` refresh) must never fail the request they ride along with — best-effort, the audit-write philosophy.

## 9. Testing

- Password hash/verify round-trip; wrong password fails; salts differ per user; `verifyPassword` uses a timing-safe comparison.
- Session create → lookup → expiry; revocation on deactivate, role change, and password change; the TTL index exists after `migrate`.
- Login uniformity: unknown email, wrong password, and deactivated user produce identical status and body.
- `requireAuth` resolves all three principal kinds, with the master key still taking precedence.
- CSRF: cookie-authenticated mutation with a foreign `Origin` is refused; the same request with a Bearer token is allowed; safe methods are unaffected.
- `users:write` refused for `editor`/`author`; the route-enumeration test covers the new routes automatically.
- Byline snapshot on create by a user; resync rewrites owned posts and reports the count.
- The full existing suite (692 at spec time) passes unchanged.

## Risks

| Risk | Mitigation |
|---|---|
| scrypt's CPU cost on a hot login route enables a slow-loris style resource attack | Parameters single-sourced and documented; login is the only route that hashes; rate limiting is noted as a deployment concern in the docs rather than reimplemented here |
| Cookie flags wrong behind a proxy (Secure on http, or vice versa) | `Secure` derives from `BLOGPANEL_SITE_URL`'s scheme, the one value that already describes the deployed origin; documented |
| An admin deactivates the last admin account and locks the team out | The master key always works and is always `admin` — the documented break-glass path; the Users page warns before deactivating the last active admin |
| Byline resync rewrites something the user did not expect | Explicit per-user action, reports the count, never automatic |
