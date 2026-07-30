import { describe, it, expect, beforeEach } from 'vitest';
import { GET, POST, DELETE } from '../../src/api/redirects';
import { PUT as putPost, POST as postPost } from '../../src/api/posts';
import { getCollection, createApiToken } from '../../src/lib/db';

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

function authedRequest(method: string, body?: unknown, search = '', token = API_KEY): Request {
  const headers = new Headers({ 'content-type': 'application/json' });
  headers.set('authorization', `Bearer ${token}`);
  return new Request(`http://test/api/blog/redirects${search}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

beforeEach(async () => {
  await (await getCollection('nbk_redirects')).deleteMany({});
});

describe('redirects API', () => {
  it('POST creates a manual redirect and audits it', async () => {
    const res = await POST(authedRequest('POST', { from: '/old-page', to: '/new-page' }));
    expect(res.status).toBe(200);
    const audit = await (await getCollection('nbk_audit')).findOne({ action: 'redirects:write' });
    expect(audit).toBeTruthy();
  });

  it('POST surfaces hygiene refusals as 400 with the code', async () => {
    const res = await POST(authedRequest('POST', { from: '/a', to: '/a' }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('SELF_REDIRECT');
  });

  it('POST is refused for an author token', async () => {
    const { plainToken } = await createApiToken('An Author', 'author');
    const res = await POST(authedRequest('POST', { from: '/x', to: '/y' }, '', plainToken));
    expect(res.status).toBe(403);
  });

  it('GET is public and carries an ETag; If-None-Match returns 304', async () => {
    await POST(authedRequest('POST', { from: '/old-page', to: '/new-page' }));
    const first = await GET(new Request('http://test/api/blog/redirects'));
    expect(first.status).toBe(200);
    const etag = first.headers.get('ETag');
    expect(etag).toBeTruthy();
    const second = await GET(new Request('http://test/api/blog/redirects', { headers: { 'If-None-Match': etag! } }));
    expect(second.status).toBe(304);
  });

  it('GET returns the full record set once authenticated, for the admin panel (Task 12)', async () => {
    await POST(authedRequest('POST', { from: '/old-page', to: '/new-page' }));
    const res = await GET(authedRequest('GET'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(1);
    const [redirect] = body.data;
    expect(redirect.from).toBe('/old-page');
    expect(redirect.to).toBe('/new-page');
    expect(redirect.source).toBe('manual');
    expect(redirect.createdBy).toBeTruthy();
    expect(redirect._id).toBeTruthy();
    expect(redirect.createdAt).toBeTruthy();
  });

  it('the authed full-record GET is never cached; the public manifest keeps its 60s cache', async () => {
    await POST(authedRequest('POST', { from: '/old-page', to: '/new-page' }));

    const authed = await GET(authedRequest('GET'));
    expect(authed.headers.get('Cache-Control')).toBe('no-store');

    const publicRes = await GET(new Request('http://test/api/blog/redirects'));
    expect(publicRes.headers.get('Cache-Control')).toBe('public, max-age=60, s-maxage=60');
  });

  it('GET refuses an invalid Bearer key rather than silently degrading to the public manifest', async () => {
    const res = await GET(authedRequest('GET', undefined, '', 'not-a-real-key'));
    expect(res.status).toBe(403);
  });

  it('changing a published post slug auto-creates a labeled redirect', async () => {
    const created = await postPost(authedRequest('POST', { title: 'Move me', slug: 'before', content: [], contentHTML: '', status: 'published' }));
    const { data } = await created.json();
    await putPost(authedRequest('PUT', { slug: 'after' }, `?id=${data._id}`));
    const redirect = await (await getCollection('nbk_redirects')).findOne({ from: '/blog/before' });
    expect(redirect?.to).toBe('/blog/after');
    expect(redirect?.source).toBe('slug-change');
  });

  it('changing a published post slug audits the auto-created redirect, with attribution', async () => {
    const created = await postPost(authedRequest('POST', { title: 'Move me too', slug: 'before-2', content: [], contentHTML: '', status: 'published' }));
    const { data } = await created.json();
    await putPost(authedRequest('PUT', { slug: 'after-2' }, `?id=${data._id}`));

    const redirect = await (await getCollection('nbk_redirects')).findOne({ from: '/blog/before-2' });
    const audit = await (await getCollection('nbk_audit')).findOne({
      action: 'redirects:write',
      'resource.id': String(redirect!._id),
    });
    expect(audit).toBeTruthy();
    expect(audit!.resource.type).toBe('redirect');
    expect(audit!.summary).toContain('before-2');
    expect(audit!.summary).toContain('after-2');
    expect(audit!.principal).toBeTruthy();
  });

  it('publishing a draft reclaims its URL from a redirect created while it was a draft', async () => {
    // The no-shadow rule only runs at redirect-creation time, so this ordering
    // slipped past it: while the post is a draft its URL is fair game, and the
    // redirect is accepted. Publishing at that path must take the URL back, or
    // the middleware 301s every visitor away from live content.
    const created = await postPost(authedRequest('POST', { title: 'Scheduled', slug: 'reclaim-on-publish', content: [], contentHTML: '', status: 'draft' }));
    const { data } = await created.json();

    const placed = await POST(authedRequest('POST', { from: '/blog/reclaim-on-publish', to: '/blog/somewhere-else' }));
    expect(placed.status).toBe(200);

    await putPost(authedRequest('PUT', { status: 'published' }, `?id=${data._id}`));

    expect(await (await getCollection('nbk_redirects')).findOne({ from: '/blog/reclaim-on-publish' })).toBeNull();
  });

  it('creating a post as published reclaims a URL a redirect already occupied', async () => {
    const placed = await POST(authedRequest('POST', { from: '/blog/born-published', to: '/blog/somewhere-else' }));
    expect(placed.status).toBe(200);

    const created = await postPost(authedRequest('POST', { title: 'Born published', slug: 'born-published', content: [], contentHTML: '', status: 'published' }));
    expect(created.status).toBe(201);

    expect(await (await getCollection('nbk_redirects')).findOne({ from: '/blog/born-published' })).toBeNull();
  });

  it('renaming a published post onto a path another post’s rename left behind reclaims it', async () => {
    const col = await getCollection('nbk_redirects');

    // P is published at /blog/contested, then moves away — leaving
    // /blog/contested → /blog/p-moved behind, which is correct while nothing
    // lives at /blog/contested.
    const p = await postPost(authedRequest('POST', { title: 'Post P', slug: 'contested', content: [], contentHTML: '', status: 'published' }));
    const { data: pDoc } = await p.json();
    await putPost(authedRequest('PUT', { slug: 'p-moved' }, `?id=${pDoc._id}`));
    expect((await col.findOne({ from: '/blog/contested' }))?.to).toBe('/blog/p-moved');

    // Q then takes that URL while published.
    const q = await postPost(authedRequest('POST', { title: 'Post Q', slug: 'q-before', content: [], contentHTML: '', status: 'published' }));
    const { data: qDoc } = await q.json();
    const renamed = await putPost(authedRequest('PUT', { slug: 'contested' }, `?id=${qDoc._id}`));
    const { data: qRenamed } = await renamed.json();
    expect(qRenamed.slug).toBe('contested');

    // Q owns /blog/contested now: the stale redirect is gone, so Q is reachable…
    expect(await col.findOne({ from: '/blog/contested' })).toBeNull();
    // …and Q's own slug-change redirect points at Q's live URL, not onward
    // through the redirect that used to sit there.
    expect((await col.findOne({ from: '/blog/q-before' }))?.to).toBe('/blog/contested');
  });

  it('a draft slug change creates nothing', async () => {
    const created = await postPost(authedRequest('POST', { title: 'Draft', slug: 'd-before', content: [], contentHTML: '', status: 'draft' }));
    const { data } = await created.json();
    await putPost(authedRequest('PUT', { slug: 'd-after' }, `?id=${data._id}`));
    expect(await (await getCollection('nbk_redirects')).findOne({ from: '/blog/d-before' })).toBeNull();
  });
});
