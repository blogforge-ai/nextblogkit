import { describe, it, expect, beforeEach, afterEach } from 'vitest';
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

/**
 * Retention comes from `BLOGPANEL_AUDIT_RETENTION_DAYS`, not from
 * `next-blogpanel.config.ts`.
 *
 * These cases used to drive the same behaviour through `setConfig()`, which
 * is precisely why the shipped binary could ship broken: `migrate` runs in its
 * own process and nothing there ever installs the user's config, so the
 * in-process value the tests set was one no real run could ever have. Setting
 * the environment variable here is the same channel the binary reads. The
 * binary itself is covered end-to-end in tests/cli/migrate-cli.test.ts.
 */
describe('migrate — audit trail TTL index', () => {
  const VAR = 'BLOGPANEL_AUDIT_RETENTION_DAYS';

  function setRetention(value: string | undefined): void {
    if (value === undefined) delete process.env[VAR];
    else process.env[VAR] = value;
  }

  beforeEach(async () => {
    const db = await getDb();
    await db.collection('nbk_audit').dropIndexes().catch(() => {});
    setRetention(undefined);
  });

  afterEach(() => {
    setRetention(undefined);
  });

  it('creates a TTL index on `at` sized from the configured retention', async () => {
    setRetention('45');
    await migrate();

    const db = await getDb();
    const indexes = await db.collection('nbk_audit').indexes();
    const idx = indexes.find((i) => i.key.at === 1);
    expect(idx).toBeDefined();
    expect(idx!.expireAfterSeconds).toBe(45 * 86400);
  });

  it('falls back to the 90-day default when nothing configures it', async () => {
    await migrate();

    const db = await getDb();
    const indexes = await db.collection('nbk_audit').indexes();
    const idx = indexes.find((i) => i.key.at === 1);
    expect(idx).toBeDefined();
    expect(idx!.expireAfterSeconds).toBe(90 * 86400);
  });

  it('does not create a TTL index when retention is 0 (expiry disabled)', async () => {
    setRetention('0');
    await migrate();

    const db = await getDb();
    const indexes = await db.collection('nbk_audit').indexes();
    const idx = indexes.find((i) => i.key.at === 1);
    expect(idx).toBeUndefined();
  });

  it('a second migrate() with the same retention is a true no-op', async () => {
    setRetention('30');
    await migrate();
    const db = await getDb();
    const first = await db.collection('nbk_audit').indexes();

    await migrate();
    const second = await db.collection('nbk_audit').indexes();

    expect(second).toEqual(first);
  });

  // A changed retention between two `migrate()` runs used to collide with the
  // existing TTL index: MongoDB refuses to redefine `expireAfterSeconds` on an
  // already-existing index of the same key pattern (IndexOptionsConflict)
  // rather than updating it in place, so the second `migrate()` threw — and
  // because the audit-index step runs before `ensureIndexes()`, that failure
  // skipped every other index too. These tests fail against that behaviour and
  // pass once `migrate` detects the mismatch and drops/recreates the index.
  it('changing the retention between two migrate() runs updates the index instead of failing', async () => {
    setRetention('90');
    await migrate();

    setRetention('30');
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

  it('a migrate() that runs after the retention changes still creates every other index (ensureIndexes is not skipped)', async () => {
    setRetention('90');
    await migrate();

    setRetention('45');
    await migrate();

    const db = await getDb();
    const postIndexes = await db.collection('nbk_posts').indexes();
    expect(postIndexes.length).toBeGreaterThan(1); // more than just the default _id_ index
  });

  it('disabling retention (0) after it was previously enabled drops the existing TTL index', async () => {
    setRetention('90');
    await migrate();

    setRetention('0');
    await migrate();

    const db = await getDb();
    const indexes = await db.collection('nbk_audit').indexes();
    const idx = indexes.find((i) => i.key.at === 1);
    expect(idx).toBeUndefined();
  });

  it('never lets the default overwrite a window that was explicitly set', async () => {
    // Guarded end-to-end through the real binary in tests/cli/migrate-cli.test.ts;
    // pinned here too because this is the branch, not the plumbing.
    setRetention('1825');
    await migrate();

    setRetention(undefined);
    await migrate();

    const db = await getDb();
    const indexes = await db.collection('nbk_audit').indexes();
    const idx = indexes.find((i) => i.key.at === 1);
    expect(idx!.expireAfterSeconds).toBe(1825 * 86400);
    expect(indexes.filter((i) => i.key.at === 1)).toHaveLength(1);
  });

  it('refuses a value it cannot parse rather than silently applying the default', async () => {
    setRetention('ninety');

    await expect(migrate()).rejects.toThrow(/BLOGPANEL_AUDIT_RETENTION_DAYS/);

    const db = await getDb();
    const indexes = await db.collection('nbk_audit').indexes().catch(() => []);
    expect(indexes.find((i) => i.key?.at === 1)).toBeUndefined();
  });
});

/**
 * 1.2.x → 1.3.0: the IndexNow key. Generated once, guarded the same way as
 * everything else here — a key that already exists is somebody's key, and the
 * published key file plus any search-engine verification depend on it staying
 * put.
 */
describe('migrate — IndexNow key', () => {
  beforeEach(async () => {
    const db = await getDb();
    await db.collection('nbk_settings').deleteMany({});
  });

  it('generates a key when none exists', async () => {
    await migrate();

    const db = await getDb();
    const settings = await db.collection('nbk_settings').findOne({ _id: 'global' } as never);
    expect(settings?.indexNowKey).toMatch(/^[a-f0-9]{32,}$/);
  });

  it('running migrate() twice yields one stable key', async () => {
    await migrate();
    const db = await getDb();
    const first = (await db.collection('nbk_settings').findOne({ _id: 'global' } as never))?.indexNowKey;

    await migrate();
    const second = (await db.collection('nbk_settings').findOne({ _id: 'global' } as never))?.indexNowKey;

    expect(second).toBe(first);
  });

  it('never overwrites a key that already exists', async () => {
    const db = await getDb();
    await db.collection('nbk_settings').updateOne(
      { _id: 'global' } as never,
      { $set: { indexNowKey: 'existing-key-untouched' } },
      { upsert: true }
    );

    await migrate();

    const settings = await db.collection('nbk_settings').findOne({ _id: 'global' } as never);
    expect(settings?.indexNowKey).toBe('existing-key-untouched');
  });
});

/**
 * 1.2.x → 1.3.0: sessions' own TTL index on `expiresAt`. Not operator
 * configurable like the audit trail's above — there is no environment
 * variable for it — so this is a plain `createIndex()` with none of the
 * audit index's drop-and-recreate dance; see the comment in `migrate.ts`.
 */
describe('migrate — session TTL index', () => {
  beforeEach(async () => {
    const db = await getDb();
    await db.collection('nbk_sessions').dropIndexes().catch(() => {});
  });

  it('creates a TTL index on expiresAt with expireAfterSeconds: 0', async () => {
    await migrate();

    const db = await getDb();
    const indexes = await db.collection('nbk_sessions').indexes();
    const idx = indexes.find((i) => i.key.expiresAt === 1);
    expect(idx).toBeDefined();
    expect(idx!.expireAfterSeconds).toBe(0);
  });

  it('running migrate() twice is stable — exactly one index on expiresAt', async () => {
    await migrate();
    const db = await getDb();
    const first = await db.collection('nbk_sessions').indexes();

    await migrate();
    const second = await db.collection('nbk_sessions').indexes();

    expect(second).toEqual(first);
    expect(second.filter((i) => i.key.expiresAt === 1)).toHaveLength(1);
  });
});
