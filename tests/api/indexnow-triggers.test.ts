import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { POST, PUT, DELETE } from '../../src/api/posts';
import { getCollection } from '../../src/lib/db';
import { resetEnvCache } from '../../src/lib/config';

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

function authedRequest(method: string, body?: unknown, search = ''): Request {
  const headers = new Headers({ 'content-type': 'application/json' });
  headers.set('authorization', `Bearer ${API_KEY}`);
  return new Request(`http://test/api/blog/posts${search}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

// pingForSlugs resolves BLOGPANEL_SITE_URL and settings itself — both are set
// up per-test here so the trigger points in posts.ts actually reach fetch.
// `fetch` is stubbed once, at the very top of the test, rather than swapped in
// partway through: every trigger is `void pingForSlugs(...)` in posts.ts —
// fire-and-forget — so a POST used only to set up a published post for a
// later PUT/DELETE can still have its own ping in flight when the test's next
// line runs. Stubbing a *new* mock at that point would race the earlier
// ping's `fetch` call, which resolves against whatever `global.fetch` happens
// to be when it finally executes.
beforeEach(async () => {
  vi.restoreAllMocks();
  vi.stubEnv('BLOGPANEL_SITE_URL', 'https://test.example');
  resetEnvCache();
  fetchMock = vi.fn(async () => new Response('', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const settings = await getCollection('nbk_settings');
  await settings.updateOne(
    { _id: 'global' } as never,
    { $set: { indexNowKey: 'k'.repeat(32), indexNowEnabled: true } },
    { upsert: true }
  );
  await (await getCollection('nbk_posts')).deleteMany({});
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

function urlSet(): Set<string> {
  const urls = new Set<string>();
  for (const call of fetchMock.mock.calls) {
    const body = JSON.parse((call[1] as RequestInit).body as string);
    for (const url of body.urlList as string[]) urls.add(url);
  }
  return urls;
}

/** Waits for the fire-and-forget ping(s) to land, then clears the mock. */
async function waitForPing(times = 1): Promise<void> {
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(times));
}

/** Creates a post as setup, draining and clearing any ping it triggers. */
async function createSetupPost(body: Record<string, unknown>): Promise<string> {
  const res = await POST(authedRequest('POST', body));
  const { data } = await res.json();
  if (body.status === 'published') await waitForPing();
  fetchMock.mockClear();
  return data._id;
}

describe('IndexNow triggers wired through the posts API', () => {
  it('POST of a published post pings its slug', async () => {
    const res = await POST(
      authedRequest('POST', { title: 'Hello', slug: 'hello', content: [], contentHTML: '', status: 'published' })
    );
    expect(res.status).toBe(201);
    await waitForPing();
    expect(urlSet()).toEqual(new Set(['https://test.example/blog/hello']));
  });

  it('POST of a draft does not ping', async () => {
    await POST(authedRequest('POST', { title: 'Draft', slug: 'draft-a', content: [], contentHTML: '', status: 'draft' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('PUT that newly publishes a draft pings its slug', async () => {
    const id = await createSetupPost({ title: 'Newly published', slug: 'newly-published', content: [], contentHTML: '', status: 'draft' });

    await PUT(authedRequest('PUT', { status: 'published' }, `?id=${id}`));
    await waitForPing();
    expect(urlSet()).toEqual(new Set(['https://test.example/blog/newly-published']));
  });

  it('PUT that renames a published post pings both the old and new slug', async () => {
    const id = await createSetupPost({ title: 'Rename me', slug: 'rename-before', content: [], contentHTML: '', status: 'published' });

    await PUT(authedRequest('PUT', { slug: 'rename-after' }, `?id=${id}`));
    await waitForPing();
    expect(urlSet()).toEqual(
      new Set(['https://test.example/blog/rename-before', 'https://test.example/blog/rename-after'])
    );
  });

  it('PUT that unpublishes a published post pings its slug', async () => {
    const id = await createSetupPost({ title: 'Unpublish me', slug: 'unpublish-me', content: [], contentHTML: '', status: 'published' });

    await PUT(authedRequest('PUT', { status: 'draft' }, `?id=${id}`));
    await waitForPing();
    expect(urlSet()).toEqual(new Set(['https://test.example/blog/unpublish-me']));
  });

  it('PUT that changes an unrelated field on a published post does not ping', async () => {
    const id = await createSetupPost({ title: 'Untouched', slug: 'untouched', content: [], contentHTML: '', status: 'published' });

    await PUT(authedRequest('PUT', { excerpt: 'A new excerpt' }, `?id=${id}`));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('DELETE of a published post pings its slug', async () => {
    const id = await createSetupPost({ title: 'Delete me', slug: 'delete-me', content: [], contentHTML: '', status: 'published' });

    const res = await DELETE(authedRequest('DELETE', undefined, `?id=${id}`));
    expect(res.status).toBe(200);
    await waitForPing();
    expect(urlSet()).toEqual(new Set(['https://test.example/blog/delete-me']));
  });

  it('DELETE of a draft does not ping', async () => {
    const id = await createSetupPost({ title: 'Draft delete', slug: 'draft-delete', content: [], contentHTML: '', status: 'draft' });

    await DELETE(authedRequest('DELETE', undefined, `?id=${id}`));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
