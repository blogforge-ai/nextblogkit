import { randomBytes, createHash } from 'node:crypto';
import { getCollection } from './db';
import type { Session } from './types';

/**
 * Server-side sessions for team accounts (email+password login), as distinct
 * from the master key and API tokens in `db.ts`.
 *
 * Mirrors `hashToken`'s discipline there exactly: the plaintext token is
 * 256 bits of `randomBytes`, so there is nothing to brute-force and a fast
 * hash (sha256) is the right tool — the same reasoning `passwords.ts`
 * explicitly declines to apply to human passwords. Only the hash is ever
 * stored; the plaintext exists only in the return value of `createSession`,
 * for the caller to set as a cookie.
 */

export const SESSION_TTL_DAYS = 30;
export const SESSION_COOKIE_NAME = 'nbk_session';

/** `lastSeenAt` is refreshed at most this often — see `resolveSession`. */
const LAST_SEEN_REFRESH_MS = 86400_000;

function hashToken(plain: string): string {
  return createHash('sha256').update(plain).digest('hex');
}

/**
 * Issues a new session and returns its plaintext token — the one and only
 * time it exists outside the caller's hands. Only `tokenHash` is written to
 * `nbk_sessions`.
 */
export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const col = await getCollection('nbk_sessions');
  const token = randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_DAYS * 86400_000);

  await col.insertOne({
    tokenHash,
    userId,
    createdAt: now,
    expiresAt,
    lastSeenAt: now,
  });

  return { token, expiresAt };
}

/**
 * Looks a session up by the hash of the presented token. Returns `null` for
 * an unknown token, an empty one, or one whose `expiresAt` has already
 * passed — checked here rather than left to the TTL index, which only sweeps
 * on its own schedule (see `expireAfterSeconds: 0` on `expiresAt` in
 * `migrate.ts`) and must never be the only thing standing between an expired
 * session and a "resolved" result.
 *
 * `lastSeenAt` is refreshed at most once a day: a write on every single
 * request this session makes would turn every authenticated GET into a write,
 * for information ("still being used") that does not need second-level
 * precision.
 *
 * That refresh is best-effort, the same philosophy as the audit writes and
 * IndexNow pings elsewhere in this codebase: `lastSeenAt` is a convenience
 * ("when was this session last used"), not part of what makes a session
 * valid. A transient write failure (a network blip, a replica election, a
 * write timeout) must not turn a successful auth check on an otherwise-valid
 * session into a thrown exception — the session already resolved correctly
 * before this write was attempted, and the caller asked "is this session
 * good", not "did the housekeeping write succeed". So the update is wrapped
 * and swallowed: on failure the session is still returned (with its
 * `lastSeenAt` exactly as read — nothing was persisted, so nothing in memory
 * claims otherwise), and the next call gets another chance to refresh it.
 */
export async function resolveSession(token: string): Promise<Session | null> {
  if (!token) return null;

  const col = await getCollection('nbk_sessions');
  const tokenHash = hashToken(token);
  const session = (await col.findOne({ tokenHash })) as unknown as Session | null;
  if (!session) return null;

  const now = new Date();
  if (session.expiresAt.getTime() <= now.getTime()) return null;

  if (now.getTime() - session.lastSeenAt.getTime() >= LAST_SEEN_REFRESH_MS) {
    try {
      await col.updateOne({ tokenHash }, { $set: { lastSeenAt: now } });
      session.lastSeenAt = now;
    } catch (error) {
      console.warn('[blogpanel] resolveSession: failed to refresh lastSeenAt (session remains valid):', error);
    }
  }

  return session;
}

/** Revokes exactly the one session the token names. Unknown tokens are a no-op. */
export async function revokeSession(token: string): Promise<void> {
  const col = await getCollection('nbk_sessions');
  await col.deleteOne({ tokenHash: hashToken(token) });
}

/**
 * Revokes every session belonging to `userId` — the reason sessions are
 * server-side at all: a password change or an admin-initiated "sign out
 * everywhere" has to actually end every other session, which a stateless
 * (e.g. JWT) session could not do without a second revocation list. `exceptToken`,
 * when given, spares the caller's own current session — "sign out my other
 * sessions" rather than "sign out everywhere, including me". Returns the
 * number revoked, mirroring `revokeAllSessionsForUser`'s Mongo `deleteCount`.
 */
export async function revokeAllSessionsForUser(
  userId: string,
  exceptToken?: string
): Promise<number> {
  const col = await getCollection('nbk_sessions');
  const filter: Record<string, unknown> = { userId };
  if (exceptToken) {
    filter.tokenHash = { $ne: hashToken(exceptToken) };
  }
  const result = await col.deleteMany(filter);
  return result.deletedCount;
}
