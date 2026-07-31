import { z } from 'zod';
import { createUser, getUserById, listUsers, updateUser, setUserPassword, countActiveAdmins } from '../lib/users';
import { revokeAllSessionsForUser } from '../lib/sessions';
import { getCollection } from '../lib/db';
import { CreateUserSchema, UpdateUserSchema } from '../lib/types';
import { MIN_PASSWORD_LENGTH } from '../lib/passwords';
import { jsonSuccess, jsonError, requireAuth, requirePermission, requireSameOrigin, getSearchParams } from './middleware';
import { recordAudit, toAuditPrincipal } from '../lib/audit';
import { revalidateBlogPaths } from '../lib/revalidate';
import type { Principal } from '../lib/permissions';
import type { Author, BlogPost } from '../lib/types';

/**
 * Team-account management (1.3.0) — who else can sign in, and as what role.
 * `users:write` is admin-only (`src/lib/permissions.ts`), so every mutation
 * below gates on it, the same shape `tokens.ts` gates every token mutation on
 * `tokens:write`.
 *
 * There is deliberately no `DELETE`: a team account is referenced by
 * `ownerId` on every post it ever created (`canEditPost`) and by
 * `principal.id` on every audit entry it ever produced, so removing the row
 * would orphan both. Taking the account away is `PUT { active: false }` —
 * `requireAuth`'s session branch already refuses a deactivated account's
 * existing session (`src/api/middleware.ts`), and the revocation below closes
 * out any session issued before that instant too.
 *
 * `POST ?action=reset-password` is the admin-initiated counterpart to
 * `auth.ts`'s self-service `change-password`: no current password to verify
 * (an admin resetting someone else's account has nothing to check it
 * against), and every session of the target is revoked — there is no
 * "current session" to spare, unlike `change-password`, since the acting
 * principal and the account being reset are never the same request.
 */

