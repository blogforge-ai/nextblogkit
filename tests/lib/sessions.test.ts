import { describe, it, expect, beforeEach } from 'vitest';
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
