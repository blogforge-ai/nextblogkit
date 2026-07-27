/**
 * The 1.0.x → 1.1.0 category migration.
 *
 * Normalising writes does nothing for the posts already in the database. This
 * converts stored category *names* to slugs, leaves values that match no
 * category alone, and recomputes `postCount` — the number the user actually
 * looks at — for every category it touched.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { getDb } from '../../src/lib/db';
import { migrate } from '../../src/cli/migrate';

const CATEGORIES = [
  { name: 'AI Search & Discovery', slug: 'ai-search-discovery', order: 0, postCount: 0 },
  { name: 'Engineering', slug: 'engineering', order: 1, postCount: 0 },
];

/** A mixed collection: names, slugs, an unmatched value, a draft, and none at all. */
async function seedMixed() {
  const db = await getDb();
  await db.collection('nbk_categories').insertMany(CATEGORIES.map((c) => ({ ...c })));
  await db.collection('nbk_posts').insertMany([
    { title: 'By name', slug: 'by-name', status: 'published', categories: ['AI Search & Discovery'] },
    { title: 'By slug', slug: 'by-slug', status: 'published', categories: ['ai-search-discovery'] },
    {
      title: 'Mixed and unmatched',
      slug: 'mixed',
      status: 'published',
      categories: ['Engineering', 'Ghost Category'],
    },
    { title: 'Draft', slug: 'draft', status: 'draft', categories: ['engineering'] },
    { title: 'No categories', slug: 'none', status: 'published', categories: [] },
    { title: 'Sloppy case', slug: 'sloppy', status: 'published', categories: ['  engineering '] },
  ]);
}

async function postCategories(slug: string): Promise<string[]> {
  const db = await getDb();
  const doc = await db.collection('nbk_posts').findOne({ slug });
  return doc!.categories as string[];
}

async function postCount(slug: string): Promise<number> {
  const db = await getDb();
  const doc = await db.collection('nbk_categories').findOne({ slug });
  return doc!.postCount as number;
}

beforeEach(async () => {
  const db = await getDb();
  await db.collection('nbk_posts').deleteMany({});
  await db.collection('nbk_categories').deleteMany({});
  await db.collection('nbk_media').deleteMany({});
});

afterEach(() => vi.restoreAllMocks());

