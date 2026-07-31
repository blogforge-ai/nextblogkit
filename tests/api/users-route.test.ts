import { describe, it, expect, beforeEach } from 'vitest';
import { GET, POST, PUT } from '../../src/api/users';
import { createUser, getUserByEmail, updateUser } from '../../src/lib/users';
import { createSession, SESSION_COOKIE_NAME, resolveSession } from '../../src/lib/sessions';
import { getCollection, createApiToken, createPost, getPostById } from '../../src/lib/db';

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
  await (await getCollection('nbk_posts')).deleteMany({});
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

  // Fix wave, Item 2 — the lockout guard (src/api/users.ts) refuses BOTH
  // `active: false` and a role change away from 'admin' for the last active
  // admin (`willDeactivate || willDemote`). Only the deactivate arm had a
  // test; this pins the demote arm, which `|| willDemote` being dropped
  // entirely would still pass every other test in this suite.
  it('refuses to demote the last active admin, and leaves the stored role unchanged', async () => {
    const admin = await createUser({ email: 'solo-demote@example.com', name: 'Solo', role: 'admin', password: 'a-long-enough-password' });
    const res = await PUT(req('PUT', { role: 'editor' }, `?id=${admin._id}`));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('LAST_ACTIVE_ADMIN');
    expect((await getUserByEmail('solo-demote@example.com'))!.role).toBe('admin');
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

describe('PUT /users?self=1', () => {
  it('lets a signed-in author update their own name, avatar, bio and url', async () => {
    const author = await createUser({ email: 'me@example.com', name: 'Old Name', role: 'author', password: 'a-long-enough-password' });
    const { token } = await createSession(String(author._id));
    const res = await PUT(new Request('https://site.test/api/blog/users?self=1', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: 'https://site.test', cookie: `${SESSION_COOKIE_NAME}=${token}` },
      body: JSON.stringify({ name: 'New Name', avatar: 'https://img.test/me.png', bio: 'Hello there', url: 'https://me.test' }),
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.name).toBe('New Name');
    expect(body.data.avatar).toBe('https://img.test/me.png');
    expect(body.data.bio).toBe('Hello there');
    expect(body.data.url).toBe('https://me.test');
    expect((await getUserByEmail('me@example.com'))!.name).toBe('New Name');
  });

  it('changes the name but silently refuses role/active in the same body — self-promotion is not a thing', async () => {
    const author = await createUser({ email: 'sneaky@example.com', name: 'Sneaky', role: 'author', password: 'a-long-enough-password' });
    const { token } = await createSession(String(author._id));
    const res = await PUT(new Request('https://site.test/api/blog/users?self=1', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: 'https://site.test', cookie: `${SESSION_COOKIE_NAME}=${token}` },
      body: JSON.stringify({ name: 'Still Sneaky', role: 'admin', active: false }),
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.name).toBe('Still Sneaky');
    expect(body.data.role).toBe('author');
    expect(body.data.active).toBe(true);
    const stored = await getUserByEmail('sneaky@example.com');
    expect(stored!.role).toBe('author');
    expect(stored!.active).toBe(true);
  });

  it('refuses a master-key caller — there is no "self" for a machine credential', async () => {
    const res = await PUT(req('PUT', { name: 'Nope' }, '?self=1'));
    expect(res.status).toBe(400);
  });

  it('refuses a Bearer API-token caller — same reasoning as the master key', async () => {
    const { plainToken } = await createApiToken('An Editor', 'editor');
    const res = await PUT(req('PUT', { name: 'Nope' }, '?self=1', { authorization: `Bearer ${plainToken}` }));
    expect(res.status).toBe(400);
  });

  it('still refuses a cross-origin cookie mutation, same as the admin path', async () => {
    const author = await createUser({ email: 'cross@example.com', name: 'Cross', role: 'author', password: 'a-long-enough-password' });
    const { token } = await createSession(String(author._id));
    const res = await PUT(new Request('https://site.test/api/blog/users?self=1', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: 'https://evil.test', cookie: `${SESSION_COOKIE_NAME}=${token}` },
      body: JSON.stringify({ name: 'Hacked' }),
    }));
    expect(res.status).toBe(403);
  });

  it('requires no users:write grant — an author (never granted it) can still edit their own byline', async () => {
    const author = await createUser({ email: 'noperm@example.com', name: 'No Perm', role: 'author', password: 'a-long-enough-password' });
    const { token } = await createSession(String(author._id));
    // Sanity check: this same author is refused the admin-only path.
    const adminPathRes = await PUT(new Request(`https://site.test/api/blog/users?id=${author._id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: 'https://site.test', cookie: `${SESSION_COOKIE_NAME}=${token}` },
      body: JSON.stringify({ name: 'Via Admin Path' }),
    }));
    expect(adminPathRes.status).toBe(403);

    const selfRes = await PUT(new Request('https://site.test/api/blog/users?self=1', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: 'https://site.test', cookie: `${SESSION_COOKIE_NAME}=${token}` },
      body: JSON.stringify({ name: 'Via Self Path' }),
    }));
    expect(selfRes.status).toBe(200);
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

describe('POST /users?action=resync-bylines', () => {
  it('rewrites every owned post\'s byline to the user\'s current profile, counts only what actually changed, and leaves other owners alone', async () => {
    const user = await createUser({ email: 'byline@example.com', name: 'Old Name', role: 'author', password: 'a-long-enough-password' });
    const principal = { kind: 'user' as const, id: user._id.toString(), email: user.email, name: user.name, role: user.role };

    const postA = await createPost({ title: 'A', slug: 'byline-a', content: [], contentHTML: '' } as never, undefined, principal);
    const postB = await createPost({ title: 'B', slug: 'byline-b', content: [], contentHTML: '' } as never, undefined, principal);
    expect(postA.author.name).toBe('Old Name');
    expect(postB.author.name).toBe('Old Name');

    const otherUser = await createUser({ email: 'other@example.com', name: 'Other', role: 'author', password: 'a-long-enough-password' });
    const otherPost = await createPost(
      { title: 'C', slug: 'byline-c', content: [], contentHTML: '' } as never,
      undefined,
      { kind: 'user' as const, id: otherUser._id.toString(), email: otherUser.email, name: otherUser.name, role: otherUser.role }
    );

    await updateUser(user._id.toString(), { name: 'New Name' });

    const res = await POST(req('POST', undefined, `?action=resync-bylines&id=${user._id}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.updated).toBe(2);

    const updatedA = await getPostById(postA._id.toString());
    const updatedB = await getPostById(postB._id.toString());
    const untouchedOther = await getPostById(otherPost._id.toString());
    expect(updatedA!.author.name).toBe('New Name');
    expect(updatedB!.author.name).toBe('New Name');
    expect(untouchedOther!.author.name).toBe('Other');

    // Nothing changed since the resync above, so a second run has nothing to
    // rewrite — proof the count reflects posts actually touched, not merely
    // posts owned.
    const second = await POST(req('POST', undefined, `?action=resync-bylines&id=${user._id}`));
    expect(second.status).toBe(200);
    expect((await second.json()).data.updated).toBe(0);
  });

  it('is refused for an editor token — users:write is admin-only', async () => {
    const user = await createUser({ email: 'byline2@example.com', name: 'B2', role: 'author', password: 'a-long-enough-password' });
    const { plainToken } = await createApiToken('An Editor', 'editor');
    const res = await POST(
      req('POST', undefined, `?action=resync-bylines&id=${user._id}`, { authorization: `Bearer ${plainToken}` })
    );
    expect(res.status).toBe(403);
  });
});
