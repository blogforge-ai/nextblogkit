import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Collection } from 'mongodb';
import {
  createSession, resolveSession, revokeSession, revokeAllSessionsForUser,
  SESSION_TTL_DAYS, SESSION_COOKIE_NAME,
} from '../../src/lib/sessions';
import { getCollection } from '../../src/lib/db';

beforeEach(async () => {
  await (await getCollection('nbk_sessions')).deleteMany({});
});

describe('createSession', () => {
  it('returns a high-entropy token and stores only its hash', async () => {
    const { token, expiresAt } = await createSession('user-1');
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    const rows = await (await getCollection('nbk_sessions')).find({}).toArray();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain(token);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
  });
});

describe('resolveSession', () => {
  it('resolves a live session and rejects an unknown token', async () => {
    const { token } = await createSession('user-1');
    expect((await resolveSession(token))?.userId).toBe('user-1');
    expect(await resolveSession('f'.repeat(64))).toBeNull();
    expect(await resolveSession('')).toBeNull();
  });

  it('rejects an expired session even before the TTL index sweeps it', async () => {
    const { token } = await createSession('user-1');
    const col = await getCollection('nbk_sessions');
    await col.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await resolveSession(token)).toBeNull();
  });

  it('does not rewrite lastSeenAt on every read — only when it is stale', async () => {
    const { token } = await createSession('user-1');
    const col = await getCollection('nbk_sessions');
    const first = (await col.findOne({}))!.lastSeenAt as Date;
    await resolveSession(token);
    expect(((await col.findOne({}))!.lastSeenAt as Date).getTime()).toBe(first.getTime());

    await col.updateMany({}, { $set: { lastSeenAt: new Date(Date.now() - 2 * 86400_000) } });
    await resolveSession(token);
    expect(((await col.findOne({}))!.lastSeenAt as Date).getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  /**
   * `lastSeenAt` is a convenience, not part of what makes a session valid —
   * the same best-effort philosophy as audit writes and IndexNow pings
   * elsewhere in this codebase. A transient failure on that refresh write
   * must never turn a successful auth check on an otherwise-valid session
   * into a thrown exception.
   *
   * `Collection.prototype.updateOne` is spied at the driver-class level,
   * rather than on a collection instance this test obtains itself: `db.ts`'s
   * `getCollection` calls `Db#collection(name)`, which returns a fresh
   * `Collection` instance on every call (not a cached one), so a spy on an
   * instance this test holds would never be the instance `resolveSession`
   * uses internally. Spying on the shared prototype method intercepts the
   * very next `updateOne` call on any collection, including the one
   * `resolveSession` is about to make.
   */
  it('still resolves a valid session even when the lastSeenAt refresh write rejects', async () => {
    const { token } = await createSession('user-1');
    const col = await getCollection('nbk_sessions');
    // Force the refresh branch to run.
    await col.updateMany({}, { $set: { lastSeenAt: new Date(Date.now() - 2 * 86400_000) } });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const updateSpy = vi
      .spyOn(Collection.prototype, 'updateOne')
      .mockRejectedValueOnce(new Error('transient write failure'));

    try {
      const resolved = await resolveSession(token);
      expect(resolved?.userId).toBe('user-1');
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      updateSpy.mockRestore();
      warnSpy.mockRestore();
    }

    // The failed write never persisted — it left the stale value in place
    // rather than silently claiming a refresh that didn't happen.
    const stored = (await col.findOne({}))!.lastSeenAt as Date;
    expect(stored.getTime()).toBeLessThan(Date.now() - 24 * 3600_000);

    // And a subsequent call, with the mock restored, refreshes it normally.
    await resolveSession(token);
    expect(((await col.findOne({}))!.lastSeenAt as Date).getTime()).toBeGreaterThan(Date.now() - 60_000);
  });
});

describe('revocation — the reason sessions are server-side', () => {
  it('revokeSession kills exactly one', async () => {
    const a = await createSession('user-1');
    const b = await createSession('user-1');
    await revokeSession(a.token);
    expect(await resolveSession(a.token)).toBeNull();
    expect(await resolveSession(b.token)).not.toBeNull();
  });

  it('revokeAllSessionsForUser kills every session, optionally sparing one', async () => {
    const a = await createSession('user-1');
    const b = await createSession('user-1');
    const other = await createSession('user-2');
    expect(await revokeAllSessionsForUser('user-1', b.token)).toBe(1);
    expect(await resolveSession(a.token)).toBeNull();
    expect(await resolveSession(b.token)).not.toBeNull();
    expect(await resolveSession(other.token)).not.toBeNull();
    expect(await revokeAllSessionsForUser('user-1')).toBe(1);
    expect(await resolveSession(b.token)).toBeNull();
  });
});

describe('constants', () => {
  it('names the cookie and the window once', () => {
    expect(SESSION_COOKIE_NAME).toBe('nbk_session');
    expect(SESSION_TTL_DAYS).toBe(30);
  });
});
