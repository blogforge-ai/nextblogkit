# next-blogpanel 1.2.0 — Principals, Roles and Audit

**Date:** 2026-07-27
**Status:** Approved, ready for implementation planning
**Builds on:** `next-blogpanel@1.1.1`

## Summary

Give the package a notion of *who* is acting, three fixed roles that constrain what they may do, and an append-only record of what they did. Authentication today is a shared secret with no identity: `requireAuth` resolves a token, learns its name, and discards it to return `null`.

This release is deliberately the first of three. It delivers per-person accountability and "can edit but not delete" without building an auth system, and every line of it is a prerequisite for the accounts work that follows.

## Goals

1. Every authenticated request resolves to a named principal.
2. Three roles constrain what each principal may do, enforced by default-deny.
3. Authors are confined to posts they own.
4. Every mutation is attributable after the fact.
5. Existing deployments upgrade without breaking.

## Non-goals

- Email/password user accounts, sessions, login UI — deferred to 1.3.0.
- Invite flows and a user-management UI — deferred to 1.4.0.
- Compliance-grade tamper-evident audit. This is an accountability log, not an evidentiary one, and the docs will say so.
- Per-capability permission flags. Three fixed roles; presets over granular flags can come later if a real need appears.

---

## 1. Principals

`src/api/middleware.ts` currently returns `NextResponse | null`, discarding the identity it just resolved:

```ts
if (token === env.BLOGPANEL_API_KEY) return null;
const dbToken = await verifyApiToken(token);
if (dbToken) return null;          // <- name, id, everything, thrown away
```

Replace with an identity-resolving result:

```ts
export type Role = 'admin' | 'editor' | 'author';

export type Principal =
  | { kind: 'master' }
  | { kind: 'token'; id: string; name: string; role: Role };

export type AuthResult =
  | { ok: true; principal: Principal }
  | { ok: false; response: NextResponse<ApiErrorResponse> };

export function requireAuth(request: Request): Promise<AuthResult>;
```

Call sites move from `if (authError) return authError` to `if (!auth.ok) return auth.response`, and gain `auth.principal`.

`requireMasterAuth` becomes `can(principal, 'tokens:write')` — one enforcement mechanism rather than two.

**`kind` is a discriminated union specifically so 1.3.0 can add `{ kind: 'user'; id; email; role }` without touching any route.** The permission layer consumes `principal.role`, which all kinds carry.

### The public media route stays unauthenticated

`src/api/media-file.ts` serves public post images and has no auth check by design. It stays that way. Adding a principal requirement there would break every `<img>` on the public blog.

---

## 2. Roles and enforcement

```ts
type Action =
  | 'posts:create' | 'posts:update:any' | 'posts:delete' | 'posts:publish'
  | 'categories:write' | 'media:upload' | 'media:delete'
  | 'settings:write' | 'tokens:write' | 'audit:read';
```

| Action | admin | editor | author |
|---|:--:|:--:|:--:|
| `posts:create` | ✓ | ✓ | ✓ |
| `posts:update:any` | ✓ | ✓ | — (own only, §3) |
| `posts:delete` | ✓ | ✓ | ✗ |
| `posts:publish` | ✓ | ✓ | ✓ (own only) |
| `categories:write` | ✓ | ✓ | ✗ |
| `media:upload` | ✓ | ✓ | ✓ |
| `media:delete` | ✓ | ✓ | ✗ |
| `settings:write` | ✓ | ✗ | ✗ |
| `tokens:write` | ✓ | ✗ | ✗ |
| `audit:read` | ✓ | ✗ | ✗ |

Authors may publish their own posts: "add and edit" without publish would make the role unusable for its stated purpose.

### Default-deny

A single `can(principal: Principal, action: Action): boolean` in a new `src/lib/permissions.ts`, plus a `requirePermission(auth, action)` helper used by every route.

The likeliest defect in this release is not a wrong rule — it is a route nobody remembered to guard. So enforcement is default-deny: a test enumerates every exported route handler and asserts each one calls `requirePermission`. A new unguarded route fails the suite rather than silently granting access.

`{ kind: 'master' }` returns `true` for every action. It is the break-glass credential, and `docs/api.md` says so explicitly rather than leaving it implied.

---

## 3. Ownership

`BlogPost` gains `ownerId?: string` — the token `_id` as a string, or the literal `'master'`. Set at creation from the acting principal; never accepted from request input, since a client-supplied owner is an impersonation vector.

Authors may update and publish only posts where `ownerId` matches their token id. **Authors cannot delete any post, owned or not** — `posts:delete` is denied at the role level and ownership never grants it.

Two checks, not one, and the split matters:

- `can(principal, action)` answers the role question — may this principal ever do this?
- `canEditPost(principal, post)` answers the ownership question — and is only reached once `can` has already passed.

