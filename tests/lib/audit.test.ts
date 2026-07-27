/**
 * Task 6 — audit trail.
 *
 * `recordAudit` is best-effort by design: an audit write that throws would
 * turn a successful publish into a 500, trading a worse failure for a lesser
 * one. The second test below forces a *genuine* collection-level failure —
 * `getCollection('nbk_audit')` rejecting, exactly the class of failure the
 * try/catch exists to swallow — rather than relying on a malformed `at` field
 * that `recordAudit` overwrites unconditionally and which would therefore
 * never actually reach the database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as db from '../../src/lib/db';

// Wraps the real getCollection so every test gets normal behaviour by
// default; a single test overrides one call with mockRejectedValueOnce
// without disturbing any other call in the suite (same pattern as
// tests/api/media.test.ts's createMedia mock).
vi.mock('../../src/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/db')>();
  return { ...actual, getCollection: vi.fn(actual.getCollection) };
});

import { recordAudit, listAudit } from '../../src/lib/audit';

beforeEach(async () => {
  const col = await db.getCollection('nbk_audit');
  await col.deleteMany({});
});

describe('audit', () => {
  it('records who did what to which resource', async () => {
    await recordAudit({
      principal: { kind: 'token', id: 't1', name: 'Priya', role: 'author' },
      action: 'posts:create',
      resource: { type: 'post', id: 'p1', label: 'My First Post' },
      summary: 'Created post "My First Post"',
    });

    const { entries } = await listAudit({ limit: 10 });
    const found = entries.find((e) => e.resource.id === 'p1');
    expect(found!.principal.name).toBe('Priya');
    expect(found!.action).toBe('posts:create');
    expect(found!.resource.label).toBe('My First Post');
    expect(found!.at).toBeInstanceOf(Date);
  });

  it('never fails the caller when the write fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // A genuine collection-level failure, not a happy-path assertion: the
    // next call to getCollection() rejects, exactly as it would if the
    // connection or the audit collection itself were unavailable.
    vi.mocked(db.getCollection).mockRejectedValueOnce(
      new Error('simulated audit collection failure')
    );

    await expect(
      recordAudit({
        principal: { kind: 'master' },
        action: 'posts:create',
        resource: { type: 'post', id: 'x' },
        summary: 's',
      })
    ).resolves.toBeUndefined();

    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining('Audit write failed'),
      expect.any(Error)
    );

    spy.mockRestore();
  });

  it('never fails the caller when the insert itself throws', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const realCollection = await db.getCollection('nbk_audit');
    const insertSpy = vi
      .spyOn(realCollection, 'insertOne')
      .mockRejectedValueOnce(new Error('simulated insert failure'));
    vi.mocked(db.getCollection).mockResolvedValueOnce(realCollection);

    await expect(
      recordAudit({
        principal: { kind: 'master' },
        action: 'posts:delete',
        resource: { type: 'post', id: 'y' },
        summary: 's',
      })
    ).resolves.toBeUndefined();

    expect(spy).toHaveBeenCalled();

    insertSpy.mockRestore();
    spy.mockRestore();
  });

  it('filters by principalId and resourceType, newest first', async () => {
    await recordAudit({
      principal: { kind: 'token', id: 'a1', name: 'Alice', role: 'editor' },
      action: 'categories:write',
      resource: { type: 'category', id: 'c1', label: 'News' },
      summary: 'Created category "News"',
    });
    await recordAudit({
      principal: { kind: 'token', id: 'a2', name: 'Bob', role: 'author' },
      action: 'posts:create',
      resource: { type: 'post', id: 'p2', label: 'Bob Post' },
      summary: 'Created post "Bob Post"',
    });

    const byPrincipal = await listAudit({ principalId: 'a1' });
    expect(byPrincipal.entries).toHaveLength(1);
    expect(byPrincipal.entries[0].principal.name).toBe('Alice');

    const byResourceType = await listAudit({ resourceType: 'post' });
    expect(byResourceType.entries.every((e) => e.resource.type === 'post')).toBe(true);
    expect(byResourceType.total).toBeGreaterThanOrEqual(1);
  });
});
