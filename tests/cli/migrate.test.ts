import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getDb } from '../../src/lib/db';
import { migrate } from '../../src/cli/migrate';
import { resetConfig, setConfig } from '../../src/lib/config';

const SCAFFOLDED = { basePath: '/blog', adminPath: '/admin/blog', apiPath: '/api/blog' };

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

describe('migrate — audit trail TTL index', () => {
  beforeEach(async () => {
    const db = await getDb();
    await db.collection('nbk_audit').dropIndexes().catch(() => {});
  });

  // Every test in this block installs its own config (or deliberately none),
  // so it must not leak into other files that assume a scaffolded runtime
  // (tests/setup.ts installs one for everyone else).
  afterEach(() => {
    resetConfig();
    setConfig(SCAFFOLDED);
  });

  it('creates a TTL index on `at` sized from the configured retentionDays', async () => {
    setConfig({ ...SCAFFOLDED, audit: { retentionDays: 45 } });
    await migrate();

    const db = await getDb();
    const indexes = await db.collection('nbk_audit').indexes();
    const idx = indexes.find((i) => i.key.at === 1);
    expect(idx).toBeDefined();
    expect(idx!.expireAfterSeconds).toBe(45 * 86400);
  });

  it('falls back to the 90-day default when config was never installed', async () => {
    // Simulates the gap the brief warns about: the generated setup module
    // was never imported, so getConfig() has nothing but its own defaults.
    resetConfig();

    await migrate();

    const db = await getDb();
    const indexes = await db.collection('nbk_audit').indexes();
    const idx = indexes.find((i) => i.key.at === 1);
    expect(idx).toBeDefined();
    expect(idx!.expireAfterSeconds).toBe(90 * 86400);
  });

  it('does not create a TTL index when retentionDays is 0 (expiry disabled)', async () => {
    setConfig({ ...SCAFFOLDED, audit: { retentionDays: 0 } });
    await migrate();

    const db = await getDb();
    const indexes = await db.collection('nbk_audit').indexes();
    const idx = indexes.find((i) => i.key.at === 1);
    expect(idx).toBeUndefined();
  });

  it('a second migrate() with the same config is a true no-op', async () => {
    setConfig({ ...SCAFFOLDED, audit: { retentionDays: 30 } });
    await migrate();
    const db = await getDb();
    const first = await db.collection('nbk_audit').indexes();

    await migrate();
    const second = await db.collection('nbk_audit').indexes();

    expect(second).toEqual(first);
  });

  // A changed `retentionDays` between two `migrate()` runs used to collide
  // with the existing TTL index: MongoDB refuses to redefine
  // `expireAfterSeconds` on an already-existing index of the same key
  // pattern (IndexOptionsConflict) rather than updating it in place, so the
  // second `migrate()` threw — and because the audit-index step runs before
  // `ensureIndexes()`, that failure skipped every other index too. These
  // tests fail against that behaviour and pass once `migrate` detects the
  // mismatch and drops/recreates the index itself.
  it('changing retentionDays between two migrate() runs updates the index instead of failing', async () => {
    setConfig({ ...SCAFFOLDED, audit: { retentionDays: 90 } });
    await migrate();

    setConfig({ ...SCAFFOLDED, audit: { retentionDays: 30 } });
    await expect(migrate()).resolves.not.toThrow();

    const db = await getDb();
    const indexes = await db.collection('nbk_audit').indexes();
    const idx = indexes.find((i) => i.key.at === 1);
    expect(idx).toBeDefined();
    expect(idx!.expireAfterSeconds).toBe(30 * 86400);
    // Exactly one index on `at` — the stale one was dropped, not left
    // alongside a second one under a different auto-generated name.
    expect(indexes.filter((i) => i.key.at === 1)).toHaveLength(1);
  });

  it('a migrate() that runs after retentionDays changes still creates every other index (ensureIndexes is not skipped)', async () => {
    setConfig({ ...SCAFFOLDED, audit: { retentionDays: 90 } });
    await migrate();

    setConfig({ ...SCAFFOLDED, audit: { retentionDays: 45 } });
    await migrate();

    const db = await getDb();
    const postIndexes = await db.collection('nbk_posts').indexes();
    expect(postIndexes.length).toBeGreaterThan(1); // more than just the default _id_ index
  });

  it('disabling retention (retentionDays: 0) after it was previously enabled drops the existing TTL index', async () => {
    setConfig({ ...SCAFFOLDED, audit: { retentionDays: 90 } });
    await migrate();

    setConfig({ ...SCAFFOLDED, audit: { retentionDays: 0 } });
    await migrate();

    const db = await getDb();
    const indexes = await db.collection('nbk_audit').indexes();
    const idx = indexes.find((i) => i.key.at === 1);
    expect(idx).toBeUndefined();
  });
});
