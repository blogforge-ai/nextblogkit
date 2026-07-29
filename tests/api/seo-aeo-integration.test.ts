import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET as llmsGET } from '../../src/api/llms-txt';
import { POST as postPost, PUT as putPost } from '../../src/api/posts';
import { resolveRedirect } from '../../src/lib/redirects';
import { getCollection } from '../../src/lib/db';
import { resetEnvCache } from '../../src/lib/config';

/**
 * The one integration walk spec §10 asks for: publish a post through the real
 * `posts` API handlers, watch it surface in the real llms.txt handler, change
 * its slug and confirm the real redirect lib resolves the old URL while
 * IndexNow (its real trigger wiring, `fetch` stubbed) pings both URLs, then
 * unpublish it and confirm it is gone from llms.txt again.
 *
 * Every piece under test here already has its own focused unit/integration
 * coverage — `tests/api/redirects.test.ts` for the auto-redirect and hygiene
 * rules, `tests/api/indexnow-triggers.test.ts` for each ping trigger in
 * isolation, `tests/lib/llms.test.ts` for the llms.txt generator itself. This
 * test's job is different: it is the one place that proves those pieces
 * still agree with each other end to end, through the actual route handlers
 * a deployed app calls, not through the library functions underneath them.
 */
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

// Same setup `tests/api/indexnow-triggers.test.ts` uses: pingForSlugs resolves
// BLOGPANEL_SITE_URL and settings itself, both stubbed here so the trigger
// points inside posts.ts actually reach `fetch`.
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
  await (await getCollection('nbk_redirects')).deleteMany({});
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

/** Flattens every ping's `urlList` across every `fetch` call so far. */
function pingedUrls(): string[] {
  return fetchMock.mock.calls.flatMap(([, init]) => {
    const body = JSON.parse((init as RequestInit).body as string);
    return body.urlList as string[];
  });
}

describe('SEO/AEO integration walk', () => {
  it('publish → llms.txt → slug change → redirect + pings → unpublish → gone', async () => {
    // 1. Publish
    const created = await postPost(
      authedRequest('POST', {
        title: 'Walk',
        slug: 'walk-v1',
        content: [],
        contentHTML: '',
        status: 'published',
      })
    );
    expect(created.status).toBe(201);
    const { data } = await created.json();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(pingedUrls()).toEqual(['https://test.example/blog/walk-v1']);

    // 2. Appears in llms.txt
    let llms = await (await llmsGET()).text();
    expect(llms).toContain('walk-v1');

    // 3. Slug change on the published post → old URL now resolves a
    // redirect, and both the old and new URL are pinged.
    fetchMock.mockClear();
    await putPost(authedRequest('PUT', { slug: 'walk-v2' }, `?id=${data._id}`));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const redirect = await resolveRedirect('/blog/walk-v1');
    expect(redirect?.to).toBe('/blog/walk-v2');

    const pinged = pingedUrls();
    expect(pinged.some((u) => u.endsWith('/blog/walk-v1'))).toBe(true);
    expect(pinged.some((u) => u.endsWith('/blog/walk-v2'))).toBe(true);

    // llms.txt has already moved on to the new slug.
    llms = await (await llmsGET()).text();
    expect(llms).toContain('walk-v2');
    expect(llms).not.toContain('walk-v1');

    // 4. Unpublish (archive) → gone from llms.txt, and the removal is pinged
    // too, so a search engine that already indexed it re-crawls and finds
    // the 404/redirect rather than stale content.
    fetchMock.mockClear();
    await putPost(authedRequest('PUT', { status: 'archived' }, `?id=${data._id}`));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(pingedUrls()).toEqual(['https://test.example/blog/walk-v2']);

    llms = await (await llmsGET()).text();
    expect(llms).not.toContain('walk-v2');
  });
});
