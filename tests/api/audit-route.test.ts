/**
 * Task 7 — the audit log admin route.
 *
 * `listAudit` itself (filtering, sort, pagination math) is covered in
 * tests/lib/audit.test.ts. This file proves the route wiring: only a
 * principal with `audit:read` (admin or the master key) may reach it,
 * filters/pagination are threaded through from query params, entries come
 * back newest first, and — the one thing this route must never do —
 * reading the log does not itself write to it.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { GET } from '../../src/api/audit';
import { createApiToken, getCollection } from '../../src/lib/db';
import type { AuditEntry } from '../../src/lib/types';

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

function authedRequest(url: string, token: string): Request {
  return new Request(url, { headers: { authorization: `Bearer ${token}` } });
}

async function auditCount(): Promise<number> {
  const col = await getCollection('nbk_audit');
  return col.countDocuments({});
}

/**
 * Inserts a synthetic entry directly, bypassing `recordAudit`, so the test
 * controls `at` precisely — `recordAudit` always stamps `new Date()`, which
 * is exactly the field this suite needs to pin to prove ordering.
 */
async function seedEntry(entry: Omit<AuditEntry, '_id'>): Promise<void> {
  const col = await getCollection('nbk_audit');
  await col.insertOne(entry as unknown as Record<string, unknown>);
}

beforeEach(async () => {
  const col = await getCollection('nbk_audit');
  await col.deleteMany({});
});

describe('GET /api/blog/audit — permission gate', () => {
  it('refuses an editor', async () => {
    const { plainToken } = await createApiToken('an-editor', 'editor');
    const res = await GET(authedRequest('http://x/api/blog/audit', plainToken));
    expect(res.status).toBe(403);
  });

  it('refuses an author', async () => {
    const { plainToken } = await createApiToken('an-author', 'author');
    const res = await GET(authedRequest('http://x/api/blog/audit', plainToken));
    expect(res.status).toBe(403);
  });

  it('lets an admin token through', async () => {
    const { plainToken } = await createApiToken('an-admin', 'admin');
    const res = await GET(authedRequest('http://x/api/blog/audit', plainToken));
    expect(res.status).toBe(200);
  });

  it('lets the master key through', async () => {
    const res = await GET(authedRequest('http://x/api/blog/audit', API_KEY));
    expect(res.status).toBe(200);
  });

  it('401s with no authorization header at all', async () => {
    const res = await GET(new Request('http://x/api/blog/audit'));
    expect(res.status).toBe(401);
  });
});

describe('GET /api/blog/audit — response shape', () => {
  it('returns an array under data for an admin', async () => {
    const res = await GET(authedRequest('http://x/api/blog/audit', API_KEY));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.data)).toBe(true);
  });

  it('returns entries newest first', async () => {
    const older = new Date('2026-01-01T00:00:00.000Z');
    const newer = new Date('2026-01-02T00:00:00.000Z');
    await seedEntry({
      at: older,
      principal: { kind: 'master' },
      action: 'posts:create',
      resource: { type: 'post', id: 'p1', label: 'Older' },
      summary: 'Created post "Older"',
    });
    await seedEntry({
      at: newer,
      principal: { kind: 'master' },
      action: 'posts:create',
      resource: { type: 'post', id: 'p2', label: 'Newer' },
      summary: 'Created post "Newer"',
    });

    const res = await GET(authedRequest('http://x/api/blog/audit', API_KEY));
    const body = await res.json();
    expect(body.data[0].resource.label).toBe('Newer');
    expect(body.data[1].resource.label).toBe('Older');
  });

  it('paginates with page/limit and reports total in meta', async () => {
    for (let i = 0; i < 3; i++) {
      await seedEntry({
        at: new Date(2026, 0, i + 1),
        principal: { kind: 'master' },
        action: 'posts:create',
        resource: { type: 'post', id: `p${i}`, label: `Post ${i}` },
        summary: `Created post "Post ${i}"`,
      });
    }

    const res = await GET(authedRequest('http://x/api/blog/audit?page=1&limit=2', API_KEY));
    const body = await res.json();
    expect(body.data.length).toBe(2);
    expect(body.meta.total).toBe(3);
    expect(body.meta.page).toBe(1);
    expect(body.meta.limit).toBe(2);
  });

  it('filters by principalId', async () => {
    await seedEntry({
      at: new Date(),
      principal: { kind: 'token', id: 'author-1', name: 'A', role: 'author' },
      action: 'posts:create',
      resource: { type: 'post', id: 'p1', label: 'By author 1' },
      summary: 'Created post "By author 1"',
    });
    await seedEntry({
      at: new Date(),
      principal: { kind: 'token', id: 'author-2', name: 'B', role: 'author' },
      action: 'posts:create',
      resource: { type: 'post', id: 'p2', label: 'By author 2' },
      summary: 'Created post "By author 2"',
    });

    const res = await GET(
      authedRequest('http://x/api/blog/audit?principalId=author-1', API_KEY)
    );
    const body = await res.json();
    expect(body.data.length).toBe(1);
    expect(body.data[0].resource.label).toBe('By author 1');
  });

  it('filters by resourceType', async () => {
    await seedEntry({
      at: new Date(),
      principal: { kind: 'master' },
      action: 'posts:create',
      resource: { type: 'post', id: 'p1', label: 'A post' },
      summary: 'Created post "A post"',
    });
    await seedEntry({
      at: new Date(),
      principal: { kind: 'master' },
      action: 'categories:write',
      resource: { type: 'category', id: 'c1', label: 'A category' },
      summary: 'Created category "A category"',
    });

    const res = await GET(
      authedRequest('http://x/api/blog/audit?resourceType=category', API_KEY)
    );
    const body = await res.json();
    expect(body.data.length).toBe(1);
    expect(body.data[0].resource.type).toBe('category');
  });
});