describe('migrate — category names to slugs', () => {
  it('converts a stored name to its slug', async () => {
    await seedMixed();
    await migrate();
    expect(await postCategories('by-name')).toEqual(['ai-search-discovery']);
  });

  it('leaves an already-slug value untouched', async () => {
    await seedMixed();
    await migrate();
    expect(await postCategories('by-slug')).toEqual(['ai-search-discovery']);
    expect(await postCategories('draft')).toEqual(['engineering']);
  });

  it('does not damage a value that matches no category', async () => {
    await seedMixed();
    await migrate();
    expect(await postCategories('mixed')).toEqual(['engineering', 'Ghost Category']);
  });

  it('normalises case and whitespace on the way', async () => {
    await seedMixed();
    await migrate();
    expect(await postCategories('sloppy')).toEqual(['engineering']);
  });

  it('leaves a post with no categories alone', async () => {
    await seedMixed();
    await migrate();
    expect(await postCategories('none')).toEqual([]);
  });

  it('recomputes postCount for the affected categories, counting published posts only', async () => {
    await seedMixed();
    await migrate();
    // ai-search-discovery: by-name + by-slug, both published.
    expect(await postCount('ai-search-discovery')).toBe(2);
    // engineering: mixed + sloppy published; draft is not counted.
    expect(await postCount('engineering')).toBe(2);
  });

  it('is idempotent — a second run changes nothing', async () => {
    await seedMixed();
    await migrate();
    const db = await getDb();
    const first = await db.collection('nbk_posts').find({}).sort({ slug: 1 }).toArray();
    const firstCats = await db.collection('nbk_categories').find({}).sort({ slug: 1 }).toArray();

    await migrate();
    const second = await db.collection('nbk_posts').find({}).sort({ slug: 1 }).toArray();
    const secondCats = await db.collection('nbk_categories').find({}).sort({ slug: 1 }).toArray();

    expect(second).toEqual(first);
    expect(secondCats).toEqual(firstCats);
  });

  it('reports what it changed and what it could not', async () => {
    await seedMixed();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await migrate();
    const output = log.mock.calls.map((c) => c.join(' ')).join('\n');

    expect(output).toMatch(/categor/i);
    expect(output).toContain('Ghost Category');
    expect(output).toMatch(/postCount/i);
  });

  it('says nothing about categories when there is nothing to convert', async () => {
    const db = await getDb();
    await db.collection('nbk_categories').insertMany(CATEGORIES.map((c) => ({ ...c })));
    await db.collection('nbk_posts').insertOne({
      title: 'Already fine',
      slug: 'fine',
      status: 'published',
      categories: ['engineering'],
    });

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await migrate();
    const output = log.mock.calls.map((c) => c.join(' ')).join('\n');

    expect(output).not.toMatch(/Normalised/i);
    // A run that changes nothing still leaves the count correct.
    expect(await postCount('engineering')).toBe(1);
  });

  it('leaves a malformed categories field byte-identical and still completes the run', async () => {
    // `categories` is typed as an array and the zod schema cannot produce
    // anything else — but legacy data, hand-edited documents and foreign
    // importers can, and old data is exactly what a migration exists to
    // handle. Trusting the type here iterated a bare string character by
    // character, wrote ["f","o"] over the original, and then threw
    // `before.filter is not a function` — corrupting the document and
    // aborting the whole migration before postCount and ensureIndexes.
    const db = await getDb();
    await db.collection('nbk_categories').insertMany(CATEGORIES.map((c) => ({ ...c })));
    await db.collection('nbk_posts').insertMany([
      { title: 'String', slug: 'string-cats', status: 'published', categories: 'foo' },
      { title: 'Object', slug: 'object-cats', status: 'published', categories: { a: 1 } },
      { title: 'Null', slug: 'null-cats', status: 'published', categories: null },
      { title: 'Number', slug: 'number-cats', status: 'published', categories: 42 },
      { title: 'Valid', slug: 'valid-cats', status: 'published', categories: ['Engineering'] },
    ]);

    const before = await db.collection('nbk_posts').find({}).sort({ slug: 1 }).toArray();

    await migrate();

    // The valid post still migrates — one bad document must not cost the rest.
    expect(await postCategories('valid-cats')).toEqual(['engineering']);

    // The malformed ones come through untouched, not "repaired" into an array.
    for (const slug of ['string-cats', 'object-cats', 'null-cats', 'number-cats']) {
      const original = before.find((d) => d.slug === slug)!;
      const now = await db.collection('nbk_posts').findOne({ slug });
      expect(now).toEqual(original);
    }

    // The run completed: postCount was recomputed and the indexes were built.
    expect(await postCount('engineering')).toBe(1);
    const indexes = await db.collection('nbk_posts').indexes();
    expect(indexes.some((i) => i.key.slug === 1)).toBe(true);
  });

  it('reports the documents it skipped so an operator can go and look', async () => {
    const db = await getDb();
    await db.collection('nbk_categories').insertMany(CATEGORIES.map((c) => ({ ...c })));
    await db.collection('nbk_posts').insertOne({
      title: 'String',
      slug: 'string-cats',
      status: 'published',
      categories: 'foo',
    });

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await migrate();
    const output = log.mock.calls.map((c) => c.join(' ')).join('\n');

    expect(output).toMatch(/skipped/i);
    expect(output).toContain('string-cats');
  });

  it('is still idempotent with malformed documents present', async () => {
    const db = await getDb();
    await db.collection('nbk_categories').insertMany(CATEGORIES.map((c) => ({ ...c })));
    await db.collection('nbk_posts').insertMany([
      { title: 'String', slug: 'string-cats', status: 'published', categories: 'foo' },
      { title: 'Valid', slug: 'valid-cats', status: 'published', categories: ['Engineering'] },
    ]);

    await migrate();
    const first = await db.collection('nbk_posts').find({}).sort({ slug: 1 }).toArray();
    await migrate();
    const second = await db.collection('nbk_posts').find({}).sort({ slug: 1 }).toArray();

    expect(second).toEqual(first);
  });

  it('leaves posts alone when no categories are defined at all', async () => {
    const db = await getDb();
    await db.collection('nbk_posts').insertOne({
      title: 'Orphan',
      slug: 'orphan',
      status: 'published',
      categories: ['Some Name'],
    });

    await migrate();

    expect(await postCategories('orphan')).toEqual(['Some Name']);
  });
});
