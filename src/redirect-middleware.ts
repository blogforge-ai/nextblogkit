import { NextResponse, type NextRequest } from 'next/server';

/**
 * Edge-safe by construction: this file imports only next/server. The MongoDB
 * driver cannot run in the Edge runtime, so redirect data arrives via the
 * public manifest route (GET {apiPath}/redirects) and is cached in module
 * scope per instance. It serves *every* entry in that manifest, blog paths
 * included; the scaffolded blog catch-all resolves blog slugs too (cheaper,
 * DB-direct), which is what covers them while this cache is cold or when no
 * middleware is installed at all.
 */
interface ManifestEntry { from: string; to: string; statusCode: number }

interface Cache { map: Map<string, ManifestEntry>; etag: string | null; fetchedAt: number }

/**
 * How long the manifest fetch is given before it is abandoned.
 *
 * Middleware runs in front of every matched request, so an unresponsive
 * manifest route (or a network that neither answers nor refuses) would hold
 * every one of them open for as long as the platform allows. Failing open after
 * two seconds costs at most one un-redirected request per instance per TTL;
 * having no bound at all costs the whole site.
 */
const FETCH_TIMEOUT_MS = 2000;

export function createBlogRedirectMiddleware(opts: { apiPath: string; ttlMs?: number }) {
  const ttl = opts.ttlMs ?? 60_000;
  let cache: Cache | null = null;
  /**
   * The refresh currently running, shared by every request that arrives while
   * it is in flight. The TTL check alone does not cover a cold start: nothing
   * has been fetched yet, so N concurrent requests each started their own
   * fetch of the same manifest and stampeded the route they were trying to be
   * cheap about. Cleared as soon as the refresh settles, so a failed one is
   * never held onto — the next request retries rather than joining a dead
   * promise.
   */
  let inFlight: Promise<void> | null = null;

  async function fetchManifest(origin: string): Promise<void> {
    const now = Date.now();
    try {
      const headers: Record<string, string> = {};
      if (cache?.etag) headers['If-None-Match'] = cache.etag;
      const res = await fetch(`${origin}${opts.apiPath}/redirects`, {
        headers,
        // AbortSignal is a global in the Edge runtime, so this keeps the
        // 'next/server'-only import rule above intact.
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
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
      // than one that briefly misses. Keep any stale map we have. This is
      // also where an abandoned (timed-out) fetch lands.
      if (cache) cache.fetchedAt = now;
      else cache = { map: new Map(), etag: null, fetchedAt: now };
    }
  }

  async function refresh(origin: string): Promise<void> {
    if (cache && Date.now() - cache.fetchedAt < ttl) return;
    if (inFlight) return inFlight;
    inFlight = fetchManifest(origin).finally(() => { inFlight = null; });
    return inFlight;
  }

  return async function blogRedirectMiddleware(request: NextRequest): Promise<NextResponse | undefined> {
    const path = request.nextUrl.pathname.replace(/\/+$/, '') || '/';
    // Exact match or a `/`-bounded prefix only — a bare `startsWith` let
    // `/api/blogging` match an `apiPath` of `/api/blog`, sending an unrelated
    // route through the manifest lookup below (harmlessly, since it would
    // simply miss, but on the wrong theory of why).
    if (path === opts.apiPath || path.startsWith(opts.apiPath + '/')) return undefined; // never recurse into the manifest
    await refresh(request.nextUrl.origin);
    const hit = cache?.map.get(path);
    if (!hit) return undefined;
    const target = /^https?:\/\//i.test(hit.to) ? hit.to : new URL(hit.to, request.url).toString();
    return NextResponse.redirect(target, hit.statusCode === 302 ? 302 : 301);
  };
}