/**
 * Pagination is clamped before it reaches Mongo.
 *
 * `page=-1` used to compute a negative `skip`, which the driver rejects — the
 * handler's catch turned that into a 500. `limit=0` used to reach Mongo as
 * `.limit(0)`, which means *unbounded*: one request dumped the entire audit
 * log, and `total / 0` put `Infinity` in `meta.totalPages` (serialised as
 * `null`). Admin-only either way, so not a disclosure — but neither is a
 * response anyone asked for.
 */
describe('GET /api/blog/audit — pagination is clamped', () => {
  beforeEach(async () => {
    for (let i = 0; i < 3; i++) {
      await seedEntry({
        at: new Date(2026, 0, i + 1),
        principal: { kind: 'master' },
        action: 'posts:create',
        resource: { type: 'post', id: `clamp-${i}`, label: `Clamp ${i}` },
        summary: `Created post "Clamp ${i}"`,
      });
    }
  });

  it('does not 500 on a negative page — it serves the first page', async () => {
    const res = await GET(authedRequest('http://x/api/blog/audit?page=-1', API_KEY));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta.page).toBe(1);
    expect(body.data.length).toBe(3);
  });

  it('does not 500 on page=0', async () => {
    const res = await GET(authedRequest('http://x/api/blog/audit?page=0', API_KEY));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta.page).toBe(1);
  });

  it('never serves an unbounded page for limit=0', async () => {
    const res = await GET(authedRequest('http://x/api/blog/audit?limit=0', API_KEY));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta.limit).toBe(1);
    expect(body.data.length).toBe(1);
    // Infinity JSON-serialises to null, so this pins the real bug, not just
    // the arithmetic.
    expect(Number.isFinite(body.meta.totalPages)).toBe(true);
    expect(body.meta.totalPages).toBe(3);
  });

  it('clamps a negative limit to 1 rather than passing it to Mongo', async () => {
    const res = await GET(authedRequest('http://x/api/blog/audit?limit=-20', API_KEY));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta.limit).toBe(1);
    expect(body.data.length).toBe(1);
  });

  it('caps an oversized limit at 100', async () => {
    const res = await GET(authedRequest('http://x/api/blog/audit?limit=100000', API_KEY));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta.limit).toBe(100);
  });

  it('leaves a sane page/limit exactly as given', async () => {
    const res = await GET(authedRequest('http://x/api/blog/audit?page=2&limit=2', API_KEY));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta.page).toBe(2);
    expect(body.meta.limit).toBe(2);
    expect(body.data.length).toBe(1);
  });
});

describe('GET /api/blog/audit — reads do not write', () => {
  it('never records an entry for reading the log itself', async () => {
    const before = await auditCount();
    await GET(authedRequest('http://x/api/blog/audit', API_KEY));
    await GET(authedRequest('http://x/api/blog/audit?page=2&limit=5', API_KEY));
    const after = await auditCount();
    expect(after).toBe(before);
  });
});
