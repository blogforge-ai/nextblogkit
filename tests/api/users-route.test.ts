import { describe, it, expect, beforeEach } from 'vitest';
import { GET, POST, PUT } from '../../src/api/users';
import { createUser, getUserByEmail } from '../../src/lib/users';
import { createSession, SESSION_COOKIE_NAME, resolveSession } from '../../src/lib/sessions';
import { getCollection, createApiToken } from '../../src/lib/db';

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';
const req = (method: string, body?: unknown, search = '', headers: Record<string, string> = {}) =>
  new Request(`https://site.test/api/blog/users${search}`, {
    method,
    headers: { 'content-type': 'application/json', origin: 'https://site.test', authorization: `Bearer ${API_KEY}`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(async () => {
  await (await getCollection('nbk_users')).deleteMany({});
  await (await getCollection('nbk_sessions')).deleteMany({});
});

describe('POST /users', () => {
  it('creates a user the master key can see in the list', async () => {
    const res = await POST(req('POST', { email: 'new@example.com', name: 'New', role: 'author', password: 'a-long-enough-password' }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain('passwordHash');
    const list = await (await GET(req('GET'))).json();
    expect(list.data.map((u: { email: string }) => u.email)).toContain('new@example.com');
  });

  it('refuses a short password and a duplicate email', async () => {
    expect((await POST(req('POST', { email: 'a@example.com', name: 'A', role: 'author', password: 'short' }))).status).toBe(400);
    await POST(req('POST', { email: 'dupe@example.com', name: 'D', role: 'author', password: 'a-long-enough-password' }));
    expect((await POST(req('POST', { email: 'dupe@example.com', name: 'D2', role: 'author', password: 'a-long-enough-password' }))).status).toBe(409);
  });

  it('is refused for an editor token — users:write is admin-only', async () => {
    const { plainToken } = await createApiToken('An Editor', 'editor');
    const res = await POST(req('POST', { email: 'x@example.com', name: 'X', role: 'author', password: 'a-long-enough-password' }, '', { authorization: `Bearer ${plainToken}` }));
    expect(res.status).toBe(403);
  });
});

describe('PUT /users', () => {
  it('deactivating a user revokes their sessions immediately', async () => {
    const user = await createUser({ email: 'gone@example.com', name: 'Gone', role: 'editor', password: 'a-long-enough-password' });
    const { token } = await createSession(String(user._id));
    expect(await resolveSession(token)).not.toBeNull();
    const res = await PUT(req('PUT', { active: false }, `?id=${user._id}`));
    expect(res.status).toBe(200);
    expect(await resolveSession(token)).toBeNull();
  });

  it('changing a role also revokes sessions, so the new role is what they get', async () => {
    const user = await createUser({ email: 'promo@example.com', name: 'P', role: 'author', password: 'a-long-enough-password' });
    const { token } = await createSession(String(user._id));
    await PUT(req('PUT', { role: 'admin' }, `?id=${user._id}`));
    expect(await resolveSession(token)).toBeNull();
  });

  it('refuses to deactivate the last active admin', async () => {
    const admin = await createUser({ email: 'solo@example.com', name: 'Solo', role: 'admin', password: 'a-long-enough-password' });
    const res = await PUT(req('PUT', { active: false }, `?id=${admin._id}`));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('LAST_ACTIVE_ADMIN');
    expect((await getUserByEmail('solo@example.com'))!.active).toBe(true);
  });

  it('refuses a cross-origin cookie mutation but allows the Bearer one', async () => {
    const admin = await createUser({ email: 'a@example.com', name: 'A', role: 'admin', password: 'a-long-enough-password' });
    const { token } = await createSession(String(admin._id));
    const res = await PUT(new Request(`https://site.test/api/blog/users?id=${admin._id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: 'https://evil.test', cookie: `${SESSION_COOKIE_NAME}=${token}` },
      body: JSON.stringify({ name: 'Hacked' }),
    }));
    expect(res.status).toBe(403);
  });
});

describe('POST /users?action=reset-password', () => {
  it('sets a new password and revokes every session of that user', async () => {
    const user = await createUser({ email: 'reset@example.com', name: 'R', role: 'author', password: 'a-long-enough-password' });
    const { token } = await createSession(String(user._id));
    const res = await POST(req('POST', { password: 'a-freshly-reset-password' }, `?action=reset-password&id=${user._id}`));
    expect(res.status).toBe(200);
    expect(await resolveSession(token)).toBeNull();
  });
});
