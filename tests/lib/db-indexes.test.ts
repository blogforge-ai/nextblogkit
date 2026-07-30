import { describe, it, expect } from 'vitest';
import { ensureIndexes, getDb } from '../../src/lib/db';

describe('ensureIndexes — nbk_og_cache TTL', () => {
  it('creates a 30-day TTL index on `at`, so orphaned/stale cards (a slug rename or a deleted post) do not grow the collection forever', async () => {
    const db = await getDb();
    await db.collection('nbk_og_cache').dropIndexes().catch(() => {});

    await ensureIndexes();

    const indexes = await db.collection('nbk_og_cache').indexes();
    const ttl = indexes.find((idx) => idx.key?.at === 1);
    expect(ttl).toBeDefined();
    expect(ttl!.expireAfterSeconds).toBe(30 * 86400);
  });

  it('is idempotent — running it again against the same index does not throw', async () => {
    await expect(ensureIndexes()).resolves.toBeUndefined();
  });
});
