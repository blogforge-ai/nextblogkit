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

  it('a draft slug change creates nothing', async () => {
    const created = await postPost(authedRequest('POST', { title: 'Draft', slug: 'd-before', content: [], contentHTML: '', status: 'draft' }));
    const { data } = await created.json();
    await putPost(authedRequest('PUT', { slug: 'd-after' }, `?id=${data._id}`));
    expect(await (await getCollection('nbk_redirects')).findOne({ from: '/blog/d-before' })).toBeNull();
  });
});
