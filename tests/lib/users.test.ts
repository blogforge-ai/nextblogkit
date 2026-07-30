import { describe, it, expect, beforeEach } from 'vitest';
import {
  createUser, getUserByEmail, getUserById, listUsers,
  updateUser, setUserPassword, countActiveAdmins, toPublicUser,
} from '../../src/lib/users';
import { verifyPassword } from '../../src/lib/passwords';
import { getCollection } from '../../src/lib/db';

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
