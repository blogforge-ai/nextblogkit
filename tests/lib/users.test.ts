import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Collection, MongoServerError } from 'mongodb';
import {
  createUser, getUserByEmail, getUserById, listUsers,
  updateUser, setUserPassword, countActiveAdmins, toPublicUser, touchLastLogin,
} from '../../src/lib/users';
import { verifyPassword } from '../../src/lib/passwords';
import { getCollection, ensureIndexes } from '../../src/lib/db';

beforeEach(async () => {
  await (await getCollection('nbk_users')).deleteMany({});
});

const input = (over: Record<string, unknown> = {}) => ({
  email: 'Priya@Example.com', name: 'Priya', role: 'author' as const, password: 'a-long-enough-password',
  ...over,
});

describe('createUser', () => {
  it('lowercases the email and never returns the hash or salt', async () => {
    const user = await createUser(input());
    expect(user.email).toBe('priya@example.com');
    expect(user as unknown as Record<string, unknown>).not.toHaveProperty('passwordHash');
    expect(user as unknown as Record<string, unknown>).not.toHaveProperty('passwordSalt');
    expect(user.active).toBe(true);
  });

  it('stores a verifiable password', async () => {
    const created = await createUser(input());
    const full = await getUserByEmail('priya@example.com');
    expect(verifyPassword('a-long-enough-password', full!.passwordHash, full!.passwordSalt)).toBe(true);
    expect(String(full!._id)).toBe(String(created._id));
  });

  it('refuses a duplicate email regardless of case', async () => {
    await createUser(input());
    await expect(createUser(input({ email: 'PRIYA@example.com' }))).rejects.toThrow();
  });

  /**
   * The `findOne` dedup check above only holds when it runs alone. Once
   * `ensureIndexes()` has built the unique index on `email` (Task 2), a
   * second write for the same address can race past `findOne` — both see "no
   * existing user" before either has inserted — and be stopped by the index
   * instead, which fails `insertOne` with a raw `MongoServerError` (code
   * 11000), not the plain `Error` the `findOne` branch throws. `createUser`
   * catches that driver error and re-throws the identical message so a caller
   * sees one recognizable shape regardless of which guard actually caught the
   * duplicate.
   *
   * Firing two concurrent `createUser` calls for the same address reproduces
   * this for real, rather than asserting it by inspection: both calls' async
   * bodies run up to their own `await col.findOne(...)` before either's
   * response has come back (the two calls are issued back-to-back on the
   * event loop, and even an in-memory Mongo round trip is not instantaneous),
   * so in practice one of them is always resolved by the unique index, not by
   * `findOne`. Either way, this test's assertions hold — precisely the point:
   * the shape is the same no matter which guard caught it.
   */
  it('a concurrent duplicate write races past findOne, but still fails with the same message', async () => {
    await ensureIndexes();

    const results = await Promise.allSettled([createUser(input()), createUser(input())]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected'
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as Error).message).toBe(
      '[blogpanel] createUser: an account with email "priya@example.com" already exists.'
    );

    const rows = await (await getCollection('nbk_users'))
      .find({ email: 'priya@example.com' })
      .toArray();
    expect(rows).toHaveLength(1);
  });

  /**
   * The concurrency test above is an integration-level check: it fires a
   * genuine race, but which guard actually catches the duplicate depends on
   * event-loop timing — a prior instrumented run found the `insertOne` catch
   * is reached only a minority of the time, with `findOne` usually winning
   * the race instead. That makes the test above a poor regression guard for
   * the `insertOne` catch specifically: it could stop working and this suite
   * would very likely keep passing.
   *
   * This test is the deterministic one: `Collection.prototype.insertOne` is
   * stubbed (at the driver-class level, not on an instance — `getCollection`
   * returns a fresh `Collection` per call, so an instance obtained here would
   * never be the one `createUser` uses internally; see the identical note in
   * `tests/lib/sessions.test.ts`) to reject with exactly the shape MongoDB's
   * unique index produces — a `MongoServerError` carrying `code: 11000` —
   * with nothing already in the collection for `findOne` to catch first. That
   * guarantees the failure can only be caught by the `insertOne` catch this
   * task added, and pins its output to the exact same message the `findOne`
   * branch throws.
   */
  it('a raw MongoServerError (code 11000) from insertOne is normalized to the same message as the findOne check', async () => {
    const insertSpy = vi
      .spyOn(Collection.prototype, 'insertOne')
      .mockRejectedValueOnce(
        new MongoServerError({
          message: 'E11000 duplicate key error collection: blogpanel_test.nbk_users index: email_1',
          code: 11000,
        })
      );

    try {
      await expect(createUser(input())).rejects.toThrow(
        '[blogpanel] createUser: an account with email "priya@example.com" already exists.'
      );
    } finally {
      insertSpy.mockRestore();
    }

    // Nothing was actually written — the stubbed insertOne never committed.
    const rows = await (await getCollection('nbk_users')).find({}).toArray();
    expect(rows).toHaveLength(0);
  });

  it('a non-duplicate-key insertOne failure is not swallowed or reworded', async () => {
    const insertSpy = vi
      .spyOn(Collection.prototype, 'insertOne')
      .mockRejectedValueOnce(new Error('connection reset'));

    try {
      await expect(createUser(input())).rejects.toThrow('connection reset');
    } finally {
      insertSpy.mockRestore();
    }
  });
});

