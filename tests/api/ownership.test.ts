/**
 * Task 5 — post ownership.
 *
 * `canEditPost` is deliberately separate from `can`: `can(principal, action)`
 * answers "may this principal ever edit posts"; `canEditPost` answers "may
 * they edit THIS one", and is only reached once the role check has passed.
 *
 * `ownerId` is set from the acting principal and nothing else. A
 * client-supplied `ownerId` is an impersonation vector — send
 * `{ ownerId: 'someone-else' }` and a post is attributed to another
 * principal, or edit rights over theirs are granted to the sender. Every
 * test below that touches `createPost`/`updatePost`/the routes is checking
 * that this cannot happen, on both the create and the update path.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { canEditPost } from '../../src/lib/permissions';
import type { Principal } from '../../src/lib/permissions';
import { createPost, updatePost, createApiToken, getCollection } from '../../src/lib/db';
import { POST, PUT, DELETE } from '../../src/api/posts';
import type { CreatePostInput, UpdatePostInput } from '../../src/lib/types';

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

const author = (id: string): Principal => ({ kind: 'token', id, name: 'a', role: 'author' });
const editor: Principal = { kind: 'token', id: 'e1', name: 'e', role: 'editor' };

/**
 * A team-account (session-cookie) author — Task 3's `user` principal kind.
 * `canEditPost` must treat this exactly like a token-principal author for
 * ownership purposes: both carry an `id` and neither has `posts:update:any`.
 */
const userAuthor = (id: string): Principal => ({ kind: 'user', id, email: `${id}@example.com`, name: 'A Person', role: 'author' });

