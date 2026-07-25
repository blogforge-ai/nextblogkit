import { describe, it, expect, beforeEach } from 'vitest';
import { getDb } from '../../src/lib/db';
import { migrate } from '../../src/cli/migrate';

describe('migrate', () => {
  beforeEach(async () => {
    const db = await getDb();
    await db.collection('nbk_media').deleteMany({});
    await db.collection('nbk_media').dropIndexes().catch(() => {});
  });

  it('renames r2Key to storageKey and backfills provider', async () => {
    const db = await getDb();
    await db.collection('nbk_media').insertOne({
      filename: 'old.webp',
      originalName: 'old.png',
      mimeType: 'image/webp',
      size: 1234,
      r2Key: 'blog/2025/01/abc-old.webp',
      url: 'https://media.example.com/blog/2025/01/abc-old.webp',
      createdAt: new Date(),
    });

    await migrate();

    const doc = await db.collection('nbk_media').findOne({ filename: 'old.webp' });
    expect(doc!.storageKey).toBe('blog/2025/01/abc-old.webp');
    expect(doc!.provider).toBe('r2');
    expect(doc!.r2Key).toBeUndefined();
  });

  it('is idempotent — a second run changes nothing', async () => {
    const db = await getDb();
    await db.collection('nbk_media').insertOne({
      filename: 'old.webp',
      r2Key: 'blog/2025/01/abc-old.webp',
      createdAt: new Date(),
    });

    await migrate();
    const first = await db.collection('nbk_media').findOne({ filename: 'old.webp' });
    await migrate();
    const second = await db.collection('nbk_media').findOne({ filename: 'old.webp' });

    expect(second).toEqual(first);
  });

  it('leaves already-migrated documents untouched', async () => {
    const db = await getDb();
    await db.collection('nbk_media').insertOne({
      filename: 'new.webp',
      storageKey: 'media/2026/07/def-new.webp',
      provider: 'gridfs',
      createdAt: new Date(),
    });

    await migrate();

    const doc = await db.collection('nbk_media').findOne({ filename: 'new.webp' });
    expect(doc!.provider).toBe('gridfs');
    expect(doc!.storageKey).toBe('media/2026/07/def-new.webp');
  });

  it('creates a unique index on storageKey', async () => {
    await migrate();
    const db = await getDb();
    const indexes = await db.collection('nbk_media').indexes();
    const idx = indexes.find((i) => i.key.storageKey === 1);
    expect(idx).toBeDefined();
    expect(idx!.unique).toBe(true);
  });
});
