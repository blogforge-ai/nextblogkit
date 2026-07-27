/**
 * The write paths in `lib/db.ts` against a `categories` field that is not an
 * array of strings — on the way in (`createPost`/`updatePost` input) and on
 * the way out (a legacy document already in the collection).
 *
 * Two contracts are pinned here.
 *
 *  1. **No silent corruption on write.** `createPost` is exported from the
 *     package root and `db.ts`'s own comment says importers call it directly,
 *     bypassing the route's zod. `createPost({ categories: 'Engineering' })`
 *     stored `["E","n","g","i","e","r"]` in 1.1.0, with no throw and no
 *     warning.
 *  2. **A committed write cannot then throw.** `refreshCategoryCounts` runs
 *     *after* the insert/`$set`/delete has landed. It called `slugs.filter`
 *     and spread `existing.categories` outside any guard, so a legacy document
 *     made `hardDeletePost` delete the row and *then* raise
 *     `slugs.filter is not a function`. A caller seeing an exception has to be
 *     able to conclude the operation did not happen.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import {
  createCategory,
  createPost,
  updatePost,
  deletePost,
  hardDeletePost,
  resolvePostCategories,
  getCollection,
} from '../../src/lib/db';
import type { CreatePostInput, UpdatePostInput } from '../../src/lib/types';

/** The published signature is `string[]`; these callers are the ones it never policed. */
function input(categories: unknown): CreatePostInput {
  return {
    title: 'Malformed categories',
    content: [],
    status: 'published',
    categories: categories as string[],
    tags: [],
  } as CreatePostInput;
}

async function postCount(slug: string): Promise<number> {
  const col = await getCollection('nbk_categories');
  const doc = await col.findOne({ slug });
  return doc!.postCount as number;
}

async function setPostCount(slug: string, value: number): Promise<void> {
  const col = await getCollection('nbk_categories');
  await col.updateOne({ slug }, { $set: { postCount: value } });
}

