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

  it('abandons a hanging manifest fetch on a 2s timeout and passes the request through', async () => {
    // The signal is stubbed rather than waited out so the test does not sit
    // there for two seconds — but the fetch below never settles on its own, so
    // it can only complete if the middleware really passed the signal in.
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(((ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error(`stubbed timeout after ${ms}ms`)), 0);
      return controller.signal;
    }) as typeof AbortSignal.timeout);
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: { signal?: AbortSignal }) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          })
      )
    );

    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });

    expect(await mw(req('/old-page'))).toBeUndefined();
    expect(timeout).toHaveBeenCalledWith(2000);
  });

  it('single-flight: two concurrent cold requests share one manifest fetch', async () => {
    let release: (res: Response) => void = () => {};
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });

    // Both start before either can populate the cache — the cold-start
    // stampede the TTL check alone does not cover.
    const first = mw(req('/old-page'));
    const second = mw(req('/old-page'));
    release(new Response(JSON.stringify(manifest), { status: 200 }));

    const [a, b] = await Promise.all([first, second]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // And the request that joined the in-flight refresh still sees the map.
    expect(a?.status).toBe(301);
    expect(b?.status).toBe(301);
  });

  it('a settled refresh is not held onto: the next cold request after a failure refetches', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(new Response(JSON.stringify(manifest), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog', ttlMs: 0 });

    expect(await mw(req('/old-page'))).toBeUndefined();
    expect((await mw(req('/old-page')))?.status).toBe(301);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never redirects requests for the api path itself (no manifest recursion)', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });
    expect(await mw(req('/api/blog/redirects'))).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a sibling path that merely shares a prefix with apiPath is processed normally, while the api path itself is still skipped', async () => {
    // '/api/blogging'.startsWith('/api/blog') is true with no boundary check —
    // it must not be mistaken for the manifest route itself.
    const siblingManifest = { redirects: [{ from: '/api/blogging', to: '/new-blogging-page', statusCode: 301 }] };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(siblingManifest), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });

    const res = await mw(req('/api/blogging'));
    expect(res?.status).toBe(301);
    expect(res?.headers.get('location')).toBe('https://site.test/new-blogging-page');

    expect(await mw(req('/api/blog'))).toBeUndefined();
    expect(await mw(req('/api/blog/redirects'))).toBeUndefined();
  });
});
