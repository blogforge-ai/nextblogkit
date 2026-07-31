import { describe, it, expect, beforeEach } from 'vitest';
import { getCollection, createPost } from '../../src/lib/db';
import { createUser, updateUser } from '../../src/lib/users';
import { ObjectId } from 'mongodb';

describe('post bylines', () => {
  beforeEach(async () => {
    await (await getCollection('nbk_posts')).deleteMany({});
    await (await getCollection('nbk_users')).deleteMany({});
  });

  it('user principal → post.author has the user\'s name/avatar/bio/url', async () => {
    const user = await createUser({
      email: 'alice@example.com',
      name: 'Alice Author',
      password: 'a-long-enough-password',
      role: 'author',
    });

    await updateUser(user._id.toString(), {
      avatar: 'https://example.com/alice.jpg',
      bio: 'Alice writes about things',
      url: 'https://alice.example.com',
    });

    const post = await createPost(
      { title: 'T', slug: 's', content: [], contentHTML: '' } as never,
      undefined,
      { kind: 'user', id: user._id.toString() }
    );

    expect(post.author.name).toBe('Alice Author');
    expect(post.author.avatar).toBe('https://example.com/alice.jpg');
    expect(post.author.bio).toBe('Alice writes about things');
    expect(post.author.url).toBe('https://alice.example.com');
  });

  it('user principal + a real defaultAuthor both present → the user\'s profile wins, not defaultAuthor', async () => {
    // Regression pin for the fallback chain's order
    // (`input.author || userAuthor || defaultAuthor || …` in `createPost`).
    // Every other case above passes `undefined` for `defaultAuthor`, so none
    // of them would catch an accidental reorder that put `defaultAuthor`
    // ahead of `userAuthor` — this one supplies a real, distinct
    // `defaultAuthor` alongside a real user principal specifically to prove
    // the signed-in author's own profile still outranks it.
    const user = await createUser({
      email: 'carol@example.com',
      name: 'Carol Author',
      password: 'a-long-enough-password',
      role: 'author',
    });

    const post = await createPost(
      { title: 'T', slug: 's6', content: [], contentHTML: '' } as never,
      { name: 'Settings Default' },
      { kind: 'user', id: user._id.toString() }
    );

    expect(post.author).toEqual({ name: 'Carol Author' });
  });

  it('token principal → falls through to defaultAuthor or { name: "Admin" }', async () => {
    const post = await createPost(
      { title: 'T', slug: 's1', content: [], contentHTML: '' } as never,
      undefined,
      { kind: 'token', id: 't1', name: 'CI', role: 'admin' }
    );

    expect(post.author).toEqual({ name: 'Admin' });
  });

  it('token principal with defaultAuthor → uses defaultAuthor', async () => {
    const post = await createPost(
      { title: 'T', slug: 's2', content: [], contentHTML: '' } as never,
      { name: 'Default Bot' },
      { kind: 'token', id: 't1', name: 'CI', role: 'admin' }
    );

    expect(post.author).toEqual({ name: 'Default Bot' });
  });

  it('master principal → falls through to defaultAuthor or { name: "Admin" }', async () => {
    const post = await createPost(
      { title: 'T', slug: 's3', content: [], contentHTML: '' } as never,
      undefined,
      { kind: 'master' }
    );

    expect(post.author).toEqual({ name: 'Admin' });
  });

  it('explicit input.author → wins over user profile', async () => {
    const user = await createUser({
      email: 'bob@example.com',
      name: 'Bob Author',
      password: 'a-long-enough-password',
      role: 'author',
    });

    await updateUser(user._id.toString(), {
      avatar: 'https://example.com/bob.jpg',
      bio: 'Bob writes too',
      url: 'https://bob.example.com',
    });

    const post = await createPost(
      {
        title: 'T',
        slug: 's4',
        content: [],
        contentHTML: '',
        author: { name: 'Explicit Author' },
      } as never,
      undefined,
      { kind: 'user', id: user._id.toString() }
    );

    expect(post.author).toEqual({ name: 'Explicit Author' });
  });

  it('user principal with missing user record → falls through to defaultAuthor, does not throw', async () => {
    const fakeUserId = new ObjectId().toString();

    const post = await createPost(
      { title: 'T', slug: 's5', content: [], contentHTML: '' } as never,
      { name: 'Default Author' },
      { kind: 'user', id: fakeUserId }
    );

    expect(post.author).toEqual({ name: 'Default Author' });
  });
});
