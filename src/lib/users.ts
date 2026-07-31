import { ObjectId, MongoServerError } from 'mongodb';
import { getCollection } from './db';
import { hashPassword } from './passwords';
import type { User, PublicUser } from './types';
import type { Role } from './permissions';

/**
 * Strips exactly the two secret fields. Every reader outside this module gets
 * `PublicUser` — `getUserByEmail`/`getUserById` are the deliberate exceptions,
 * because login needs the hash and salt to verify against.
 */
export function toPublicUser(user: User): PublicUser {
  const { passwordHash: _passwordHash, passwordSalt: _passwordSalt, ...pub } = user;
  return pub;
}

/**
 * `email` is looked up case-insensitively by lowercasing before every read and
 * write, rather than a case-insensitive index — so "the stored value" is
 * always the lowercase form and there is exactly one representation to reason
 * about, not a stored value plus a matching rule layered over it.
 */
export async function createUser(input: {
  email: string;
  name: string;
  role: Role;
  password: string;
}): Promise<PublicUser> {
  const col = await getCollection('nbk_users');
  const email = input.email.toLowerCase();

  // Application-level dedup, not a unique index: the index on `email` is
  // Task 2's job (`ensureIndexes`), and this check must hold on its own in
  // the meantime — a second `createUser` for the same address must fail
  // regardless of what indexes exist.
  const existing = await col.findOne({ email });
  if (existing) {
    throw new Error(`[blogpanel] createUser: an account with email "${email}" already exists.`);
  }

  const { hash, salt } = hashPassword(input.password);
  const now = new Date();
  const doc = {
    email,
    passwordHash: hash,
    passwordSalt: salt,
    name: input.name,
    role: input.role,
    active: true,
    createdAt: now,
    passwordChangedAt: now,
  };

  // The findOne check above is an application-level dedup, not a guarantee:
  // once `ensureIndexes()` has created the unique index on `email` (Task 2),
  // two concurrent createUser calls for the same address can both pass the
  // findOne (neither has committed yet) and race into insertOne, where the
  // index — not this function — is what actually stops the second one. That
  // rejection comes back as a raw MongoServerError (code 11000), a different
  // shape for the identical logical condition the findOne above already
  // reports as a plain Error. A caller (Task 5's route handler maps
  // createUser throwing to a 409) must see one recognizable shape regardless
  // of which of the two guards caught it, so the driver's error is caught here
  // and re-thrown as the exact same message the findOne check produces above.
  try {
    const result = await col.insertOne(doc);
    return toPublicUser({ _id: result.insertedId, ...doc } as unknown as User);
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) {
      throw new Error(`[blogpanel] createUser: an account with email "${email}" already exists.`);
    }
    throw error;
  }
}

/** Full record, including the hash and salt — login needs them to verify. */
export async function getUserByEmail(email: string): Promise<User | null> {
  const col = await getCollection('nbk_users');
  const doc = await col.findOne({ email: email.toLowerCase() });
  return (doc as unknown as User) ?? null;
}

/**
 * `new ObjectId(id)` throws on anything that isn't 24 hex chars — mirroring
 * `getPostById`'s cast, but caught rather than left to propagate: a session
 * or route handler passing through a malformed id (a stale cookie, a tampered
 * param) gets "no such user" here rather than a 500.
 */
export async function getUserById(id: string): Promise<User | null> {
  const col = await getCollection('nbk_users');
  let objectId: ObjectId;
  try {
    objectId = new ObjectId(id);
  } catch {
    return null;
  }
  const doc = await col.findOne({ _id: objectId });
  return (doc as unknown as User) ?? null;
}

export async function listUsers(): Promise<PublicUser[]> {
  const col = await getCollection('nbk_users');
  const docs = (await col.find({}).sort({ createdAt: -1 }).toArray()) as unknown as User[];
  return docs.map(toPublicUser);
}

/** Every field `updateUser` may set. `email` is deliberately absent — see the module comment on `UpdateUserSchema`. */
const UPDATABLE_USER_FIELDS = ['name', 'avatar', 'bio', 'url', 'role', 'active'] as const;

/**
 * Builds `$set` from the allowlist above — never by spreading `input` — for
 * the same reason `updatePost` (`./db.ts`, see the comment on `updates`
 * there) stopped spreading three fix rounds ago: a spread reaches `$set` with
 * every field the caller sent, allowlisted or not, and the field this
 * function exists to protect is `email`. `email` is the login identifier;
 * `UpdateUserInput` has no `email` key at all, but a direct library caller
 * casting past the type (`as never`, exactly as the test above does) must
 * still be unable to change it. Building the update by naming each field this
 * function has actually handled — rather than admitting whatever the input
 * happens to carry — makes that unrepresentable rather than merely guarded
 * against.
 */
