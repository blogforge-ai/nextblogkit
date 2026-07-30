/**
 * Fix round 1, Finding 2 — `requireSameOrigin` (Task 3, `src/api/middleware.ts`)
 * is only useful once every pre-existing mutating route actually calls it.
 * Task 3's own suite (`user-principal.test.ts`) only proves the helper is
 * *correct* in isolation; this file proves it is *wired in* to every route
 * that predates the session cookie becoming a valid credential at all —
 * posts, categories, media, settings, tokens, redirects — using a real
 * cookie-authenticated admin session against the real exported handlers, not
 * a mock. An admin session is used deliberately throughout: admin holds
 * every grant these routes check, so a 403 here can only be coming from the
 * CSRF gate, never from `requirePermission` refusing the role.
 *
 * `tests/api/enforcement.test.ts` adds the complementary static check (every
 * mutating handler's source calls `requireSameOrigin`), which also catches a
 * future route that forgets to. This file is the behavioural proof: the call
 * that's present actually refuses the request end-to-end.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { getCollection } from '../../src/lib/db';
import { createUser } from '../../src/lib/users';
import { createSession, SESSION_COOKIE_NAME } from '../../src/lib/sessions';
import * as postsApi from '../../src/api/posts';
import * as categoriesApi from '../../src/api/categories';
import * as mediaApi from '../../src/api/media';
import * as settingsApi from '../../src/api/settings';
import * as tokensApi from '../../src/api/tokens';
import * as redirectsApi from '../../src/api/redirects';

const EVIL_ORIGIN = 'https://evil.test';

beforeEach(async () => {
  await (await getCollection('nbk_users')).deleteMany({});
  await (await getCollection('nbk_sessions')).deleteMany({});
});

async function adminCookie(): Promise<string> {
  const user = await createUser({
    email: 'admin@example.com',
    name: 'Admin Person',
    role: 'admin',
    password: 'a-long-enough-password',
  });
  const { token } = await createSession(String(user._id));
  return `${SESSION_COOKIE_NAME}=${token}`;
}

function crossOriginRequest(url: string, method: string, cookie: string): Request {
  return new Request(url, {
    method,
    headers: { cookie, origin: EVIL_ORIGIN },
  });
}

/**
 * One row per mutating handler across the six pre-existing route files.
 * Every one of these is reachable by a cookie-carrying browser the instant
 * Task 4 ships login — `requireSameOrigin` has to refuse every one of them
 * for a cross-origin request, admin session or not.
 */
const HANDLERS: Array<{ label: string; method: string; url: string; handler: (req: Request) => Promise<Response> }> = [
  { label: 'posts.ts POST', method: 'POST', url: 'https://site.test/api/blog/posts', handler: postsApi.POST },
  { label: 'posts.ts PUT', method: 'PUT', url: 'https://site.test/api/blog/posts?id=x', handler: postsApi.PUT },
  { label: 'posts.ts DELETE', method: 'DELETE', url: 'https://site.test/api/blog/posts?id=x', handler: postsApi.DELETE },
  { label: 'categories.ts POST', method: 'POST', url: 'https://site.test/api/blog/categories', handler: categoriesApi.POST },
  { label: 'categories.ts PUT', method: 'PUT', url: 'https://site.test/api/blog/categories?id=x', handler: categoriesApi.PUT },
  { label: 'categories.ts DELETE', method: 'DELETE', url: 'https://site.test/api/blog/categories?id=x', handler: categoriesApi.DELETE },
  { label: 'media.ts POST', method: 'POST', url: 'https://site.test/api/blog/media', handler: mediaApi.POST },
  { label: 'media.ts DELETE', method: 'DELETE', url: 'https://site.test/api/blog/media?id=x', handler: mediaApi.DELETE },
  { label: 'settings.ts PUT', method: 'PUT', url: 'https://site.test/api/blog/settings', handler: settingsApi.PUT },
  { label: 'tokens.ts POST', method: 'POST', url: 'https://site.test/api/blog/tokens', handler: tokensApi.POST },
  { label: 'tokens.ts DELETE', method: 'DELETE', url: 'https://site.test/api/blog/tokens?id=x', handler: tokensApi.DELETE },
  { label: 'redirects.ts POST', method: 'POST', url: 'https://site.test/api/blog/redirects', handler: redirectsApi.POST },
  { label: 'redirects.ts DELETE', method: 'DELETE', url: 'https://site.test/api/blog/redirects?id=x', handler: redirectsApi.DELETE },
];

describe('requireSameOrigin is wired into every pre-existing mutating route', () => {
  it.each(HANDLERS)('$label refuses a cross-origin cookie-authenticated mutation', async ({ method, url, handler }) => {
    const cookie = await adminCookie();
    const res = await handler(crossOriginRequest(url, method, cookie));

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe('CSRF_ORIGIN_MISMATCH');
  });
});