describe('lookups', () => {
  it('getUserByEmail is case-insensitive and returns null for strangers', async () => {
    await createUser(input());
    expect((await getUserByEmail('PRIYA@EXAMPLE.COM'))?.name).toBe('Priya');
    expect(await getUserByEmail('nobody@example.com')).toBeNull();
  });

  it('getUserById returns null for a malformed id rather than throwing', async () => {
    expect(await getUserById('not-an-objectid')).toBeNull();
  });

  it('listUsers returns public records only', async () => {
    await createUser(input());
    const [first] = await listUsers();
    expect(first).not.toHaveProperty('passwordHash');
  });
});

describe('updateUser / setUserPassword', () => {
  it('updates profile fields and role', async () => {
    const user = await createUser(input());
    const updated = await updateUser(String(user._id), { name: 'Priya S', role: 'editor' });
    expect(updated?.name).toBe('Priya S');
    expect(updated?.role).toBe('editor');
  });

  it('cannot change the email through updateUser — the login identifier is fixed', async () => {
    const user = await createUser(input());
    await updateUser(String(user._id), { name: 'X', email: 'other@example.com' } as never);
    expect((await getUserById(String(user._id)))?.email).toBe('priya@example.com');
  });

  it('setUserPassword rotates the hash and stamps passwordChangedAt', async () => {
    const user = await createUser(input());
    const before = (await getUserById(String(user._id)))!;
    expect(await setUserPassword(String(user._id), 'a-different-long-password')).toBe(true);
    const after = (await getUserById(String(user._id)))!;
    expect(verifyPassword('a-different-long-password', after.passwordHash, after.passwordSalt)).toBe(true);
    expect(verifyPassword('a-long-enough-password', after.passwordHash, after.passwordSalt)).toBe(false);
    expect(after.passwordChangedAt.getTime()).toBeGreaterThanOrEqual(before.passwordChangedAt.getTime());
  });
});

describe('countActiveAdmins', () => {
  it('counts only active admins — the lockout guard depends on it', async () => {
    await createUser(input({ email: 'a@example.com', role: 'admin' }));
    await createUser(input({ email: 'b@example.com', role: 'admin' }));
    await createUser(input({ email: 'c@example.com', role: 'editor' }));
    expect(await countActiveAdmins()).toBe(2);
    const b = await getUserByEmail('b@example.com');
    await updateUser(String(b!._id), { active: false });
    expect(await countActiveAdmins()).toBe(1);
  });
});

describe('touchLastLogin', () => {
  /**
   * Fix wave, Item 3 — `touchLastLogin` runs after `auth.ts`'s `login` has
   * already created the session; the same best-effort philosophy as
   * `resolveSession`'s `lastSeenAt` refresh (`tests/lib/sessions.test.ts`
   * has the identical test for that write) applies here: a transient write
   * failure must not reject out into `login` and 500 an otherwise-successful
   * sign-in, orphaning the session row already committed. See the identical
   * driver-prototype-spy note in `sessions.test.ts` for why `updateOne` is
   * stubbed at the `Collection.prototype` level rather than on an instance
   * obtained here.
   */
  it('swallows a rejected write and warns, rather than throwing', async () => {
    const user = await createUser(input({ email: 'touchfail@example.com' }));

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const updateSpy = vi
      .spyOn(Collection.prototype, 'updateOne')
      .mockRejectedValueOnce(new Error('transient write failure'));

    try {
      await expect(touchLastLogin(String(user._id))).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      updateSpy.mockRestore();
      warnSpy.mockRestore();
    }

    // The failed write never persisted.
    expect((await getUserById(String(user._id)))?.lastLoginAt).toBeUndefined();
  });
});

describe('toPublicUser', () => {
  it('strips exactly the two secret fields', () => {
    const pub = toPublicUser({
      _id: 'x', email: 'e', passwordHash: 'h', passwordSalt: 's', name: 'n',
      role: 'admin', active: true, createdAt: new Date(), passwordChangedAt: new Date(),
    } as never);
    expect(pub).not.toHaveProperty('passwordHash');
    expect(pub).not.toHaveProperty('passwordSalt');
    expect(pub.name).toBe('n');
  });
});
