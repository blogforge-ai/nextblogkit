import { describe, it, expect, beforeAll } from 'vitest';
import { requireAuth } from '../../src/api/middleware';
import { createApiToken } from '../../src/lib/db';

function req(auth?: string): Request {
  return new Request('http://localhost/api/blog/posts', {
    headers: auth ? { authorization: auth } : {},
  });
}

describe('requireAuth', () => {
  it('resolves the master key to a master principal', async () => {
    const result = await requireAuth(req(`Bearer ${process.env.BLOGPANEL_API_KEY}`));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.principal).toEqual({ kind: 'master' });
  });

  it('resolves a database token to a named token principal', async () => {
    const { token, plainToken } = await createApiToken('Priya');
    const result = await requireAuth(req(`Bearer ${plainToken}`));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.principal.kind).toBe('token');
      if (result.principal.kind === 'token') {
        expect(result.principal.name).toBe('Priya');
        expect(result.principal.id).toBe(String(token._id));
      }
    }
  });

  it('rejects a missing header with 401', async () => {
    const result = await requireAuth(req());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
  });

  it('rejects an unknown token with 403', async () => {
    const result = await requireAuth(req('Bearer nbk_not-a-real-token'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
  });
});