function tokenRequest(url: string, token: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${token}`);
  headers.set('content-type', 'application/json');
  return new Request(url, { ...init, headers });
}

beforeEach(async () => {
  const posts = await getCollection('nbk_posts');
  await posts.deleteMany({});
});

describe('canEditPost', () => {
  it('lets an author edit a post they own', () => {
    expect(canEditPost(author('t1'), { ownerId: 't1' })).toBe(true);
  });

  it('refuses an author a post owned by someone else', () => {
    expect(canEditPost(author('t1'), { ownerId: 't2' })).toBe(false);
  });

  it('refuses an author a legacy post with no owner', () => {
    // Permissive would mean every author can edit every pre-1.2.0 post on
    // upgrade day, which defeats the feature immediately.
    expect(canEditPost(author('t1'), {})).toBe(false);
  });

  it('lets an editor edit any post, owned or not', () => {
    expect(canEditPost(editor, { ownerId: 't2' })).toBe(true);
    expect(canEditPost(editor, {})).toBe(true);
  });

  it('lets the master key edit anything', () => {
    expect(canEditPost({ kind: 'master' }, { ownerId: 't2' })).toBe(true);
  });

  // A user-kind (team-account) author must be held to exactly the same
  // ownership rule as a token-kind author — see the comment on `userAuthor`
  // above. Fix round 1: `canEditPost` used to refuse every `user` principal
  // outright via `principal.kind !== 'token'`, which meant a team-account
  // author could never edit even a post they themselves created.
  it('lets a user-principal author edit a post they own', () => {
    expect(canEditPost(userAuthor('u1'), { ownerId: 'u1' })).toBe(true);
  });

  it('refuses a user-principal author a post owned by someone else', () => {
    expect(canEditPost(userAuthor('u1'), { ownerId: 'u2' })).toBe(false);
  });

  it('refuses a user-principal author a legacy post with no owner', () => {
    expect(canEditPost(userAuthor('u1'), {})).toBe(false);
  });
});

describe('createPost — ownerId comes from the principal, never from input', () => {
  it('ignores an ownerId supplied in request input', async () => {
    const post = await createPost(
      { title: 'T', slug: 't', content: [], contentHTML: '', ownerId: 'someone-else' } as never,
      undefined,
      { kind: 'token', id: 'real-caller', name: 'n', role: 'author' }
    );
    expect(post.ownerId).toBe('real-caller');
  });

  it('sets ownerId to "master" when the master key creates the post', async () => {
    const post = await createPost(
      { title: 'Master post', slug: 'master-post', content: [] } as CreatePostInput,
      undefined,
      { kind: 'master' }
    );
    expect(post.ownerId).toBe('master');
  });

  it('leaves ownerId unset when no principal is given (a direct library call)', async () => {
    const post = await createPost({
      title: 'No principal',
      slug: 'no-principal',
      content: [],
    } as CreatePostInput);
    expect(post.ownerId).toBeUndefined();
  });
});

describe('updatePost — ownerId cannot be set through an update either', () => {
  it('ignores an ownerId smuggled into the update input and leaves the real owner unchanged', async () => {
    const created = await createPost(
      { title: 'Owned post', slug: 'owned-post-update-test', content: [] } as CreatePostInput,
      undefined,
      { kind: 'token', id: 'real-owner', name: 'n', role: 'author' }
    );
    expect(created.ownerId).toBe('real-owner');

    const updated = await updatePost(created._id.toString(), {
      title: 'Renamed by an attacker payload',
      ownerId: 'attacker',
    } as UpdatePostInput);

    expect(updated!.ownerId).toBe('real-owner');
    expect(updated!.title).toBe('Renamed by an attacker payload');
  });
});

describe('POST /api/blog/posts — ownerId is assigned server-side', () => {
  it('assigns ownerId from the authenticated token that created the post', async () => {
    const { token, plainToken } = await createApiToken('Creator', 'author');

    const res = await POST(
      tokenRequest('http://localhost/api/blog/posts', plainToken, {
        method: 'POST',
        body: JSON.stringify({ title: 'Created via API', content: [] }),
      })
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.ownerId).toBe(String(token._id));
  });

  it('ignores a client-supplied ownerId in the request body (impersonation)', async () => {
    const { token, plainToken } = await createApiToken('Real Creator', 'author');

    const res = await POST(
      tokenRequest('http://localhost/api/blog/posts', plainToken, {
        method: 'POST',
        body: JSON.stringify({
          title: 'Impersonation attempt',
          content: [],
          ownerId: 'someone-else',
        }),
      })
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.ownerId).toBe(String(token._id));
  });
});

describe('PUT /api/blog/posts — ownership fallback for authors', () => {
  it('lets an author edit a post they own', async () => {
    const { token, plainToken } = await createApiToken('Author One', 'author');
    const post = await createPost(
      { title: 'Owned', slug: 'owned-by-author-one', content: [] } as CreatePostInput,
      undefined,
      { kind: 'token', id: String(token._id), name: 'Author One', role: 'author' }
    );

    const res = await PUT(
      tokenRequest(`http://localhost/api/blog/posts?id=${post._id}`, plainToken, {
        method: 'PUT',
        body: JSON.stringify({ title: 'Edited by owner' }),
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.title).toBe('Edited by owner');
  });

  it('refuses an author editing a post owned by someone else', async () => {
    const { token: ownerRecord } = await createApiToken('Owner', 'author');
    const { plainToken: otherToken } = await createApiToken('Other Author', 'author');
    const post = await createPost(
      { title: 'Owned by someone else', slug: 'owned-by-owner', content: [] } as CreatePostInput,
      undefined,
      { kind: 'token', id: String(ownerRecord._id), name: 'Owner', role: 'author' }
    );

    const res = await PUT(
      tokenRequest(`http://localhost/api/blog/posts?id=${post._id}`, otherToken, {
        method: 'PUT',
        body: JSON.stringify({ title: 'Hijacked' }),
      })
    );

    expect(res.status).toBe(403);
  });

  it('refuses an author editing a legacy post that has no owner', async () => {
    const { plainToken } = await createApiToken('Legacy Author', 'author');
    // Created with no principal, exactly like every pre-1.2.0 post: no ownerId at all.
    const post = await createPost({
      title: 'Legacy post',
      slug: 'legacy-post-put-test',
      content: [],
    } as CreatePostInput);

    const res = await PUT(
      tokenRequest(`http://localhost/api/blog/posts?id=${post._id}`, plainToken, {
        method: 'PUT',
        body: JSON.stringify({ title: 'Should not work' }),
      })
    );

    expect(res.status).toBe(403);
  });

  it('lets an editor edit any post, owned or not', async () => {
    const { plainToken } = await createApiToken('An Editor', 'editor');
    const post = await createPost({
      title: "Anyone's post",
      slug: 'anyones-post-put-test',
      content: [],
    } as CreatePostInput);

    const res = await PUT(
      tokenRequest(`http://localhost/api/blog/posts?id=${post._id}`, plainToken, {
        method: 'PUT',
        body: JSON.stringify({ title: 'Edited by editor' }),
      })
    );

    expect(res.status).toBe(200);
  });

  it('lets the master key edit any post regardless of ownership', async () => {
    const post = await createPost(
      { title: 'Owned by an author', slug: 'owned-by-author-master-test', content: [] } as CreatePostInput,
      undefined,
      { kind: 'token', id: 'some-author-id', name: 'Some Author', role: 'author' }
    );

    const res = await PUT(
      tokenRequest(`http://localhost/api/blog/posts?id=${post._id}`, API_KEY, {
        method: 'PUT',
        body: JSON.stringify({ title: 'Edited by master' }),
      })
    );

    expect(res.status).toBe(200);
  });
});

describe('DELETE /api/blog/posts — authors may never delete, owned or not', () => {
  it('refuses an author deleting a post they own', async () => {
    const { token, plainToken } = await createApiToken('Owner Author', 'author');
    const post = await createPost(
      { title: 'Owned, undeletable', slug: 'owned-undeletable', content: [] } as CreatePostInput,
      undefined,
      { kind: 'token', id: String(token._id), name: 'Owner Author', role: 'author' }
    );

    const res = await DELETE(
      tokenRequest(`http://localhost/api/blog/posts?id=${post._id}`, plainToken, {
        method: 'DELETE',
      })
    );

    expect(res.status).toBe(403);
  });
});
