/**
 * Category normalisation at the write boundary (1.1.0).
 *
 * `post.categories` stores slugs — `updateCategoryPostCount()` counts with
 * `{ categories: categorySlug }` and `/blog/category/[slug]` routes on the same
 * value. The admin panel sends slugs; an API consumer naturally sends names,
 * and those were stored verbatim. The result was three silent failures at once:
 * `postCount` stuck at 0, category URLs like `/blog/category/AI Search & Discovery`,
 * and a raw badge on every card.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { POST, PUT, GET } from '../../src/api/posts';
import {
  createCategory,
  createPost,
  updatePost,
  deletePost,
  hardDeletePost,
  getCollection,
} from '../../src/lib/db';

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

function authedRequest(url: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${API_KEY}`);
  headers.set('content-type', 'application/json');
  return new Request(url, { ...init, headers });
}

function createRequest(body: unknown): Request {
  return authedRequest('http://localhost/api/blog/posts', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

function updateRequest(id: string, body: unknown): Request {
  return authedRequest(`http://localhost/api/blog/posts?id=${id}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  const posts = await getCollection('nbk_posts');
  await posts.deleteMany({});

  // Seeded here rather than in a top-level beforeAll: the MongoDB URI is
  // installed by tests/setup.ts's own beforeAll, so a hook in this file that
  // touches the database has to come after it.
  const categories = await getCollection('nbk_categories');
  if ((await categories.countDocuments({})) === 0) {
    await createCategory({ name: 'AI Search & Discovery', order: 0 });
    await createCategory({ name: 'Engineering', order: 0 });
  }
});

describe('POST /api/blog/posts — categories are normalised to slugs', () => {
  it('stores a slug when a slug is sent (unchanged behaviour)', async () => {
    const res = await POST(
      createRequest({ title: 'Slug in', content: [], categories: ['engineering'] })
    );
    expect(res.status).toBe(201);
    expect((await res.json()).data.categories).toEqual(['engineering']);
  });

  it('stores the slug when a category NAME is sent', async () => {
    const res = await POST(
      createRequest({
        title: 'Name in',
        content: [],
        categories: ['AI Search & Discovery'],
      })
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.categories).toEqual(['ai-search-discovery']);

    // Round-trips: it is what got stored, not just what got echoed back.
    const get = await GET(new Request(`http://localhost/api/blog/posts?id=${body.data._id}`));
    expect((await get.json()).data.categories).toEqual(['ai-search-discovery']);
  });

  it('matches a name case-insensitively and whitespace-tolerantly', async () => {
    const res = await POST(
      createRequest({
        title: 'Sloppy name in',
        content: [],
        categories: ['  ai search & discovery '],
      })
    );
    expect((await res.json()).data.categories).toEqual(['ai-search-discovery']);
  });

  it('passes an unmatched value through, does not drop it and does not invent a category', async () => {
    const res = await POST(
      createRequest({ title: 'Ghost in', content: [], categories: ['Ghost Category'] })
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.categories).toEqual(['Ghost Category']);

    const categories = await getCollection('nbk_categories');
    expect(await categories.countDocuments({ name: 'Ghost Category' })).toBe(0);
  });

  it('reports the unmatched value in the response so it is discoverable, not mysterious', async () => {
    const res = await POST(
      createRequest({
        title: 'Ghost warning',
        content: [],
        categories: ['engineering', 'Ghost Category'],
      })
    );
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(Array.isArray(body.warnings)).toBe(true);
    expect(body.warnings.join(' ')).toContain('Ghost Category');
    expect(body.warnings.join(' ')).toContain('engineering');
  });

  it('adds no warnings when everything resolves', async () => {
    const res = await POST(
      createRequest({ title: 'No warnings', content: [], categories: ['Engineering'] })
    );
    expect((await res.json()).warnings).toBeUndefined();
  });

  it('keeps postCount in step with published posts', async () => {
    await POST(
      createRequest({
        title: 'Counted',
        content: [],
        status: 'published',
        categories: ['AI Search & Discovery'],
      })
    );

    const categories = await getCollection('nbk_categories');
    const cat = await categories.findOne({ slug: 'ai-search-discovery' });
    expect(cat!.postCount).toBe(1);
  });
});

describe('PUT /api/blog/posts — categories are normalised to slugs', () => {
  it('normalises a name on update', async () => {
    const created = await POST(createRequest({ title: 'To update', content: [] }));
    const id = (await created.json()).data._id;

    const res = await PUT(updateRequest(id, { categories: ['AI Search & Discovery'] }));
    expect(res.status).toBe(200);
    expect((await res.json()).data.categories).toEqual(['ai-search-discovery']);
  });

  it('reports unmatched values on update too', async () => {
    const created = await POST(createRequest({ title: 'To update with a ghost', content: [] }));
    const id = (await created.json()).data._id;

    const res = await PUT(updateRequest(id, { categories: ['Ghost Category'] }));
    const body = await res.json();
    expect(body.warnings.join(' ')).toContain('Ghost Category');
  });

  it('leaves categories alone when the update does not mention them', async () => {
    const created = await POST(
      createRequest({ title: 'Untouched categories', content: [], categories: ['engineering'] })
    );
    const id = (await created.json()).data._id;

    const res = await PUT(updateRequest(id, { title: 'Renamed' }));
    const body = await res.json();
    expect(body.data.title).toBe('Renamed');
    expect(body.data.categories).toEqual(['engineering']);
  });

  it('recomputes postCount for the categories left as well as the ones joined', async () => {
    const created = await POST(
      createRequest({
        title: 'Moves category',
        content: [],
        status: 'published',
        categories: ['Engineering'],
      })
    );
    const id = (await created.json()).data._id;

    const categories = await getCollection('nbk_categories');
    expect((await categories.findOne({ slug: 'engineering' }))!.postCount).toBe(1);

    await PUT(updateRequest(id, { categories: ['AI Search & Discovery'] }));

    expect((await categories.findOne({ slug: 'engineering' }))!.postCount).toBe(0);
    expect((await categories.findOne({ slug: 'ai-search-discovery' }))!.postCount).toBe(1);
  });
});

describe('the library write functions normalise too, not just the route handlers', () => {
  // `createPost`/`updatePost` are exported from the package root; an import
  // script or a CMS sync calls them directly and never touches the API layer.
  it('createPost resolves a name to its slug', async () => {
    const post = await createPost({
      title: 'Direct create',
      content: [],
      categories: ['AI Search & Discovery'],
      tags: [],
      status: 'draft',
      seo: undefined,
    } as never);
    expect(post.categories).toEqual(['ai-search-discovery']);
  });

  it('hardDeletePost refreshes the count of the categories the post was in', async () => {
    // Unreferenced today, so this is a trap being closed rather than a live
    // bug: whoever wires up a hard delete inherits a postCount that counts a
    // document that no longer exists.
    const post = await createPost({
      title: 'Hard deleted',
      content: [],
      categories: ['Engineering'],
      tags: [],
      status: 'published',
    } as never);

    const categories = await getCollection('nbk_categories');
    expect((await categories.findOne({ slug: 'engineering' }))!.postCount).toBe(1);

    await hardDeletePost(String(post._id));

    expect((await categories.findOne({ slug: 'engineering' }))!.postCount).toBe(0);
  });

  it('deletePost (archive) refreshes the same counts', async () => {
    const post = await createPost({
      title: 'Archived',
      content: [],
      categories: ['Engineering'],
      tags: [],
      status: 'published',
    } as never);

    const categories = await getCollection('nbk_categories');
    expect((await categories.findOne({ slug: 'engineering' }))!.postCount).toBe(1);

    await deletePost(String(post._id));

    expect((await categories.findOne({ slug: 'engineering' }))!.postCount).toBe(0);
  });

  it('updatePost resolves a name to its slug', async () => {
    const post = await createPost({
      title: 'Direct update',
      content: [],
      categories: [],
      tags: [],
      status: 'draft',
    } as never);
    const updated = await updatePost(String(post._id), {
      categories: ['Engineering'],
    } as never);
    expect(updated!.categories).toEqual(['engineering']);
  });
});