`posts:update:any` in the matrix means "may edit posts they do not own". An author is denied it and falls through to the ownership check; an editor is granted it and skips ownership entirely. Keeping role and ownership as separate predicates is what stops "author" and "owns it" from being conflated into one condition that is wrong at one end or the other.

### Two consequences, decided rather than discovered

**Existing posts have no `ownerId`.** They are treated as editor-and-admin-only. The permissive alternative — un-owned means anyone may edit — would let every author edit every legacy post on the day of upgrade, defeating the feature immediately. Admins can reassign ownership; that is a 1.4.0 UI, and until then it is a database update documented in the migration notes.

**Pipeline-created posts are owned by the pipeline's token.** Correct, and it means a human who should edit pipeline output needs `editor`, not `author`. Documented in `docs/api.md`.

No migration backfills `ownerId`. Inventing an owner for existing content would be a guess written to disk, and this project has already learned what that costs.

---

## 4. Audit trail

New collection `nbk_audit` (the `nbk_` prefix is retained — see Global Constraints in the plan).

```ts
interface AuditEntry {
  _id: ObjectId;
  at: Date;
  principal: { kind: 'master' | 'token'; id?: string; name?: string; role?: Role };
  action: Action;
  resource: { type: 'post' | 'category' | 'media' | 'settings' | 'token'; id?: string; label?: string };
  summary: string;
}
```

Written for every mutation of posts, categories, media, settings and tokens. **Reads are not logged** — logging every GET would bury the signal and grow the collection without bound.

`label` stores the resource's human name at the time of the action (post title, category name) so the log stays readable after the resource is deleted. An audit entry pointing at a deleted post by id alone is useless for the case it exists to answer.

Writes are best-effort and never fail the request: an audit write that 500s a successful publish trades a worse failure for a lesser one. Failures are logged to the console.

An admin-only panel page lists entries, filterable by principal and resource type, newest first.

**Retention:** a TTL index on `at`, window configurable via a new `audit.retentionDays` key on `BlogPanelConfig` (alongside the existing `editor`, `seo`, `features` groups), default 90. Unbounded growth in the same database as the content is an operational problem, not a theoretical one. Setting it to `0` disables expiry for anyone who wants to keep everything.

Note the config file only reaches the server when the generated setup module is imported (the `setConfig` mechanism added in 1.0.1). If config was never installed, retention falls back to the 90-day default rather than failing — an audit log that silently stops being written because of a config gap would be worse than one with the wrong retention window.

---

## 5. Backwards compatibility

**Existing API tokens have no `role` and must default to `admin`.**

This is the most dangerous detail in the release. Any other default silently strips privileges from every deployment on upgrade — including the content pipeline that is the package's primary API consumer. A "safe" default of `author` would look prudent and would break production.

`migrate` backfills `role: 'admin'` on existing tokens. New tokens require an explicit role at creation. Covered by a test that upgrades a token collection created before this release and asserts it retains full access.

`BLOGPANEL_API_KEY` continues to work unchanged, as admin.

---

## Risks

| Risk | Mitigation |
|---|---|
| A route ships unguarded | Default-deny plus a test enumerating every route handler |
| Upgrade strips pipeline access | Existing tokens default to `admin`; explicit test |
| Client supplies `ownerId` and impersonates | `ownerId` is never read from input, only from the principal |
| Audit write failure breaks a publish | Best-effort writes, console-logged, never fatal |
| Audit collection grows unbounded | TTL index, 90-day default, configurable |
| Authors locked out of legacy posts | Documented; ownership reassignment is a 1.4.0 UI |

## Testing

| Area | Test |
|---|---|
| Principals | Master key, valid token and invalid token each resolve correctly |
| Enforcement | Every exported route handler calls `requirePermission` |
| Matrix | Each role × each action asserted against the table above |
| Ownership | Author edits own post; is refused another's; refused a legacy un-owned post |
| Impersonation | `ownerId` in request input is ignored |
| Audit | Each mutation writes an entry; reads do not; a write failure does not fail the request |
| Retention | TTL index exists with the configured window; `0` disables it |
| Upgrade | A pre-1.2.0 token collection retains admin access after `migrate` |

## Out of scope

Shipping separately as **1.1.2**, so a permissions release is not reviewed alongside unrelated fixes:

- `publishedAt` is discarded on create when `status: 'published'` (`db.ts:213`)
- `tags` hardening — the same scalar-shredding class as `categories`
- Display-side guards — `post.categories.map` throws on a non-array across 8+ reads
- Scaffold JSON-LD — the README promises structured data `init` does not emit

Deferred to later releases: user accounts with email/password and admin-reset-only recovery (1.3.0); invite flows and user-management UI (1.4.0).
