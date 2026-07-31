import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Collection } from 'mongodb';
import { POST, GET } from '../../src/api/auth';
import { createUser, updateUser } from '../../src/lib/users';
import { getCollection } from '../../src/lib/db';
import { SESSION_COOKIE_NAME, resolveSession } from '../../src/lib/sessions';
import { resetEnvCache } from '../../src/lib/config';

const ctx = (action: string) => ({ params: Promise.resolve({ action }) });
const post = (action: string, body: unknown, cookie?: string) =>
  POST(new Request(`https://site.test/api/blog/auth/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://site.test', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  }), ctx(action));

beforeEach(async () => {
  await (await getCollection('nbk_users')).deleteMany({});
  await (await getCollection('nbk_sessions')).deleteMany({});
  await createUser({ email: 'priya@example.com', name: 'Priya', role: 'editor', password: 'a-long-enough-password' });
});

const cookieFrom = (res: Response) => res.headers.get('set-cookie') || '';

describe('POST /auth/login', () => {
  it('sets an HttpOnly SameSite=Lax session cookie on success', async () => {
    const res = await post('login', { email: 'priya@example.com', password: 'a-long-enough-password' });
    expect(res.status).toBe(200);
    const cookie = cookieFrom(res);
    expect(cookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    const token = cookie.split(`${SESSION_COOKIE_NAME}=`)[1].split(';')[0];
    expect(await resolveSession(token)).not.toBeNull();
  });

  it('is case-insensitive on email and records lastLoginAt', async () => {
    const res = await post('login', { email: 'PRIYA@Example.com', password: 'a-long-enough-password' });
    expect(res.status).toBe(200);
    const row = await (await getCollection('nbk_users')).findOne({ email: 'priya@example.com' });
    expect(row!.lastLoginAt).toBeInstanceOf(Date);
  });

  it('fails identically for a wrong password, an unknown email, and a deactivated user', async () => {
    const wrong = await post('login', { email: 'priya@example.com', password: 'wrong-but-long-enough' });
    const unknown = await post('login', { email: 'nobody@example.com', password: 'wrong-but-long-enough' });
    const user = await (await getCollection('nbk_users')).findOne({ email: 'priya@example.com' });
    await updateUser(String(user!._id), { active: false });
    const inactive = await post('login', { email: 'priya@example.com', password: 'a-long-enough-password' });

    const bodies = await Promise.all([wrong.json(), unknown.json(), inactive.json()]);
    expect([wrong.status, unknown.status, inactive.status]).toEqual([401, 401, 401]);
    expect(bodies[0]).toEqual(bodies[1]);
    expect(bodies[1]).toEqual(bodies[2]);
    expect(cookieFrom(wrong)).not.toContain(`${SESSION_COOKIE_NAME}=`);
  });

  /**
   * Fix wave, Item 3 — `touchLastLogin` (`src/lib/users.ts`) runs after the
   * session has already been created. Before the fix, an unwrapped
   * `updateOne` there meant a transient write failure rejected out into this
   * route and 500'd an otherwise-successful login, orphaning the session row
   * already committed. `Collection.prototype.updateOne` is stubbed at the
   * driver-class level (see the identical note in `tests/lib/sessions.test.ts`)
   * so the very next `updateOne` call — `touchLastLogin`'s — rejects.
   */
  it('still succeeds when the lastLoginAt write fails', async () => {
    const updateSpy = vi
      .spyOn(Collection.prototype, 'updateOne')
      .mockRejectedValueOnce(new Error('transient write failure'));

    let res: Response;
    try {
      res = await post('login', { email: 'priya@example.com', password: 'a-long-enough-password' });
    } finally {
      updateSpy.mockRestore();
    }

    expect(res.status).toBe(200);
    const cookie = cookieFrom(res);
    expect(cookie).toContain(`${SESSION_COOKIE_NAME}=`);
    const token = cookie.split(`${SESSION_COOKIE_NAME}=`)[1].split(';')[0];
    expect(await resolveSession(token)).not.toBeNull();
  });
});

describe('GET /auth/me', () => {
  it('returns the signed-in user without secrets, or 401', async () => {
    const login = await post('login', { email: 'priya@example.com', password: 'a-long-enough-password' });
    const cookie = cookieFrom(login).split(';')[0];
    const me = await GET(new Request('https://site.test/api/blog/auth/me', { headers: { cookie } }), ctx('me'));
    const body = await me.json();
    expect(me.status).toBe(200);
    expect(body.data.email).toBe('priya@example.com');
    expect(JSON.stringify(body)).not.toContain('passwordHash');

    const anon = await GET(new Request('https://site.test/api/blog/auth/me'), ctx('me'));
    expect(anon.status).toBe(401);
  });
});

describe('POST /auth/logout', () => {
  it('kills the session and clears the cookie', async () => {
    const login = await post('login', { email: 'priya@example.com', password: 'a-long-enough-password' });
    const cookie = cookieFrom(login).split(';')[0];
    const token = cookie.split('=')[1];
    const res = await post('logout', {}, cookie);
    expect(res.status).toBe(200);
    expect(await resolveSession(token)).toBeNull();
    expect(cookieFrom(res)).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
  });
});

describe('POST /auth/change-password', () => {
  it('requires the current password, rotates it, and keeps only this session', async () => {
    const first = await post('login', { email: 'priya@example.com', password: 'a-long-enough-password' });
    const second = await post('login', { email: 'priya@example.com', password: 'a-long-enough-password' });
    const cookie = cookieFrom(first).split(';')[0];
    const otherToken = cookieFrom(second).split(`${SESSION_COOKIE_NAME}=`)[1].split(';')[0];

    const wrong = await post('change-password', { currentPassword: 'not-the-password', newPassword: 'a-brand-new-password' }, cookie);
    expect(wrong.status).toBe(400);

    const ok = await post('change-password', { currentPassword: 'a-long-enough-password', newPassword: 'a-brand-new-password' }, cookie);
    expect(ok.status).toBe(200);
    expect(await resolveSession(otherToken)).toBeNull();
    expect(await resolveSession(cookie.split('=')[1])).not.toBeNull();
    expect((await post('login', { email: 'priya@example.com', password: 'a-brand-new-password' })).status).toBe(200);
  });

  it('refuses a new password under the minimum length', async () => {
    const login = await post('login', { email: 'priya@example.com', password: 'a-long-enough-password' });
    const cookie = cookieFrom(login).split(';')[0];
    const res = await post('change-password', { currentPassword: 'a-long-enough-password', newPassword: 'short' }, cookie);
    expect(res.status).toBe(400);
  });
});

/**
 * `tests/api/enforcement.test.ts`'s static scan cannot see these calls — they
 * live in `login`/`logout`/`changePassword`, functions the exported
 * `POST` merely dispatches to, not inline in `POST`'s own source slice — so
 * `auth.ts` is exempted there (see the comment on `PUBLIC_ROUTES` in that
 * file). This is the direct behavioural proof in its place: every mutating
 * action here actually refuses a cross-origin request end-to-end, the same
 * guarantee `csrf-wiring.test.ts` proves for the six pre-existing routes.
 */
describe('requireSameOrigin is wired into every auth mutation', () => {
  const crossOrigin = (action: string, body: unknown, cookie?: string) =>
    POST(new Request(`https://site.test/api/blog/auth/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.test', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    }), ctx(action));

  it('refuses a cross-origin login — "login CSRF" cannot plant an attacker session in the victim\'s browser', async () => {
    const res = await crossOrigin('login', { email: 'priya@example.com', password: 'a-long-enough-password' });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('CSRF_ORIGIN_MISMATCH');
    expect(cookieFrom(res)).not.toContain(`${SESSION_COOKIE_NAME}=`);
  });

  it('refuses a cross-origin logout', async () => {
    const login = await post('login', { email: 'priya@example.com', password: 'a-long-enough-password' });
    const cookie = cookieFrom(login).split(';')[0];
    const token = cookie.split('=')[1];
    const res = await crossOrigin('logout', {}, cookie);
    expect(res.status).toBe(403);
    // The session must still be alive — a refused request must not have the
    // side effect it was refused for.
    expect(await resolveSession(token)).not.toBeNull();
  });

  it('refuses a cross-origin change-password', async () => {
    const login = await post('login', { email: 'priya@example.com', password: 'a-long-enough-password' });
    const cookie = cookieFrom(login).split(';')[0];
    const res = await crossOrigin('change-password', { currentPassword: 'a-long-enough-password', newPassword: 'a-brand-new-password' }, cookie);
    expect(res.status).toBe(403);
    // The old password must still work — the refused request must not have
    // rotated it.
    expect((await post('login', { email: 'priya@example.com', password: 'a-long-enough-password' })).status).toBe(200);
  });
});

