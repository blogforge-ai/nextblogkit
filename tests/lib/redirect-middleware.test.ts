import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createBlogRedirectMiddleware } from '../../src/redirect-middleware';
import { NextRequest } from 'next/server';

const manifest = { redirects: [{ from: '/old-page', to: '/new-page', statusCode: 301 }] };

beforeEach(() => {
  vi.restoreAllMocks();
});

const req = (path: string) => new NextRequest(new URL(`https://site.test${path}`));

describe('createBlogRedirectMiddleware', () => {
  it('redirects a manifest hit with the stored status code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200, headers: { ETag: '"v1"' } })));
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });
    const res = await mw(req('/old-page'));
    expect(res?.status).toBe(301);
    expect(res?.headers.get('location')).toBe('https://site.test/new-page');
  });

  it('passes through on a miss', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 })));
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });
    expect(await mw(req('/not-redirected'))).toBeUndefined();
  });

  it('caches the manifest: two requests inside the TTL fetch once', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog', ttlMs: 60_000 });
    await mw(req('/old-page'));
    await mw(req('/old-page'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails open: a manifest fetch error means pass-through, not a broken site', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });
    expect(await mw(req('/old-page'))).toBeUndefined();
  });

  it('never redirects requests for the api path itself (no manifest recursion)', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });
    expect(await mw(req('/api/blog/redirects'))).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
