import { describe, it, expect, vi, beforeEach } from 'vitest';

const revalidateBlogPaths = vi.fn(async () => {});
// The factory returns a wrapper rather than the spy itself: vi.mock is
// hoisted above the const, so a direct reference would hit the TDZ.
vi.mock('../../src/lib/revalidate', () => ({
  revalidateBlogPaths: (...args: unknown[]) => revalidateBlogPaths(...args),
}));

import { POST as postPost, PUT as putPost, DELETE as deletePost } from '../../src/api/posts';
import {
  POST as postCategory,
  PUT as putCategory,
  DELETE as deleteCategory,
} from '../../src/api/categories';
import { PUT as putSettings } from '../../src/api/settings';
import { createApiToken, getCollection } from '../../src/lib/db';

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

function authedRequest(method: string, body?: unknown, search = '', token = API_KEY): Request {
  const headers = new Headers({ 'content-type': 'application/json' });
  headers.set('authorization', `Bearer ${token}`);
  return new Request(`http://test/api/blog/posts${search}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

beforeEach(async () => {
  revalidateBlogPaths.mockClear();
  await (await getCollection('nbk_redirects')).deleteMany({});
});

describe('posts handlers fire revalidation', () => {
  it('POST fires post-created with slug and categories', async () => {
    const res = await postPost(
      authedRequest('POST', { title: 'Hello', slug: 'rv-hello', content: [], contentHTML: '', status: 'published' })
    );
    expect(res.status).toBe(201);
    expect(revalidateBlogPaths).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'post-created', slug: 'rv-hello' })
    );
  });

  it('PUT with a rename carries old and new slug', async () => {
    const created = await postPost(
      authedRequest('POST', { title: 'Move', slug: 'rv-old', content: [], contentHTML: '', status: 'published' })
    );
    const { data } = await created.json();
    revalidateBlogPaths.mockClear();
    await putPost(authedRequest('PUT', { slug: 'rv-new' }, `?id=${data._id}`));
    expect(revalidateBlogPaths).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'post-updated', oldSlug: 'rv-old', newSlug: 'rv-new' })
    );
  });

  it('DELETE fires post-deleted with the pre-delete slug', async () => {
    const created = await postPost(
      authedRequest('POST', { title: 'Bye', slug: 'rv-bye', content: [], contentHTML: '', status: 'published' })
    );
    const { data } = await created.json();
    revalidateBlogPaths.mockClear();
    await deletePost(authedRequest('DELETE', undefined, `?id=${data._id}`));
    expect(revalidateBlogPaths).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'post-deleted', slug: 'rv-bye' })
    );
  });

  it('a validation failure fires nothing', async () => {
    await postPost(authedRequest('POST', { title: '' }));
    expect(revalidateBlogPaths).not.toHaveBeenCalled();
  });

  it('a permission denial fires nothing', async () => {
    const { plainToken } = await createApiToken('An Author RV', 'author');
    const created = await postPost(
      authedRequest('POST', { title: 'Keep', slug: 'rv-keep', content: [], contentHTML: '', status: 'published' })
    );
    const { data } = await created.json();
    revalidateBlogPaths.mockClear();
    const res = await deletePost(authedRequest('DELETE', undefined, `?id=${data._id}`, plainToken));
    expect(res.status).toBe(403);
    expect(revalidateBlogPaths).not.toHaveBeenCalled();
  });
});


describe('categories and settings fire revalidation', () => {
  it('category POST/PUT/DELETE fire category-changed with the slug', async () => {
    const res = await postCategory(authedRequest('POST', { name: 'RV News' }));
    const { data } = await res.json();
    expect(revalidateBlogPaths).toHaveBeenCalledWith({ type: 'category-changed', slug: data.slug });
    revalidateBlogPaths.mockClear();
    await putCategory(authedRequest('PUT', { name: 'RV Newsroom' }, `?id=${data._id}`));
    expect(revalidateBlogPaths).toHaveBeenCalledWith(expect.objectContaining({ type: 'category-changed' }));
    revalidateBlogPaths.mockClear();
    await deleteCategory(authedRequest('DELETE', undefined, `?id=${data._id}`));
    expect(revalidateBlogPaths).toHaveBeenCalledWith(expect.objectContaining({ type: 'category-changed' }));
  });

  it('a category PUT that renames the slug carries the pre-update slug as oldSlug', async () => {
    // The old `/blog/category/<old>` page stays cached at a URL that no longer
    // resolves unless the event says what the slug used to be — the same
    // old/new pair the posts PUT handler already sends.
    const res = await postCategory(authedRequest('POST', { name: 'RV Rename', slug: 'rv-cat-old' }));
    const { data } = await res.json();
    revalidateBlogPaths.mockClear();

    await putCategory(authedRequest('PUT', { slug: 'rv-cat-new' }, `?id=${data._id}`));

    expect(revalidateBlogPaths).toHaveBeenCalledWith({
      type: 'category-changed',
      slug: 'rv-cat-new',
      oldSlug: 'rv-cat-old',
    });
  });

  it('settings PUT fires settings-changed', async () => {
    await putSettings(authedRequest('PUT', { postsPerPage: 12 }));
    expect(revalidateBlogPaths).toHaveBeenCalledWith({ type: 'settings-changed' });
  });

  it('a failed category create fires nothing', async () => {
    await postCategory(authedRequest('POST', { name: '' }));
    expect(revalidateBlogPaths).not.toHaveBeenCalled();
  });
});
