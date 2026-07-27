/**
 * `updatePost`'s field handling — the `updates = { ...input }` spread.
 *
 * The spread wrote every key of the input straight into `$set`, and *then*
 * some fields were conditionally processed. Any field whose processing block
 * was skipped therefore got written **unprocessed**, which is how two falsy
 * values destroyed data through gates that were meant to protect them:
 *
 *  - `if (input.content)` is false for `''`, so `{content: ''}` skipped the
 *    revision snapshot and every derived-field recompute — and the spread then
 *    `$set` the empty string over the post's blocks. The body was destroyed
 *    *and* the revision that would have allowed recovery was never taken. Both
 *    reachable over HTTP: `{"content": ""}` passes `z.any()`.
 *  - `if (input.slug && …)` is false for `''`, so `{slug: ''}` skipped
 *    `ensureUniqueSlug` and the spread blanked the post's permalink.
 *    `z.string().optional()` has no `min`, so this passes zod too.
 *
 * `title` is rejected by the schema (`min(1)`), which is the proof that the
 * notion of "must not be empty" already existed here — `content` and `slug`
 * just never got it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import {
  createPost,
  updatePost,
  createCategory,
  updateCategory,
  getCollection,
} from '../../src/lib/db';
import { PUT } from '../../src/api/posts';
import { PUT as CATEGORY_PUT } from '../../src/api/categories';
import type {
  CreatePostInput,
  UpdatePostInput,
  UpdateCategoryInput,
} from '../../src/lib/types';

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

const BLOCKS = [{ type: 'paragraph', text: 'The body that must not be lost.' }];

function updateRequest(id: string, body: unknown): Request {
  return new Request(`http://localhost/api/blog/posts?id=${id}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

async function seedPost(): Promise<string> {
  const post = await createPost({
    title: 'Original',
    slug: 'original-slug',
    content: BLOCKS,
    status: 'published',
    categories: [],
    tags: [],
  } as CreatePostInput);
  return post._id.toString();
}

async function stored(id: string): Promise<Record<string, unknown>> {
  const posts = await getCollection('nbk_posts');
  return (await posts.findOne({ _id: new ObjectId(id) })) as unknown as Record<string, unknown>;
}

beforeEach(async () => {
  const posts = await getCollection('nbk_posts');
  await posts.deleteMany({});
  const categories = await getCollection('nbk_categories');
  await categories.deleteMany({});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('updatePost — `content` that is not an array of blocks', () => {
  for (const [label, value] of [
    ['an empty string', ''],
    ['a non-empty string', 'just some text'],
    ['null', null],
    ['zero', 0],
    ['false', false],
    ['an object', { type: 'paragraph' }],
  ] as const) {
    it(`refuses the update for ${label}, leaving the body intact`, async () => {
      const id = await seedPost();

      await expect(
        updatePost(id, { content: value } as unknown as UpdatePostInput)
      ).rejects.toThrow(/content/i);

      const doc = await stored(id);
      expect(doc.content).toEqual(BLOCKS);
      expect(doc.title).toBe('Original');
    });

    it(`writes nothing at all for ${label} — not even the fields it could`, async () => {
      const id = await seedPost();
      const before = await stored(id);

      await expect(
        updatePost(id, {
          title: 'Renamed',
          content: value,
        } as unknown as UpdatePostInput)
      ).rejects.toThrow();

      const after = await stored(id);
      // A refusal has to mean the whole operation did not happen — the same
      // contract the post-commit throws violated in the other direction.
      expect(after.title).toBe('Original');
      expect(after.updatedAt).toEqual(before.updatedAt);
    });
  }

  it('does not silently drop the revision that makes a body recoverable', async () => {
    const id = await seedPost();

    await expect(
      updatePost(id, { content: '' } as unknown as UpdatePostInput)
    ).rejects.toThrow();

    const doc = await stored(id);
    // Nothing was lost, so nothing needed saving — but if the write had gone
    // through with no revision, this is the assertion that would have caught it.
    expect(doc.revisions).toEqual([]);
    expect(doc.content).toEqual(BLOCKS);
  });

  it('still clears the body for an explicit empty array, with a revision', async () => {
    const id = await seedPost();

    const updated = await updatePost(id, { content: [] } as UpdatePostInput);

    expect(updated!.content).toEqual([]);
    const doc = await stored(id);
    const revisions = doc.revisions as { content: unknown }[];
    expect(revisions).toHaveLength(1);
    expect(revisions[0].content).toEqual(BLOCKS);
    expect(doc.wordCount).toBe(0);
    expect(doc.version).toBe(2);
  });

  it('still applies a normal content update, with a revision', async () => {
    const id = await seedPost();
    const next = [{ type: 'paragraph', text: 'A brand new body.' }];

    const updated = await updatePost(id, { content: next } as UpdatePostInput);

    expect(updated!.content).toEqual(next);
    expect((await stored(id)).wordCount).toBe(4);
  });

  it('leaves the body alone when the update never mentions content', async () => {
    const id = await seedPost();
    await updatePost(id, { title: 'Renamed' } as UpdatePostInput);

    const doc = await stored(id);
    expect(doc.content).toEqual(BLOCKS);
    expect(doc.title).toBe('Renamed');
  });
});

describe('updatePost — `slug` that is not a usable permalink', () => {
  for (const [label, value] of [
    ['an empty string', ''],
    ['whitespace only', '   '],
    ['null', null],
    ['a number', 42],
  ] as const) {
    it(`refuses the update for ${label}, leaving the permalink intact`, async () => {
      const id = await seedPost();

      await expect(
        updatePost(id, { slug: value } as unknown as UpdatePostInput)
      ).rejects.toThrow(/slug/i);

      expect((await stored(id)).slug).toBe('original-slug');
    });
  }

  it('still applies a real slug change', async () => {
    const id = await seedPost();
    const updated = await updatePost(id, { slug: 'a-new-slug' } as UpdatePostInput);
    expect(updated!.slug).toBe('a-new-slug');
  });

  it('leaves the permalink alone when the update never mentions it', async () => {
    const id = await seedPost();
    await updatePost(id, { title: 'Renamed' } as UpdatePostInput);
    expect((await stored(id)).slug).toBe('original-slug');
  });
});

describe('updatePost — nothing reaches $set without being handled', () => {
  it('ignores a field that is not part of the update contract, and says so', async () => {
    const id = await seedPost();

    await updatePost(id, {
      title: 'Renamed',
      wordCount: 9999,
      revisions: 'nonsense',
    } as unknown as UpdatePostInput);

    const doc = await stored(id);
    expect(doc.title).toBe('Renamed');
    // Still the real count for the real body, not the 9999 that was sent.
    expect(doc.wordCount).toBe(7);
    expect(doc.revisions).toEqual([]);
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).toContain('wordCount');
  });

  it('cannot be made to write an immutable field', async () => {
    const id = await seedPost();
    // `$set: {_id}` is a MongoDB error; the spread used to hand it straight in.
    await expect(
      updatePost(id, { _id: new ObjectId() } as unknown as UpdatePostInput)
    ).resolves.toBeTruthy();
    expect((await stored(id))._id.toString()).toBe(id);
  });

  it('writes every field the update contract does cover', async () => {
    const id = await seedPost();

    const updated = await updatePost(id, {
      title: 'T',
      excerpt: 'E',
      contentHTML: '<p>H</p>',
      contentText: 'X',
      coverImage: { url: 'https://example.com/a.png' },
      tags: ['t'],
      author: { name: 'A' },
      seo: { metaTitle: 'M' },
      status: 'draft',
      scheduledAt: new Date('2030-01-01'),
    } as UpdatePostInput);

    expect(updated!.title).toBe('T');
    expect(updated!.excerpt).toBe('E');
    expect(updated!.contentHTML).toBe('<p>H</p>');
    expect(updated!.contentText).toBe('X');
    expect(updated!.coverImage!.url).toBe('https://example.com/a.png');
    expect(updated!.tags).toEqual(['t']);
    expect(updated!.author.name).toBe('A');
    expect(updated!.seo!.metaTitle).toBe('M');
    expect(updated!.status).toBe('draft');
  });
});

describe('updateCategory — the identical spread, one function over', () => {
  async function seedCategory(): Promise<{ id: string; parentId: string }> {
    const parent = await createCategory({ name: 'Parent', order: 0 });
    const child = await createCategory({
      name: 'Engineering',
      order: 1,
      parentId: parent._id.toString(),
    });
    return { id: child._id.toString(), parentId: parent._id.toString() };
  }

  async function storedCategory(id: string): Promise<Record<string, unknown>> {
    const col = await getCollection('nbk_categories');
    return (await col.findOne({ _id: new ObjectId(id) })) as unknown as Record<string, unknown>;
  }

  for (const [label, value] of [
    ['an empty string', ''],
    ['whitespace only', '   '],
    ['null', null],
    ['a number', 42],
  ] as const) {
    it(`refuses a category slug that is ${label}`, async () => {
      const { id } = await seedCategory();

      await expect(
        updateCategory(id, { slug: value } as unknown as UpdateCategoryInput)
      ).rejects.toThrow(/slug/i);

      expect((await storedCategory(id)).slug).toBe('engineering');
    });
  }

  it('leaves a parent link alone rather than writing a string over it', async () => {
    const { id, parentId } = await seedCategory();

    await updateCategory(id, { parentId: '' } as UpdateCategoryInput);

    const doc = await storedCategory(id);
    expect(doc.parentId).toEqual(new ObjectId(parentId));
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).toContain('parentId');
  });

  it('still applies a real slug and name change', async () => {
    const { id } = await seedCategory();
    const updated = await updateCategory(id, { slug: 'eng', name: 'Eng' });

    expect(updated!.slug).toBe('eng');
    expect(updated!.name).toBe('Eng');
  });

  it('ignores a field a category update cannot set, and says so', async () => {
    const { id } = await seedCategory();

    await updateCategory(id, { postCount: 999 } as unknown as UpdateCategoryInput);

    expect((await storedCategory(id)).postCount).toBe(0);
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).toContain('postCount');
  });
});

describe('PUT /api/blog/posts — the same two values over HTTP', () => {
  it('rejects an empty content with 400, not a 500, and keeps the body', async () => {
    const id = await seedPost();

    const res = await PUT(updateRequest(id, { content: '' }));

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('VALIDATION_ERROR');
    expect((await stored(id)).content).toEqual(BLOCKS);
  });

  it('rejects a non-array content with 400', async () => {
    const id = await seedPost();
    const res = await PUT(updateRequest(id, { content: { type: 'paragraph' } }));
    expect(res.status).toBe(400);
  });

  it('rejects an empty slug with 400 and keeps the permalink', async () => {
    const id = await seedPost();

    const res = await PUT(updateRequest(id, { slug: '' }));

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('VALIDATION_ERROR');
    expect((await stored(id)).slug).toBe('original-slug');
  });

  it('still accepts a well-formed update', async () => {
    const id = await seedPost();
    const res = await PUT(updateRequest(id, { content: [], slug: 'fine-slug' }));

    expect(res.status).toBe(200);
    const doc = await stored(id);
    expect(doc.slug).toBe('fine-slug');
    expect(doc.content).toEqual([]);
    expect((doc.revisions as unknown[])).toHaveLength(1);
  });
});

describe('PUT /api/blog/categories — an empty slug over HTTP', () => {
  it('rejects it with 400 and keeps the category slug', async () => {
    const category = await createCategory({ name: 'Engineering', order: 0 });
    const id = category._id.toString();

    const res = await CATEGORY_PUT(
      new Request(`http://localhost/api/blog/categories?id=${id}`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${API_KEY}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ slug: '' }),
      })
    );

    expect(res.status).toBe(400);
    const col = await getCollection('nbk_categories');
    expect((await col.findOne({ _id: new ObjectId(id) }))!.slug).toBe('engineering');
  });
});
