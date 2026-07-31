import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { requireAuth, requireSameOrigin, parseCookieHeader } from '../../src/api/middleware';
import { createUser, updateUser } from '../../src/lib/users';
import { createSession, SESSION_COOKIE_NAME } from '../../src/lib/sessions';
import { getCollection, createApiToken } from '../../src/lib/db';
import { resetEnvCache } from '../../src/lib/config';

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

const withCookie = (token: string, method = 'GET', origin?: string) =>
  new Request('https://site.test/api/blog/posts', {
    method,
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${token}`,
      ...(origin ? { origin } : {}),
    },
  });

beforeEach(async () => {
  await (await getCollection('nbk_users')).deleteMany({});
  await (await getCollection('nbk_sessions')).deleteMany({});
});

async function signedInUser(role: 'admin' | 'editor' | 'author' = 'editor') {
  const user = await createUser({ email: `${role}@example.com`, name: 'A Person', role, password: 'a-long-enough-password' });
  const { token } = await createSession(String(user._id));
  return { user, token };
}

describe('requireAuth resolves a session cookie', () => {
  it('returns a user principal carrying identity and role', async () => {
    const { user, token } = await signedInUser('editor');
    const auth = await requireAuth(withCookie(token));
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(auth.principal).toMatchObject({ kind: 'user', id: String(user._id), email: 'editor@example.com', role: 'editor' });
  });

  it('refuses a session whose user was deactivated — revocation is the point', async () => {
    const { user, token } = await signedInUser();
    await updateUser(String(user._id), { active: false });
    expect((await requireAuth(withCookie(token))).ok).toBe(false);
  });

  it('refuses an unknown cookie', async () => {
    expect((await requireAuth(withCookie('f'.repeat(64)))).ok).toBe(false);
  });

  it('the master key still wins when both are present', async () => {
    const { token } = await signedInUser();
    const req = new Request('https://site.test/api/blog/posts', {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}`, authorization: `Bearer ${API_KEY}` },
    });
    const auth = await requireAuth(req);
    expect(auth.ok && auth.principal.kind).toBe('master');
  });

  it('an API token still resolves exactly as before', async () => {
    const { plainToken } = await createApiToken('CI', 'editor');
    const auth = await requireAuth(new Request('https://site.test/api/blog/posts', {
      headers: { authorization: `Bearer ${plainToken}` },
    }));
    expect(auth.ok && auth.principal.kind).toBe('token');
  });
});