/** A document shaped the way a 1.0.x importer, a hand edit or a foreign writer left it. */
async function insertLegacyPost(categories: unknown, slug = 'legacy'): Promise<string> {
  const posts = await getCollection('nbk_posts');
  const result = await posts.insertOne({
    title: 'Legacy',
    slug,
    status: 'published',
    content: [],
    categories,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never);
  return result.insertedId.toString();
}

/** Everything `console.warn` was told this test, as one string. */
function warned(): string {
  return vi.mocked(console.warn).mock.calls.flat().join(' ');
}

async function storedCategories(slug: string): Promise<unknown> {
  const posts = await getCollection('nbk_posts');
  const doc = await posts.findOne({ slug });
  return doc?.categories;
}

beforeEach(async () => {
  const posts = await getCollection('nbk_posts');
  await posts.deleteMany({});

  const categories = await getCollection('nbk_categories');
  await categories.deleteMany({});
  await createCategory({ name: 'AI Search & Discovery', order: 0 });
  await createCategory({ name: 'Engineering', order: 1 });

  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('createPost — a `categories` that is not an array', () => {
  it('stores a bare string as the one category it is, resolved to its slug', async () => {
    const post = await createPost(input('Engineering'));
    expect(post.categories).toEqual(['engineering']);
    expect(await storedCategories(post.slug)).toEqual(['engineering']);
  });

  it('never writes the characters of a string', async () => {
    const post = await createPost(input('Engineering'));
    expect(post.categories).not.toContain('E');
    expect(post.categories).toHaveLength(1);
  });

  it('keeps an unmatched bare string whole, and warns', async () => {
    const post = await createPost(input('Ghost Category'));
    expect(post.categories).toEqual(['Ghost Category']);
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).toContain('Ghost Category');
  });

  it('counts the post under the category the string named', async () => {
    await createPost(input('Engineering'));
    expect(await postCount('engineering')).toBe(1);
  });

  it('stores nothing for a number, reports it, and does not throw', async () => {
    const post = await createPost(input(42));
    expect(post.categories).toEqual([]);
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).toContain('number 42');
  });

  it('stores nothing for an object, reports it, and does not throw', async () => {
    const post = await createPost(input({ slug: 'engineering' }));
    expect(post.categories).toEqual([]);
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).toContain('object');
  });

  it('treats null as no categories, silently', async () => {
    const post = await createPost(input(null));
    expect(post.categories).toEqual([]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('leaves a well-formed array behaving exactly as before', async () => {
    const post = await createPost(input(['Engineering', 'ai-search-discovery']));
    expect(post.categories).toEqual(['engineering', 'ai-search-discovery']);
    expect(await postCount('engineering')).toBe(1);
    expect(await postCount('ai-search-discovery')).toBe(1);
    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe('updatePost — a legacy document whose `categories` is not an array', () => {
  it('applies the update and refreshes the count the string named', async () => {
    await setPostCount('engineering', 99);
    const id = await insertLegacyPost('engineering');

    await updatePost(id, { title: 'Renamed' } as UpdatePostInput);

    const posts = await getCollection('nbk_posts');
    const doc = await posts.findOne({ slug: 'legacy' });
    expect(doc!.title).toBe('Renamed');
    // MongoDB matches `{categories: 'engineering'}` against a scalar field too,
    // so this post really is counted under that category: reading the field as
    // `[]` would leave the number permanently wrong.
    expect(await postCount('engineering')).toBe(1);
  });

  it('does not throw after the $set has already landed (number)', async () => {
    const id = await insertLegacyPost(42);
    await expect(updatePost(id, { title: 'Renamed' } as UpdatePostInput)).resolves.toBeTruthy();

    const posts = await getCollection('nbk_posts');
    expect((await posts.findOne({ slug: 'legacy' }))!.title).toBe('Renamed');
  });

  it('does not throw after the $set has already landed (object)', async () => {
    const id = await insertLegacyPost({ slug: 'engineering' });
    await expect(updatePost(id, { title: 'Renamed' } as UpdatePostInput)).resolves.toBeTruthy();
  });

  it('does not throw after the $set has already landed (null)', async () => {
    const id = await insertLegacyPost(null);
    await expect(updatePost(id, { title: 'Renamed' } as UpdatePostInput)).resolves.toBeTruthy();
  });

  it('normalises a bare string sent as the update itself', async () => {
    const id = await insertLegacyPost(['engineering']);
    const updated = await updatePost(id, { categories: 'AI Search & Discovery' } as unknown as UpdatePostInput);
    expect(updated!.categories).toEqual(['ai-search-discovery']);
  });

  it('leaves a well-formed update behaving exactly as before', async () => {
    const post = await createPost(input(['Engineering']));
    const updated = await updatePost(post._id.toString(), {
      categories: ['ai-search-discovery'],
    } as UpdatePostInput);

    expect(updated!.categories).toEqual(['ai-search-discovery']);
    expect(await postCount('engineering')).toBe(0);
    expect(await postCount('ai-search-discovery')).toBe(1);
  });
});

describe('updatePost — a falsy `categories` is a mention, not an absence', () => {
  /**
   * `if (input.categories)` let `''`, `0` and `false` skip normalisation
   * entirely — and then `updates = { ...input }` `$set` the raw scalar over
   * the post's array. Silent, unwarned data loss, producing exactly the
   * document shape that makes every component mapping the field throw.
   */
  async function postWithCategories(): Promise<string> {
    const post = await createPost(input(['Engineering']));
    return post._id.toString();
  }

  async function categoriesOf(id: string): Promise<unknown> {
    const posts = await getCollection('nbk_posts');
    const doc = await posts.findOne({ _id: new ObjectId(id) });
    return doc!.categories;
  }

  for (const [label, value] of [
    ["an empty string", ''],
    ['zero', 0],
    ['false', false],
    ['a whitespace-only string', '   '],
    ['a number naming no category', 42],
    ['an object', { slug: 'engineering' }],
    ['null', null],
  ] as const) {
    it(`leaves the stored array alone, and says so, for ${label}`, async () => {
      const id = await postWithCategories();

      const updated = await updatePost(id, { categories: value } as unknown as UpdatePostInput);

      expect(updated!.categories).toEqual(['engineering']);
      expect(await categoriesOf(id)).toEqual(['engineering']);
      expect(warned()).toContain('left unchanged');
    });

    it(`never stores the scalar itself for ${label}`, async () => {
      const id = await postWithCategories();
      await updatePost(id, { categories: value } as unknown as UpdatePostInput);
      // The crash shape: `post.categories.map` on a non-array takes out
      // BlogCard, BlogPostPage and the admin PostList.
      expect(Array.isArray(await categoriesOf(id))).toBe(true);
    });
  }

  it('applies the rest of the update while leaving the field alone', async () => {
    const id = await postWithCategories();
    const updated = await updatePost(id, {
      title: 'Renamed',
      categories: '',
    } as unknown as UpdatePostInput);

    expect(updated!.title).toBe('Renamed');
    expect(updated!.categories).toEqual(['engineering']);
  });

  it('still clears the field for an explicit empty array', async () => {
    // `[]` is the one shape that unambiguously says "make this empty", and it
    // has to keep working — this is the documented way to remove categories.
    const id = await postWithCategories();
    const updated = await updatePost(id, { categories: [] } as UpdatePostInput);

    expect(updated!.categories).toEqual([]);
    expect(await postCount('engineering')).toBe(0);
  });

  it('still clears the field for an array of blanks', async () => {
    const id = await postWithCategories();
    const updated = await updatePost(id, { categories: ['', '  '] } as UpdatePostInput);
    expect(updated!.categories).toEqual([]);
  });

  it('leaves the field alone when the update never mentions it', async () => {
    const id = await postWithCategories();
    const updated = await updatePost(id, { title: 'Renamed' } as UpdatePostInput);

    expect(updated!.categories).toEqual(['engineering']);
    expect(warned()).toBe('');
  });

  it('treats an explicit undefined as "not mentioned", not as "clear"', async () => {
    const id = await postWithCategories();
    const updated = await updatePost(id, { categories: undefined } as UpdatePostInput);

    expect(updated!.categories).toEqual(['engineering']);
  });

  it('still applies a usable value', async () => {
    const id = await postWithCategories();
    const updated = await updatePost(id, {
      categories: ['ai-search-discovery'],
    } as UpdatePostInput);

    expect(updated!.categories).toEqual(['ai-search-discovery']);
  });
});

describe('updatePost — the `existing.revisions` spread, three lines from the other one', () => {
  it('does not shred a legacy scalar `revisions` into characters', async () => {
    const id = await insertLegacyPost(['engineering'], 'legacy-revisions');
    const posts = await getCollection('nbk_posts');
    await posts.updateOne({ slug: 'legacy-revisions' }, { $set: { revisions: 'abc' } });

    // `input.content` is what makes updatePost save a revision at all.
    await updatePost(id, { content: [{ type: 'paragraph', text: 'hi' }] } as UpdatePostInput);

    const doc = await posts.findOne({ slug: 'legacy-revisions' });
    const revisions = doc!.revisions as unknown[];
    expect(revisions).toHaveLength(1);
    expect(revisions[0]).toMatchObject({ title: 'Legacy' });
    expect(revisions).not.toContain('a');
  });
});

describe('deletePost — a legacy document whose `categories` is not an array', () => {
  it('archives the post and refreshes the count, without throwing', async () => {
    await setPostCount('engineering', 5);
    const id = await insertLegacyPost('engineering');

    await expect(deletePost(id)).resolves.toBe(true);

    const posts = await getCollection('nbk_posts');
    expect((await posts.findOne({ slug: 'legacy' }))!.status).toBe('archived');
    expect(await postCount('engineering')).toBe(0);
  });

  it('does not throw after the archive has landed (number)', async () => {
    const id = await insertLegacyPost(42);
    await expect(deletePost(id)).resolves.toBe(true);

    const posts = await getCollection('nbk_posts');
    expect((await posts.findOne({ slug: 'legacy' }))!.status).toBe('archived');
  });

  it('does not throw after the archive has landed (object)', async () => {
    const id = await insertLegacyPost({ slug: 'engineering' });
    await expect(deletePost(id)).resolves.toBe(true);
  });

  it('leaves a well-formed delete behaving exactly as before', async () => {
    const post = await createPost(input(['Engineering']));
    expect(await postCount('engineering')).toBe(1);

    await expect(deletePost(post._id.toString())).resolves.toBe(true);
    expect(await postCount('engineering')).toBe(0);
  });
});

describe('hardDeletePost — a legacy document whose `categories` is not an array', () => {
  it('deletes the post and refreshes the count, without throwing', async () => {
    await setPostCount('engineering', 5);
    const id = await insertLegacyPost('engineering');

    await expect(hardDeletePost(id)).resolves.toBe(true);

    const posts = await getCollection('nbk_posts');
    expect(await posts.findOne({ slug: 'legacy' })).toBeNull();
    expect(await postCount('engineering')).toBe(0);
  });

  it('does not throw after the document has already been deleted (number)', async () => {
    const id = await insertLegacyPost(42);
    await expect(hardDeletePost(id)).resolves.toBe(true);

    const posts = await getCollection('nbk_posts');
    expect(await posts.findOne({ slug: 'legacy' })).toBeNull();
  });

  it('does not throw after the document has already been deleted (object)', async () => {
    const id = await insertLegacyPost({ slug: 'engineering' });
    await expect(hardDeletePost(id)).resolves.toBe(true);
  });

  it('does not throw after the document has already been deleted (null)', async () => {
    const id = await insertLegacyPost(null);
    await expect(hardDeletePost(id)).resolves.toBe(true);
  });

  it('leaves a well-formed hard delete behaving exactly as before', async () => {
    const post = await createPost(input(['Engineering']));
    expect(await postCount('engineering')).toBe(1);

    await expect(hardDeletePost(post._id.toString())).resolves.toBe(true);
    expect(await postCount('engineering')).toBe(0);
  });
});

describe('resolvePostCategories — the exported resolver, called directly', () => {
  it('reads a bare string as one value instead of returning its characters', async () => {
    // The literal original defect: this returned
    // {categories:['f','o'], unmatched:['f','o']}.
    expect(await resolvePostCategories('foo' as unknown as string[])).toEqual({
      categories: ['foo'],
      unmatched: ['foo'],
    });
  });

  it('resolves a bare category name to its slug', async () => {
    expect(await resolvePostCategories('Engineering' as unknown as string[])).toEqual({
      categories: ['engineering'],
      unmatched: [],
    });
  });

  it('reports a value that cannot be a category at all', async () => {
    const result = await resolvePostCategories(42 as unknown as string[]);
    expect(result.categories).toEqual([]);
    expect(result.invalid).toEqual(['number 42']);
  });
});
