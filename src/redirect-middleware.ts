import { NextResponse, type NextRequest } from 'next/server';

/**
 * Edge-safe by construction: this file imports only next/server. The MongoDB
 * driver cannot run in the Edge runtime, so redirect data arrives via the
 * public manifest route (GET {apiPath}/redirects) and is cached in module
 * scope per instance. Slug-change redirects inside the blog are also handled
 * (cheaper, DB-direct) by the scaffolded [slug] page; this middleware is what
 * makes manual redirects work on paths outside the blog.
 */
interface ManifestEntry { from: string; to: string; statusCode: number }

interface Cache { map: Map<string, ManifestEntry>; etag: string | null; fetchedAt: number }

export function createBlogRedirectMiddleware(opts: { apiPath: string; ttlMs?: number }) {
  const ttl = opts.ttlMs ?? 60_000;
  let cache: Cache | null = null;

  async function refresh(origin: string): Promise<void> {
    const now = Date.now();
    if (cache && now - cache.fetchedAt < ttl) return;
    try {
      const headers: Record<string, string> = {};
      if (cache?.etag) headers['If-None-Match'] = cache.etag;
      const res = await fetch(`${origin}${opts.apiPath}/redirects`, { headers });
      if (res.status === 304 && cache) { cache.fetchedAt = now; return; }
      if (!res.ok) { if (cache) cache.fetchedAt = now; return; } // fail open, retry after ttl
      const body = (await res.json()) as { redirects: ManifestEntry[] };
      cache = {
        map: new Map(body.redirects.map((r) => [r.from, r])),
        etag: res.headers.get('ETag'),
        fetchedAt: now,
      };
    } catch {
      // Fail open: a redirect layer that can take the site down is worse
      // than one that briefly misses. Keep any stale map we have.
      if (cache) cache.fetchedAt = now;
      else cache = { map: new Map(), etag: null, fetchedAt: now };
    }
  }

  return async function blogRedirectMiddleware(request: NextRequest): Promise<NextResponse | undefined> {
    const path = request.nextUrl.pathname.replace(/\/+$/, '') || '/';
    if (path.startsWith(opts.apiPath)) return undefined; // never recurse into the manifest
    await refresh(request.nextUrl.origin);
    const hit = cache?.map.get(path);
    if (!hit) return undefined;
    const target = /^https?:\/\//i.test(hit.to) ? hit.to : new URL(hit.to, request.url).toString();
    return NextResponse.redirect(target, hit.statusCode === 302 ? 302 : 301);
  };
}