export async function updateUser(
  id: string,
  input: {
    name?: string;
    avatar?: string;
    bio?: string;
    url?: string;
    role?: Role;
    active?: boolean;
  }
): Promise<PublicUser | null> {
  const col = await getCollection('nbk_users');
  let objectId: ObjectId;
  try {
    objectId = new ObjectId(id);
  } catch {
    return null;
  }

  const raw = input as Record<string, unknown>;
  const updates: Record<string, unknown> = {};
  for (const field of UPDATABLE_USER_FIELDS) {
    if (raw[field] !== undefined) updates[field] = raw[field];
  }

  // Ignored rather than written, and never silently: a caller sending
  // `email` (or anything else outside the allowlist) is owed the news that it
  // did nothing.
  const ignored = Object.keys(raw).filter(
    (key) => !(UPDATABLE_USER_FIELDS as readonly string[]).includes(key)
  );
  if (ignored.length) {
    console.warn(
      `[blogpanel] updateUser(${id}): ignored ${ignored.length} field(s) an update cannot set: ` +
        `${ignored.join(', ')}. Updatable: ${UPDATABLE_USER_FIELDS.join(', ')}. email is the login ` +
        `identifier and never changes through this call — use setUserPassword to rotate credentials.`
    );
  }

  if (Object.keys(updates).length > 0) {
    await col.updateOne({ _id: objectId }, { $set: updates });
  }

  const doc = await col.findOne({ _id: objectId });
  return doc ? toPublicUser(doc as unknown as User) : null;
}

/** Rotates the hash and salt together and stamps `passwordChangedAt`, so the two can never drift apart. */
export async function setUserPassword(id: string, plain: string): Promise<boolean> {
  const col = await getCollection('nbk_users');
  let objectId: ObjectId;
  try {
    objectId = new ObjectId(id);
  } catch {
    return false;
  }

  const { hash, salt } = hashPassword(plain);
  const result = await col.updateOne(
    { _id: objectId },
    { $set: { passwordHash: hash, passwordSalt: salt, passwordChangedAt: new Date() } }
  );
  return result.matchedCount > 0;
}

/**
 * Active admins only. A later lockout guard (deactivating or demoting the
 * last admin) depends on this counting exactly the accounts that could still
 * sign in as one — an inactive admin cannot log in and must not count toward
 * "there is still an admin standing".
 */
export async function countActiveAdmins(): Promise<number> {
  const col = await getCollection('nbk_users');
  return col.countDocuments({ role: 'admin', active: true });
}

/**
 * Stamps `lastLoginAt` to now — the one write this field ever gets, so every
 * `nbk_users` write stays behind this module's boundary rather than a route
 * reaching past it with its own `getCollection` call (as an earlier version
 * of Task 4's login route did).
 *
 * Deliberately its own export rather than a case in `updateUser`'s
 * allowlist: `updateUser`'s six fields are all things a *caller* asks to
 * change (`UpdateUserInput`), and "you just successfully authenticated" is
 * not caller intent, it is a system fact login records as a side effect of
 * succeeding — mixing it into that allowlist would make it look like a
 * request body could set its own `lastLoginAt`, which is exactly the kind of
 * thing `updateUser`'s allowlist exists to make unrepresentable.
 *
 * Best-effort in the same sense as `resolveSession`'s `lastSeenAt` refresh
 * (`./sessions.ts`): a malformed id or a matchless `_id` is not an error
 * worth failing the login response over, so this returns `void` rather than
 * a result the caller has to check. That same reasoning covers the write
 * itself, not just the id parse — `auth.ts`'s `login` calls this *after*
 * `createSession` has already committed, so a transient `updateOne` failure
 * here (a network blip, a replica election, a write timeout) must not reject
 * out into `login` and turn an otherwise-successful sign-in into a 500 that
 * orphans the session row already written. The caller asked "did the
 * account authenticate", not "did the bookkeeping write succeed", so the
 * write is wrapped and swallowed exactly like `resolveSession`'s refresh:
 * logged with a `[blogpanel]` warning, `lastLoginAt` simply stays whatever
 * it was, and the next successful login gets another chance to stamp it.
 */
export async function touchLastLogin(id: string): Promise<void> {
  const col = await getCollection('nbk_users');
  let objectId: ObjectId;
  try {
    objectId = new ObjectId(id);
  } catch {
    return;
  }
  try {
    await col.updateOne({ _id: objectId }, { $set: { lastLoginAt: new Date() } });
  } catch (error) {
    console.warn('[blogpanel] touchLastLogin: failed to stamp lastLoginAt (login still succeeds):', error);
  }
}