describe('requireSameOrigin', () => {
  const userPrincipal = { kind: 'user' as const, id: 'u', email: 'e@x.com', name: 'n', role: 'admin' as const };
  const tokenPrincipal = { kind: 'token' as const, id: 't', name: 'CI', role: 'admin' as const };

  it('allows a same-origin cookie mutation', () => {
    const req = new Request('https://site.test/api/blog/posts', { method: 'POST', headers: { origin: 'https://site.test' } });
    expect(requireSameOrigin(req, userPrincipal)).toBeNull();
  });

  it('refuses a cross-origin cookie mutation with a named code', async () => {
    const req = new Request('https://site.test/api/blog/posts', { method: 'POST', headers: { origin: 'https://evil.test' } });
    const res = requireSameOrigin(req, userPrincipal);
    expect(res?.status).toBe(403);
    expect((await res!.json()).error.code).toBe('CSRF_ORIGIN_MISMATCH');
  });

  it('refuses a cookie mutation with no Origin at all', () => {
    const req = new Request('https://site.test/api/blog/posts', { method: 'POST' });
    expect(requireSameOrigin(req, userPrincipal)?.status).toBe(403);
  });

  it('exempts Bearer principals — a CI pipeline carries no ambient credential', () => {
    const req = new Request('https://site.test/api/blog/posts', { method: 'POST', headers: { origin: 'https://evil.test' } });
    expect(requireSameOrigin(req, tokenPrincipal)).toBeNull();
  });

  it('ignores safe methods', () => {
    const req = new Request('https://site.test/api/blog/posts', { headers: { origin: 'https://evil.test' } });
    expect(requireSameOrigin(req, userPrincipal)).toBeNull();
  });

  /**
   * Fix wave, Item 1 — behind a TLS-terminating reverse proxy (nginx/Caddy
   * in front of a self-hosted Next.js server), `request.url` reflects what
   * the proxy connected to the app with (`http://host`), not what the
   * browser actually sent `Origin` for (`https://host`). Without a second
   * candidate origin, every cookie-authenticated mutation behind such a
   * proxy — including `POST /auth/login` — would 403 with
   * CSRF_ORIGIN_MISMATCH no matter who asked. `BLOGPANEL_SITE_URL` is the
   * accepted second candidate, since it is already the canonical "what
   * origin is this site served on" value (`sessionCookie()`'s `Secure` flag
   * in `auth.ts` derives from the very same variable).
   */
  describe('BLOGPANEL_SITE_URL as a second accepted origin (proxy TLS termination)', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      resetEnvCache();
    });

    it('allows an https Origin when the request URL is http but BLOGPANEL_SITE_URL matches', () => {
      vi.stubEnv('BLOGPANEL_SITE_URL', 'https://site.test');
      resetEnvCache();
      const req = new Request('http://site.test/api/blog/posts', {
        method: 'POST',
        headers: { origin: 'https://site.test' },
      });
      expect(requireSameOrigin(req, userPrincipal)).toBeNull();
    });

    it('still refuses an unrelated foreign Origin even with BLOGPANEL_SITE_URL set', () => {
      vi.stubEnv('BLOGPANEL_SITE_URL', 'https://site.test');
      resetEnvCache();
      const req = new Request('http://site.test/api/blog/posts', {
        method: 'POST',
        headers: { origin: 'https://evil.test' },
      });
      const res = requireSameOrigin(req, userPrincipal);
      expect(res?.status).toBe(403);
    });

    it('behaves exactly as before when BLOGPANEL_SITE_URL is unset', () => {
      vi.stubEnv('BLOGPANEL_SITE_URL', '');
      resetEnvCache();
      const req = new Request('http://site.test/api/blog/posts', {
        method: 'POST',
        headers: { origin: 'https://site.test' },
      });
      const res = requireSameOrigin(req, userPrincipal);
      expect(res?.status).toBe(403);
    });
  });
});

/**
 * There is no cookie-parsing dependency in this repo (and Task 3 is not
 * allowed to add one), so `requireAuth`'s session branch reads the raw
 * `Cookie` header itself through `parseCookieHeader`. Exercised directly
 * here — rather than only indirectly through a session round-trip above —
 * because the failure modes worth pinning (a decoy cookie sharing a prefix,
 * a value that itself contains `=`, irregular whitespace, no header at all)
 * are about the parser, not about sessions.
 */
describe('parseCookieHeader', () => {
  it('reads the named cookie among several', () => {
    expect(parseCookieHeader('a=1; nbk_session=abc123; b=2', 'nbk_session')).toBe('abc123');
  });

  it('tolerates missing/irregular whitespace after semicolons', () => {
    expect(parseCookieHeader('a=1;nbk_session=abc123;   b=2', 'nbk_session')).toBe('abc123');
    expect(parseCookieHeader('a=1;    nbk_session=abc123', 'nbk_session')).toBe('abc123');
  });

  it('keeps everything after the first "=" — a value may itself contain "="', () => {
    expect(parseCookieHeader('nbk_session=abc=def=ghi', 'nbk_session')).toBe('abc=def=ghi');
  });

  it('does not match a cookie whose name merely shares a prefix', () => {
    expect(parseCookieHeader('nbk_session_extra=decoy; nbk_session=real', 'nbk_session')).toBe('real');
  });

  it('returns null when the header is missing entirely', () => {
    expect(parseCookieHeader(null, 'nbk_session')).toBeNull();
  });

  it('returns null when the header is present but the name is absent', () => {
    expect(parseCookieHeader('a=1; b=2', 'nbk_session')).toBeNull();
  });

  it('returns null for an empty header', () => {
    expect(parseCookieHeader('', 'nbk_session')).toBeNull();
  });
});