/**
 * Fix wave, Item 1 — behind a TLS-terminating reverse proxy (nginx/Caddy in
 * front of a self-hosted Next.js server, a very common deployment),
 * `request.url` is `http://host` while the browser's `Origin` header is
 * `https://host`. Before this fix that mismatch 403'd EVERY
 * cookie-authenticated mutation, including this one — password login was
 * dead on arrival behind such a proxy, and the still-working API-key path
 * masked the diagnosis. `BLOGPANEL_SITE_URL`, when set to the public origin,
 * is now also accepted.
 */
describe('POST /auth/login behind a TLS-terminating reverse proxy', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it('succeeds when the request URL is http but Origin and BLOGPANEL_SITE_URL are both https', async () => {
    vi.stubEnv('BLOGPANEL_SITE_URL', 'https://site.test');
    resetEnvCache();
    const res = await POST(new Request('http://site.test/api/blog/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://site.test' },
      body: JSON.stringify({ email: 'priya@example.com', password: 'a-long-enough-password' }),
    }), ctx('login'));
    expect(res.status).toBe(200);
    expect(cookieFrom(res)).toContain(`${SESSION_COOKIE_NAME}=`);
  });

  it('still refuses an unrelated foreign Origin even with BLOGPANEL_SITE_URL set', async () => {
    vi.stubEnv('BLOGPANEL_SITE_URL', 'https://site.test');
    resetEnvCache();
    const res = await POST(new Request('http://site.test/api/blog/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.test' },
      body: JSON.stringify({ email: 'priya@example.com', password: 'a-long-enough-password' }),
    }), ctx('login'));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('CSRF_ORIGIN_MISMATCH');
  });
});