const ResetPasswordSchema = z.object({
  password: z.string().min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`),
});

/**
 * `PUT ?self=1` — the self-service counterpart to the admin-only path in
 * `PUT` below. Every other mutation in this file gates on `users:write`
 * (see the module comment above); this one deliberately does NOT call
 * `requirePermission` at all, on purpose, and that is not a bug for a future
 * hardening pass — or the enforcement scanner (`tests/api/enforcement.test.ts`)
 * — to "fix" by adding one:
 *
 *   - `users:write` is admin-only. An author editing their own byline
 *     (name/avatar/bio/url) is not a team-management action — it is the same
 *     kind of self-service act as changing your own password
 *     (`auth.ts`'s `changePassword`, which is likewise ungated by any
 *     `Action` in the permission table). Requiring `users:write` here would
 *     mean only an admin could update their own avatar.
 *   - This is NOT open season on the whole `nbk_users` row: the block below
 *     builds the update from exactly `name`/`avatar`/`bio`/`url`, and never
 *     forwards `role` or `active` to `updateUser` even when the caller's
 *     body carries them — see the comment at that call site. Self-service
 *     is scoped to "your own byline", not "your own account record".
 *   - The caller's IDENTITY is not caller-supplied either: this always
 *     targets `principal.id` from the authenticated session, never an `id`
 *     query param, so there is no way to reach this code path and edit
 *     someone else's row.
 *
 * `requireAuth` and `requireSameOrigin` still both run — in `PUT` below,
 * before this is ever called — so this path is exactly as authenticated and
 * CSRF-guarded as the admin one; it is only the role-based permission check
 * that this path skips.
 */
async function updateSelf(request: Request, principal: Principal): Promise<Response> {
  // Only a session-authenticated team account (`kind: 'user'`) has a row in
  // `nbk_users` — and therefore a "self" — to update. A master key acts for
  // the whole install and an API token acts for whatever it was granted;
  // neither corresponds to any one account record, so `?self=1` means
  // nothing for either and is refused outright rather than silently no-op'd
  // or made to update some arbitrary row.
  if (principal.kind !== 'user') {
    return jsonError('VALIDATION_ERROR', '`self=1` requires a signed-in account — there is no "self" for a master key or API token', 400);
  }

  const parsed = UpdateUserSchema.safeParse(await request.json());
  if (!parsed.success) {
    const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    return jsonError('VALIDATION_ERROR', errors.join('; '));
  }

  // `parsed.data` may still carry `role`/`active` — `UpdateUserSchema` is
  // shared with the admin path and accepts both — but only these four
  // fields are ever forwarded to `updateUser`. This is the actual
  // enforcement point for "no self-promotion", not merely a schema
  // omission: even a caller who sends `{ role: 'admin' }` alongside a
  // legitimate name change has `role` silently dropped here, never reaching
  // the database.
  const updated = await updateUser(principal.id, {
    name: parsed.data.name,
    avatar: parsed.data.avatar,
    bio: parsed.data.bio,
    url: parsed.data.url,
  });
  if (!updated) return jsonError('NOT_FOUND', 'User not found', 404);

  await recordAudit({
    principal: toAuditPrincipal(principal),
    action: 'users:write',
    resource: { type: 'user', id: principal.id, label: principal.email },
    summary: `${principal.email} updated their own profile`,
  });

  return jsonSuccess(updated);
}

export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    // Same reasoning as tokens.ts's GET: there is no users:read action in the
    // permission table, and the list exposes every team member's email and
    // role, so the write grant doubles as the read gate.
    const denied = requirePermission(auth, 'users:write');
    if (denied) return denied;

    const users = await listUsers();
    return jsonSuccess(users);
  } catch (error) {
    console.error('[blogpanel] GET /users error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to list users', 500);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;
    const denied = requirePermission(auth, 'users:write');
    if (denied) return denied;

    const { action, id } = getSearchParams(request);

    if (action === 'reset-password') {
      if (!id) return jsonError('VALIDATION_ERROR', 'id is required');
      const target = await getUserById(id);
      if (!target) return jsonError('NOT_FOUND', 'User not found', 404);

      const parsed = ResetPasswordSchema.safeParse(await request.json());
      if (!parsed.success) {
        const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
        return jsonError('VALIDATION_ERROR', errors.join('; '));
      }

      await setUserPassword(id, parsed.data.password);
      await revokeAllSessionsForUser(id);

      await recordAudit({
        principal: toAuditPrincipal(auth.principal),
        action: 'users:write',
        resource: { type: 'user', id, label: target.email },
        summary: `Reset password for ${target.email}`,
      });

      return jsonSuccess({ reset: true });
    }

    /**
     * `createPost` (`../lib/db`) snapshots a signed-in author's profile into
     * `post.author` at creation time — see the comment on `userAuthor` there.
     * A snapshot, by construction, goes stale the moment the account it was
     * taken from changes its name, avatar, bio or url: nothing re-reads it,
     * so every post that account ever wrote keeps showing the byline as it
     * looked on the day it was written. This is the admin action that
     * re-takes the snapshot on demand for every post `ownerId` attributes to
     * this account.
     */
    if (action === 'resync-bylines') {
      if (!id) return jsonError('VALIDATION_ERROR', 'id is required');
      const target = await getUserById(id);
      if (!target) return jsonError('NOT_FOUND', 'User not found', 404);

      // Same construction as `userAuthor` in `createPost` — deliberately not
      // shared code, the same way `reset-password` above builds its own
      // password update rather than importing a helper from the create path.
      const newAuthor: Author = {
        name: target.name,
        ...(target.avatar ? { avatar: target.avatar } : {}),
        ...(target.bio ? { bio: target.bio } : {}),
        ...(target.url ? { url: target.url } : {}),
      };

      // Fixed key order and explicit `?? null` for every field, so two
      // author objects compare equal exactly when their four values do —
      // never differently merely because one has a key the other omits (a
      // legacy snapshot missing `bio`, say) or because the keys were written
      // in a different order. This is the entire equality check: build both
      // objects into text that varies only with content, then compare text.
      const authorKey = (a: Author | undefined) =>
        JSON.stringify({
          name: a?.name ?? null,
          avatar: a?.avatar ?? null,
          bio: a?.bio ?? null,
          url: a?.url ?? null,
        });
      const newAuthorKey = authorKey(newAuthor);

      const posts = await getCollection('nbk_posts');
      const owned = (await posts.find({ ownerId: id }).toArray()) as unknown as BlogPost[];

      // Counts posts this loop actually rewrote, not posts `ownerId` matched
      // — an admin who resyncs twice in a row is owed "0 updated" the second
      // time, not the same count both times regardless of whether anything
      // needed changing.
      let updated = 0;
      for (const post of owned) {
        if (authorKey(post.author) === newAuthorKey) continue;
        await posts.updateOne({ _id: post._id }, { $set: { author: newAuthor } });
        updated++;
      }

      await recordAudit({
        principal: toAuditPrincipal(auth.principal),
        action: 'users:write',
        resource: { type: 'user', id, label: target.email },
        summary: `Resynced bylines for ${target.email} (${updated} post${updated === 1 ? '' : 's'} updated)`,
      });

      // Best-effort, same as every other mutation that touches published
      // content (see `revalidateBlogPaths`'s own module comment) — a failed
      // revalidation must not fail a resync that has already committed to
      // the database. Bylines show on both the listing pages and the post
      // pages themselves, so this is the same blanket sweep `settings-changed`
      // already does for the same reason, rather than one event per post.
      await revalidateBlogPaths({ type: 'settings-changed' });

      return jsonSuccess({ updated });
    }

    if (action) {
      return jsonError('NOT_FOUND', `Unknown users action "${action}"`, 404);
    }

    const parsed = CreateUserSchema.safeParse(await request.json());
    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return jsonError('VALIDATION_ERROR', errors.join('; '));
    }

    let created;
    try {
      created = await createUser(parsed.data);
    } catch (error) {
      // createUser (Task 2) normalizes the pre-check and the unique-index
      // race into the exact same Error shape — this is the one place that
      // shape is caught and mapped to 409, not a second detection path
      // keyed off a MongoServerError code.
      if (error instanceof Error && error.message.includes('already exists')) {
        return jsonError('EMAIL_EXISTS', `An account with email "${parsed.data.email}" already exists`, 409);
      }
      throw error;
    }

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'users:write',
      resource: { type: 'user', id: String(created._id), label: created.email },
      summary: `Created user ${created.email} (role: ${created.role})`,
    });

    return jsonSuccess(created, undefined, 201);
  } catch (error) {
    console.error('[blogpanel] POST /users error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to process user request', 500);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;

    const { id, self } = getSearchParams(request);

    // `?self=1` is the self-service path (see `updateSelf`'s own comment for
    // why it deliberately skips the `requirePermission` call two lines
    // below) — checked, and dispatched away, before that call so an author
    // with no `users:write` grant never reaches it.
    if (self) return await updateSelf(request, auth.principal);

    const denied = requirePermission(auth, 'users:write');
    if (denied) return denied;

    if (!id) return jsonError('VALIDATION_ERROR', 'id is required');

    const parsed = UpdateUserSchema.safeParse(await request.json());
    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return jsonError('VALIDATION_ERROR', errors.join('; '));
    }

    const existing = await getUserById(id);
    if (!existing) return jsonError('NOT_FOUND', 'User not found', 404);

    const willDeactivate = parsed.data.active === false;
    // A demotion, not merely the field being present: re-sending
    // role: 'admin' for someone who already is one changes nothing and is not
    // a demotion, even for the last admin.
    const willDemote = parsed.data.role !== undefined && parsed.data.role !== 'admin';

    // The lockout only ever matters for someone who currently counts as an
    // active admin — an inactive admin, or a non-admin, cannot be "the last
    // one standing" regardless of what this request changes, so the guard is
    // scoped to exactly that case before paying for countActiveAdmins().
    if (existing.role === 'admin' && existing.active && (willDeactivate || willDemote)) {
      const activeAdmins = await countActiveAdmins();
      if (activeAdmins <= 1) {
        return jsonError('LAST_ACTIVE_ADMIN', 'Cannot deactivate or demote the last active admin', 400);
      }
    }

    const updated = await updateUser(id, parsed.data);
    if (!updated) return jsonError('NOT_FOUND', 'User not found', 404);

    const roleChanged = parsed.data.role !== undefined && parsed.data.role !== existing.role;
    // Deactivating an account or changing its role revokes every session it
    // holds, immediately — otherwise a demoted editor keeps acting as an
    // admin, or a deactivated account keeps acting at all, until its session
    // naturally expires (up to SESSION_TTL_DAYS). This is the release's
    // headline promise, so it runs unconditionally on either change, not
    // just deactivation.
    if (willDeactivate || roleChanged) {
      await revokeAllSessionsForUser(id);
    }

    const summary = willDeactivate
      ? `Deactivated user ${existing.email}`
      : roleChanged
        ? `Changed role of ${existing.email} from ${existing.role} to ${parsed.data.role}`
        : `Updated user ${existing.email}`;

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'users:write',
      resource: { type: 'user', id, label: existing.email },
      summary,
    });

    return jsonSuccess(updated);
  } catch (error) {
    console.error('[blogpanel] PUT /users error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to update user', 500);
  }
}
