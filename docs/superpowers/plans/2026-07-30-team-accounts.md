# Team Accounts Implementation Plan (1.4.0 part 3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People sign into the admin panel with an email and password, as real accounts with roles, profiles that become bylines, and server-side sessions an admin can revoke instantly.

**Architecture:** Two new collections (`nbk_users`, `nbk_sessions`), scrypt password hashing and sha256 session-token hashing from `node:crypto`, an HttpOnly cookie carrying the session, and a third `Principal` arm — the one 1.2.0's discriminated union was written to accept, so no existing route, permission check, or audit call changes shape.

**Tech Stack:** Existing stack only — `node:crypto`, MongoDB driver, zod, React, vitest. **No new npm dependency.**

**Spec:** `docs/superpowers/specs/2026-07-30-team-accounts-design.md` — read it before any task. Branch: `isr-caching` (parts 1 and 2 of the 1.4.0 train are already on it).

## Global Constraints

- All existing tests pass unchanged (692 at plan time); `git diff -- tests/` additive except where a behaviour change forces an edit — call each one out.
- `pnpm typecheck && pnpm lint && pnpm test` green before every commit (0 lint errors; pre-existing warnings fine). Version stays **1.3.0**. Never push, never publish.
- **No new npm dependency.** Password hashing is `scrypt` from `node:crypto`; session tokens are `randomBytes` + sha256.
- Every existing authentication path keeps working byte-identically: the master key and API tokens are tried **before** the session cookie in `requireAuth`, and no existing route signature changes.
- Login failures are uniform: unknown email, wrong password, and deactivated account return the identical status and body.
- Users are never hard-deleted — only deactivated.
- Commit style: plain imperative sentence + trailer `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`.

## File Structure (locked in)

```
src/lib/passwords.ts        scrypt hash/verify                          (Task 1)
src/lib/users.ts            user CRUD over nbk_users                    (Task 1)
src/lib/sessions.ts         session create/lookup/revoke                (Task 2)
src/lib/db.ts               ensureIndexes: users + sessions indexes     (Task 2)
src/cli/migrate.ts          session TTL index                           (Task 2)
src/lib/permissions.ts      users:write action                          (Task 3)
src/api/middleware.ts       user principal arm, session branch, CSRF    (Task 3)
src/lib/audit.ts            toAuditPrincipal user arm                   (Task 3)
src/api/auth.ts             login/logout/me/change-password             (Task 4)
src/api/users.ts            list/create/update/deactivate/reset         (Task 5)
src/admin/AdminLayout.tsx   dual login form                             (Task 6)
src/admin/UserManager.tsx   users page                                  (Task 7)
src/admin/ProfilePage.tsx   self-service profile + password             (Task 8)
src/lib/db.ts (createPost)  byline snapshot                             (Task 9)
src/api/users.ts (resync)   byline resync action                        (Task 9)
docs/                       api.md, configuration.md, components.md     (Task 10)
```

---

### Task 1: Passwords and the users collection

**Files:**
- Create: `src/lib/passwords.ts`, `src/lib/users.ts`
- Modify: `src/lib/types.ts` (User types + zod schemas)
- Test: `tests/lib/passwords.test.ts`, `tests/lib/users.test.ts`

**Interfaces — Produces (later tasks use these exact names):**

```ts
// src/lib/passwords.ts
export function hashPassword(plain: string): { hash: string; salt: string };
export function verifyPassword(plain: string, hash: string, salt: string): boolean;
export const MIN_PASSWORD_LENGTH = 12;

// src/lib/types.ts
export interface User {
  _id: ObjectId;
  email: string;            // lowercased
  passwordHash: string;
  passwordSalt: string;
  name: string;
  avatar?: string;
  bio?: string;
  url?: string;
  role: Role;
  active: boolean;
  createdAt: Date;
  passwordChangedAt: Date;
  lastLoginAt?: Date;
}
export type PublicUser = Omit<User, 'passwordHash' | 'passwordSalt'>;
export const CreateUserSchema: z.ZodType<{ email: string; name: string; role: Role; password: string }>;
export const UpdateUserSchema: z.ZodType<{ name?: string; avatar?: string; bio?: string; url?: string; role?: Role; active?: boolean }>;

// src/lib/users.ts
export function toPublicUser(user: User): PublicUser;
export async function createUser(input: { email: string; name: string; role: Role; password: string }): Promise<PublicUser>;
export async function getUserByEmail(email: string): Promise<User | null>;   // full record — login needs the hash
export async function getUserById(id: string): Promise<User | null>;
export async function listUsers(): Promise<PublicUser[]>;
export async function updateUser(id: string, input: { name?: string; avatar?: string; bio?: string; url?: string; role?: Role; active?: boolean }): Promise<PublicUser | null>;
export async function setUserPassword(id: string, plain: string): Promise<boolean>;
export async function countActiveAdmins(): Promise<number>;
```

- [ ] **Step 1: Write the failing password test**

`tests/lib/passwords.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword, MIN_PASSWORD_LENGTH } from '../../src/lib/passwords';

describe('hashPassword / verifyPassword', () => {
  it('round-trips a correct password', () => {
    const { hash, salt } = hashPassword('correct horse battery staple');
    expect(verifyPassword('correct horse battery staple', hash, salt)).toBe(true);
  });

  it('rejects a wrong password', () => {
    const { hash, salt } = hashPassword('correct horse battery staple');
    expect(verifyPassword('Correct horse battery staple', hash, salt)).toBe(false);
    expect(verifyPassword('', hash, salt)).toBe(false);
  });

  it('salts per call, so identical passwords do not share a hash', () => {
    const a = hashPassword('the same password twelve');
    const b = hashPassword('the same password twelve');
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
    expect(verifyPassword('the same password twelve', a.hash, a.salt)).toBe(true);
    expect(verifyPassword('the same password twelve', b.hash, b.salt)).toBe(true);
  });

  it('never throws on malformed stored values — a corrupt row must not 500 a login', () => {
    expect(verifyPassword('anything', 'not-hex', 'also-not-hex')).toBe(false);
    expect(verifyPassword('anything', '', '')).toBe(false);
  });

  it('states the minimum length once, for the schemas to import', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(12);
  });
});
```

- [ ] **Step 2: Run to verify it fails.** `pnpm vitest run tests/lib/passwords.test.ts` — FAIL, module not found.

- [ ] **Step 3: Implement `src/lib/passwords.ts`**

```ts
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/**
 * Password hashing for human accounts.
 *
 * DELIBERATELY NOT the sha256 used for API tokens in db.ts. That is correct
 * there — an API token is 256 bits of `randomBytes`, so there is nothing to
 * brute-force and a fast hash is the right tool. A human password is
 * low-entropy and guessable, which is exactly what scrypt's memory-hard work
 * factor exists to slow down. Do not "unify" these two.
 *
 * Parameters live here and nowhere else. N=16384 needs 128*N*r = 16 MiB,
 * inside Node's 32 MiB default maxmem.
 */
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;

export const MIN_PASSWORD_LENGTH = 12;

export function hashPassword(plain: string): { hash: string; salt: string } {
  const salt = randomBytes(SALT_BYTES).toString('hex');
  const hash = scryptSync(plain, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }).toString('hex');
  return { hash, salt };
}

/**
 * Constant-time comparison, and total: a stored value that is not valid hex
 * of the right length returns false rather than throwing. A corrupted row
 * must fail the login, not 500 the route.
 */
export function verifyPassword(plain: string, hash: string, salt: string): boolean {
  try {
    const expected = Buffer.from(hash, 'hex');
    if (expected.length !== KEY_LENGTH) return false;
    const actual = scryptSync(plain, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
    return timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}
```

- [ ] **Step 4: Run to verify PASS.**

- [ ] **Step 5: Write the failing users test**

`tests/lib/users.test.ts` (mongodb-memory-server — mirror the setup of `tests/lib/redirects.test.ts`):

```ts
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
```

- [ ] **Step 6: Run to verify failure, then implement types and `src/lib/users.ts`**

In `src/lib/types.ts`: the `User`/`PublicUser` interfaces above, plus

```ts
export const CreateUserSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1),
  role: z.enum(['admin', 'editor', 'author']),
  password: z.string().min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`),
});
export const UpdateUserSchema = z.object({
  name: z.string().min(1).optional(),
  avatar: z.string().optional(),
  bio: z.string().optional(),
  url: z.string().optional(),
  role: z.enum(['admin', 'editor', 'author']).optional(),
  active: z.boolean().optional(),
});
```

(import `MIN_PASSWORD_LENGTH` from `./passwords`; if that creates a cycle, inline the literal `12` in the schema with a comment pointing at `passwords.ts` as the source of truth and note it in the report.)

`src/lib/users.ts` implements the eight exported functions over `getCollection('nbk_users')`, mirroring `src/lib/redirects.ts`'s style. Non-obvious requirements the tests pin: `createUser` lowercases email and returns `toPublicUser`; `getUserById` wraps `new ObjectId(id)` in try/catch returning null; `updateUser` builds its `$set` from an **allowlist** of the six updatable fields (never spreading input — the same lesson `updatePost` learned the hard way, which is why the email test above passes); `setUserPassword` writes hash, salt and `passwordChangedAt` together.

- [ ] **Step 7: Run tests, then the full suite, then commit**

```bash
git add src/lib/passwords.ts src/lib/users.ts src/lib/types.ts tests/lib/passwords.test.ts tests/lib/users.test.ts
git commit -m "Store people as accounts with scrypt-hashed passwords

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 2: Sessions

**Files:**
- Create: `src/lib/sessions.ts`
- Modify: `src/lib/db.ts` (`ensureIndexes`), `src/cli/migrate.ts` (TTL index), `src/lib/types.ts` (`Session`)
- Test: `tests/lib/sessions.test.ts`, a `migrate` addition in `tests/cli/migrate.test.ts`

**Interfaces:**
- Consumes: `getCollection` (db), `getUserById` (Task 1).
- Produces:

```ts
export interface Session { _id: ObjectId; tokenHash: string; userId: string; createdAt: Date; expiresAt: Date; lastSeenAt: Date }
export const SESSION_TTL_DAYS = 30;
export const SESSION_COOKIE_NAME = 'nbk_session';
export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }>;
export async function resolveSession(token: string): Promise<Session | null>;  // null when unknown or expired; refreshes lastSeenAt at most daily
export async function revokeSession(token: string): Promise<void>;
export async function revokeAllSessionsForUser(userId: string, exceptToken?: string): Promise<number>;
```

- [ ] **Step 1: Write the failing test**

`tests/lib/sessions.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createSession, resolveSession, revokeSession, revokeAllSessionsForUser,
  SESSION_TTL_DAYS, SESSION_COOKIE_NAME,
} from '../../src/lib/sessions';
import { getCollection } from '../../src/lib/db';

beforeEach(async () => {
  await (await getCollection('nbk_sessions')).deleteMany({});
});

describe('createSession', () => {
  it('returns a high-entropy token and stores only its hash', async () => {
    const { token, expiresAt } = await createSession('user-1');
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    const rows = await (await getCollection('nbk_sessions')).find({}).toArray();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain(token);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
  });
});

describe('resolveSession', () => {
  it('resolves a live session and rejects an unknown token', async () => {
    const { token } = await createSession('user-1');
    expect((await resolveSession(token))?.userId).toBe('user-1');
    expect(await resolveSession('f'.repeat(64))).toBeNull();
    expect(await resolveSession('')).toBeNull();
  });

  it('rejects an expired session even before the TTL index sweeps it', async () => {
    const { token } = await createSession('user-1');
    const col = await getCollection('nbk_sessions');
    await col.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await resolveSession(token)).toBeNull();
  });

  it('does not rewrite lastSeenAt on every read — only when it is stale', async () => {
    const { token } = await createSession('user-1');
    const col = await getCollection('nbk_sessions');
    const first = (await col.findOne({}))!.lastSeenAt as Date;
    await resolveSession(token);
    expect(((await col.findOne({}))!.lastSeenAt as Date).getTime()).toBe(first.getTime());

    await col.updateMany({}, { $set: { lastSeenAt: new Date(Date.now() - 2 * 86400_000) } });
    await resolveSession(token);
    expect(((await col.findOne({}))!.lastSeenAt as Date).getTime()).toBeGreaterThan(Date.now() - 60_000);
  });
});

describe('revocation — the reason sessions are server-side', () => {
  it('revokeSession kills exactly one', async () => {
    const a = await createSession('user-1');
    const b = await createSession('user-1');
    await revokeSession(a.token);
    expect(await resolveSession(a.token)).toBeNull();
    expect(await resolveSession(b.token)).not.toBeNull();
  });

  it('revokeAllSessionsForUser kills every session, optionally sparing one', async () => {
    const a = await createSession('user-1');
    const b = await createSession('user-1');
    const other = await createSession('user-2');
    expect(await revokeAllSessionsForUser('user-1', b.token)).toBe(1);
    expect(await resolveSession(a.token)).toBeNull();
    expect(await resolveSession(b.token)).not.toBeNull();
    expect(await resolveSession(other.token)).not.toBeNull();
    expect(await revokeAllSessionsForUser('user-1')).toBe(1);
    expect(await resolveSession(b.token)).toBeNull();
  });
});

describe('constants', () => {
  it('names the cookie and the window once', () => {
    expect(SESSION_COOKIE_NAME).toBe('nbk_session');
    expect(SESSION_TTL_DAYS).toBe(30);
  });
});
```

- [ ] **Step 2: Run to verify failure, then implement `src/lib/sessions.ts`**

Mirror `db.ts`'s `hashToken` discipline: `createHash('sha256').update(token).digest('hex')`, plaintext never stored. `createSession` writes `{ tokenHash, userId, createdAt, expiresAt: now + 30d, lastSeenAt: now }`. `resolveSession` looks up by hash, returns null when missing or `expiresAt <= now`, and refreshes `lastSeenAt` only when the stored value is older than one day. `revokeAllSessionsForUser` deletes by `userId`, excluding the hash of `exceptToken` when given, and returns `deletedCount`.

- [ ] **Step 3: Indexes.** In `ensureIndexes` (`src/lib/db.ts:50`):

```ts
  const users = database.collection('nbk_users');
  await users.createIndex({ email: 1 }, { unique: true });

  const sessions = database.collection('nbk_sessions');
  await sessions.createIndex({ tokenHash: 1 }, { unique: true });
  await sessions.createIndex({ userId: 1 });
```

In `src/cli/migrate.ts`, after the IndexNow key block, add the session TTL index with the same reasoning comment style used there — `expireAfterSeconds: 0` on `expiresAt` (Mongo deletes when the stored date passes, so the window lives in the document, not the index; a fixed value here would be a second source of truth). Add a `migrate` test asserting the index exists and that running twice is stable.

- [ ] **Step 4: Full suite, then commit**

```bash
git add src/lib/sessions.ts src/lib/db.ts src/lib/types.ts src/cli/migrate.ts tests/lib/sessions.test.ts tests/cli/migrate.test.ts
git commit -m "Give people revocable server-side sessions

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 3: The user principal, the session branch, and CSRF

**Files:**
- Modify: `src/lib/permissions.ts` (`users:write`), `src/api/middleware.ts` (`Principal` arm, session branch, `requireSameOrigin`), `src/lib/audit.ts` (`toAuditPrincipal` arm), `src/lib/types.ts` (`AuditEntry.principal` user shape)
- Test: `tests/api/user-principal.test.ts`

**Interfaces:**
- Consumes: `resolveSession`, `SESSION_COOKIE_NAME` (Task 2), `getUserById` (Task 1).
- Produces:

```ts
// src/lib/permissions.ts — Principal gains:
| { kind: 'user'; id: string; email: string; name: string; role: Role }
// Action gains 'users:write' (admin only)

// src/api/middleware.ts
export function requireSameOrigin(request: Request, principal: Principal): NextResponse<ApiErrorResponse> | null;
```

- [ ] **Step 1: Write the failing test**

`tests/api/user-principal.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { requireAuth, requireSameOrigin } from '../../src/api/middleware';
import { createUser, updateUser } from '../../src/lib/users';
import { createSession, SESSION_COOKIE_NAME } from '../../src/lib/sessions';
import { getCollection, createApiToken } from '../../src/lib/db';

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
});
```

- [ ] **Step 2: Run to verify failure, then implement**

`src/lib/permissions.ts`: add the `user` member to `Principal`; add `'users:write'` to `Action` and to `admin`'s grant list only.

`src/api/middleware.ts`: after the API-token branch in `requireAuth`, read the cookie (parse `request.headers.get('cookie')` for `SESSION_COOKIE_NAME`), `resolveSession`, `getUserById`, and require `user.active` — returning `{ kind: 'user', id: String(user._id), email: user.email, name: user.name, role: user.role }`. Then:

```ts
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * CSRF defence for cookie-authenticated mutations. A cookie is sent by the
 * browser automatically, so a cross-site page can trigger one; a Bearer token
 * is not, so token callers (CI, pipelines) are exempt — failing them over
 * CSRF would break integrations for no security gain. SameSite=Lax already
 * blocks cross-site form posts; this covers fetch.
 */
export function requireSameOrigin(request: Request, principal: Principal): NextResponse<ApiErrorResponse> | null {
  if (principal.kind !== 'user') return null;
  if (!MUTATING.has(request.method.toUpperCase())) return null;
  const origin = request.headers.get('origin');
  if (origin && origin === new URL(request.url).origin) return null;
  return jsonError('CSRF_ORIGIN_MISMATCH', 'Cross-origin request refused for a cookie-authenticated session', 403);
}
```

`src/lib/audit.ts`: `toAuditPrincipal` gains the `user` arm (`{ kind: 'user', id, name, role }` — email is identity, the audit log wants the human-readable name); widen `AuditEntry['principal']` in types accordingly.

- [ ] **Step 3: Full suite green (this is the task most likely to disturb existing tests — if any fail, the ordering of branches in `requireAuth` is wrong; fix the code, not the tests). Commit**

```bash
git add src/lib/permissions.ts src/api/middleware.ts src/lib/audit.ts src/lib/types.ts tests/api/user-principal.test.ts
git commit -m "Teach requireAuth about people, and guard cookie mutations

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 4: The auth routes

**Files:**
- Create: `src/api/auth.ts`
- Modify: `src/cli/templates.ts` (scaffold `${apiDir}/auth/[action]/route.ts`), `tsup.config.ts` (entry `'api/auth'`)
- Test: `tests/api/auth.test.ts`

**Interfaces:**
- Consumes: Tasks 1-3 in full.
- Produces: `POST` and `GET` handlers in `src/api/auth.ts` dispatching on the `action` route segment — one file, four behaviours, because Next needs one route file per path and a single `[action]` segment keeps the scaffold to one file. Actions: `login`, `logout`, `change-password` (POST); `me` (GET).

- [ ] **Step 1: Write the failing test**

`tests/api/auth.test.ts` — the load-bearing assertions are the uniform failures:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { POST, GET } from '../../src/api/auth';
import { createUser, updateUser } from '../../src/lib/users';
import { getCollection } from '../../src/lib/db';
import { SESSION_COOKIE_NAME, resolveSession } from '../../src/lib/sessions';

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
```

- [ ] **Step 2: Run to verify failure, then implement `src/api/auth.ts`**

One file, dispatching on `(await context.params).action`. Requirements the tests pin, plus two the tests cannot see:

- **Uniform failure**: a single `const invalid = () => jsonError('INVALID_CREDENTIALS', 'Invalid email or password', 401);` used for all three cases, and when the email is unknown, still run `verifyPassword` against a fixed dummy hash/salt so the timing does not advertise which emails exist. Comment that this is deliberate.
- **Cookie building**: one helper `sessionCookie(token, expiresAt)` producing `nbk_session=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=<n>` plus `; Secure` when `getEnvConfig().BLOGPANEL_SITE_URL` starts with `https://`. Logout uses the same helper with `Max-Age=0` and an empty value.
- `change-password` calls `requireAuth` first, refuses non-`user` principals with `403` (a master key has no password to change), verifies the current password, calls `setUserPassword`, then `revokeAllSessionsForUser(userId, currentToken)`.
- Every mutating action runs `requireSameOrigin` — the tests send `origin: https://site.test` for exactly this reason.

Scaffold in `src/cli/templates.ts`: `{ path: \`${apiDir}/auth/[action]/route.ts\`, content: \`export { GET, POST } from 'next-blogpanel/api/auth';\n\` }`. Add `'api/auth': 'src/api/auth.ts'` to tsup's first entry map.

- [ ] **Step 3: Full suite, then commit**

```bash
git add src/api/auth.ts src/cli/templates.ts tsup.config.ts tests/api/auth.test.ts
git commit -m "Let people sign in, sign out, and change their password

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 5: The users API

**Files:**
- Create: `src/api/users.ts`
- Modify: `src/cli/templates.ts` (scaffold `${apiDir}/users/route.ts`), `tsup.config.ts` (entry `'api/users'`)
- Test: `tests/api/users-route.test.ts`

**Interfaces:**
- Consumes: Tasks 1-3.
- Produces: `GET` (list), `POST` (create), `PUT` (update: role/active/profile), `DELETE` — **not implemented as a delete**: there is no delete route; deactivation is `PUT { active: false }`. A `POST` with `?action=reset-password` sets a new password. Every mutating handler calls `requireAuth` → `requirePermission(auth, 'users:write')` → `requireSameOrigin`, and audits.

- [ ] **Step 1: Write the failing test**

`tests/api/users-route.test.ts` — the security-shaped assertions matter most:

```ts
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
```

- [ ] **Step 2: Run to verify failure, then implement `src/api/users.ts`**

Handler shape follows `src/api/redirects.ts` exactly (auth → permission → same-origin → parse → act → audit). Specifics the tests pin: duplicate email is `409 EMAIL_EXISTS` (catch the driver's duplicate-key error rather than racing a pre-check); `PUT` revokes sessions whenever `active === false` **or** `role` changed; the last-active-admin guard uses `countActiveAdmins()` and refuses with `LAST_ACTIVE_ADMIN` when the target is the only active admin and the change would deactivate or demote them; `reset-password` requires `users:write` and revokes all of that user's sessions. Every mutation records audit with `action: 'users:write'`, `resource: { type: 'user', id, label: email }` (add `'user'` to `AuditEntry.resource.type` if it is a closed union).

Scaffold `${apiDir}/users/route.ts` exporting `GET, POST, PUT`; tsup entry `'api/users'`.

- [ ] **Step 3: Full suite (the route-enumeration test now covers these routes automatically), then commit**

```bash
git add src/api/users.ts src/lib/types.ts src/cli/templates.ts tsup.config.ts tests/api/users-route.test.ts
git commit -m "Manage people over the API, with revocation on every change

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 6: The login screen

**Files:**
- Modify: `src/admin/AdminLayout.tsx` (dual login), `src/admin/hooks.ts` (send cookies + tolerate no API key), `src/styles/admin.css` (login form additions)
- Test: `tests/admin/AdminLayout.login.test.tsx`

**Interfaces:**
- Consumes: `/auth/login` and `/auth/me` (Task 4).
- Produces: nothing later tasks import; it changes how the panel authenticates.

- [ ] **Step 1: Read `src/admin/AdminLayout.tsx:58-175` and `src/admin/hooks.ts` first.** Today: the panel reads `sessionStorage.blogpanel_api_key`, verifies by `GET {apiPath}/settings` with a Bearer header, and renders a single API-key form. That path must keep working untouched.

- [ ] **Step 2: Write the failing test**

`tests/admin/AdminLayout.login.test.tsx` (jsdom; follow `tests/admin/redirect-manager.test.tsx`'s fetch-mocking):

```tsx
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { AdminLayout } from '../../src/admin/AdminLayout';

afterEach(() => { cleanup(); vi.restoreAllMocks(); sessionStorage.clear(); });

const mockFetch = (impl: (url: string, init?: RequestInit) => unknown) =>
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => impl(String(url), init)));

describe('AdminLayout login', () => {
  it('shows email and password fields by default', async () => {
    mockFetch(() => new Response(null, { status: 401 }));
    render(<AdminLayout apiPath="/api/blog">child</AdminLayout>);
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    expect(screen.getByLabelText(/password/i)).toBeTruthy();
  });

  it('signs in by posting to /auth/login and then rendering the panel', async () => {
    let signedIn = false;
    mockFetch((url, init) => {
      if (url.endsWith('/auth/login') && init?.method === 'POST') { signedIn = true; return new Response('{"success":true}', { status: 200 }); }
      if (url.endsWith('/auth/me')) return new Response(JSON.stringify({ success: true, data: { email: 'p@x.com', name: 'Priya', role: 'admin' } }), { status: signedIn ? 200 : 401 });
      return new Response(null, { status: 401 });
    });
    render(<AdminLayout apiPath="/api/blog">panel-body</AdminLayout>);
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'p@x.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'a-long-enough-password' } });
    fireEvent.submit(screen.getByRole('button', { name: /sign in/i }).closest('form')!);
    await waitFor(() => expect(screen.getByText('panel-body')).toBeTruthy());
  });

  it('keeps the API-key path reachable behind a toggle', async () => {
    mockFetch(() => new Response(null, { status: 401 }));
    render(<AdminLayout apiPath="/api/blog">child</AdminLayout>);
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    fireEvent.click(screen.getByText(/api key/i));
    expect(screen.getByPlaceholderText(/api key/i)).toBeTruthy();
  });

  it('shows a generic error on failed login and stays logged out', async () => {
    mockFetch((url) => url.endsWith('/auth/login')
      ? new Response(JSON.stringify({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } }), { status: 401 })
      : new Response(null, { status: 401 }));
    render(<AdminLayout apiPath="/api/blog">panel-body</AdminLayout>);
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'p@x.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'wrong-but-long-enough' } });
    fireEvent.submit(screen.getByRole('button', { name: /sign in/i }).closest('form')!);
    await waitFor(() => expect(screen.getByText(/invalid email or password/i)).toBeTruthy());
    expect(screen.queryByText('panel-body')).toBeNull();
  });
});
```

- [ ] **Step 3: Implement.** On mount, try `GET {apiPath}/auth/me` first (cookies ride along automatically on same-origin fetches); if it 200s, the panel is authenticated as that user. Otherwise fall back to today's stored-API-key check, unchanged. The form renders email+password by default with a text button toggling to the existing API-key input. Sign-out calls `POST /auth/logout` when session-authenticated, and clears `sessionStorage` when key-authenticated. In `src/admin/hooks.ts`, ensure requests still work with **no** API key present (today the Authorization header is only set when a key exists — verify and keep that), and add `credentials: 'same-origin'` explicitly so the intent is visible even though it is the default.

- [ ] **Step 4: Full suite, then commit**

```bash
git add src/admin/AdminLayout.tsx src/admin/hooks.ts src/styles/admin.css tests/admin/AdminLayout.login.test.tsx
git commit -m "Sign people in with email and password, keys still welcome

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 7: The Users admin page

**Files:**
- Create: `src/admin/UserManager.tsx`
- Modify: `src/admin/index.ts`, `src/admin/AdminLayout.tsx` (nav item), `src/cli/templates.ts` (admin page scaffold), `src/styles/admin.css`
- Test: `tests/admin/user-manager.test.tsx`

**Interfaces:** Consumes the users API (Task 5) through `src/admin/hooks.ts`'s `api` helpers, the same way `RedirectManager` does — read that component first and follow its shape.

- [ ] **Step 1: Write the failing test** — `tests/admin/user-manager.test.tsx`, modelled on `tests/admin/redirect-manager.test.tsx`: the table lists users with email/name/role/status; creating a user shows the temporary password once with a copy control; deactivate sends `PUT { active: false }`; a `LAST_ACTIVE_ADMIN` error from the API renders visibly rather than silently failing.

- [ ] **Step 2: Implement `UserManager.tsx`** — fetch-on-mount table (email, name, role, status, last login), a create form (email, name, role select, generated-or-typed temporary password revealed once), per-row role select, deactivate/reactivate button with `confirm()`, and a "Reset password" action. Errors from the API render in the section's existing error style. Export from `src/admin/index.ts`.

- [ ] **Step 3: Nav + scaffold** — `AdminLayout`'s nav array gains `{ label: 'Users', href: \`${adminPath}/users\`, icon: '👥' }` before Settings; `templates.ts` gains the `${adminDir}/users/page.tsx` scaffold rendering `<UserManager />` (follow the Redirects page scaffold exactly, including the setup-module import the loop prepends). Note: the existing docs test asserting every nav item has a scaffolded page will fail otherwise — that is the guard working.

- [ ] **Step 4: Full suite, then commit**

```bash
git add src/admin/UserManager.tsx src/admin/index.ts src/admin/AdminLayout.tsx src/cli/templates.ts src/styles/admin.css tests/admin/user-manager.test.tsx
git commit -m "Give admins a page for managing people

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 8: The profile page

**Files:**
- Create: `src/admin/ProfilePage.tsx`
- Modify: `src/admin/index.ts`, `src/admin/AdminLayout.tsx` (nav item), `src/cli/templates.ts` (scaffold), `src/api/users.ts` (a self-service `PUT ?self=1` path), `src/styles/admin.css`
- Test: `tests/admin/profile-page.test.tsx`, additions to `tests/api/users-route.test.ts`

**Interfaces:**
- Consumes: `/auth/me`, `/auth/change-password` (Task 4); the users API (Task 5).
- Produces: the self-service update path — `PUT {apiPath}/users?self=1` updates **only** the caller's own `name`/`avatar`/`bio`/`url`, requires a `user` principal, and requires **no** `users:write` grant (an author must be able to edit their own byline). It must refuse any attempt to change `role` or `active` through this path.

- [ ] **Step 1: Write the failing API test first** (in `tests/api/users-route.test.ts`): a signed-in author can `PUT ?self=1` their own name; the same request carrying `role: 'admin'` changes the name and **not** the role; a master-key/Bearer caller gets 400 on `?self=1` (there is no "self" for a machine credential).

- [ ] **Step 2: Implement the self path in `src/api/users.ts`**, then the failing component test, then `ProfilePage.tsx`: two cards — Profile (name, avatar, bio, url; saves via `?self=1`) and Password (current + new; posts to `/auth/change-password`, with the minimum-length message surfaced from the API). Nav item `{ label: 'Profile', href: \`${adminPath}/profile\`, icon: '🙋' }`; scaffold `${adminDir}/profile/page.tsx`.

- [ ] **Step 3: Full suite, then commit**

```bash
git add src/admin/ProfilePage.tsx src/admin/index.ts src/admin/AdminLayout.tsx src/api/users.ts src/cli/templates.ts src/styles/admin.css tests/
git commit -m "Let people edit their own byline and password

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 9: Bylines and resync

**Files:**
- Modify: `src/lib/db.ts` (`createPost` byline snapshot), `src/api/users.ts` (resync action), `src/admin/UserManager.tsx` (resync button)
- Test: `tests/lib/bylines.test.ts`, additions to `tests/api/users-route.test.ts`

**Interfaces:**
- Consumes: `createPost(input, defaultAuthor?, principal?)` (existing, `src/lib/db.ts:208`), `getUserById` (Task 1), `revalidateBlogPaths` (part 1 of this train).
- Produces: `POST {apiPath}/users?action=resync-bylines&id=<userId>` → `{ updated: number }`.

- [ ] **Step 1: Write the failing byline test**

`tests/lib/bylines.test.ts`: a post created with a `user` principal takes its `author` from that user's profile (name/avatar/bio/url), overriding the settings default; a post created with a `token` or `master` principal keeps today's behaviour exactly (this is the regression pin); an explicit `input.author` still wins over everything (the existing precedence).

- [ ] **Step 2: Implement in `createPost`.** Today: `author: input.author || defaultAuthor || { name: 'Admin' }` (`src/lib/db.ts:252`). It becomes `input.author || userAuthor || defaultAuthor || { name: 'Admin' }`, where `userAuthor` is loaded only when `principal?.kind === 'user'` — one extra query on post creation only, and only for humans. Keep the existing comment style explaining the precedence.

- [ ] **Step 3: Write the failing resync test** (in `tests/api/users-route.test.ts`): create two posts owned by a user, change that user's name, call resync, assert both posts' `author.name` updated and the response reports `updated: 2`; posts owned by someone else are untouched; the action requires `users:write`.

- [ ] **Step 4: Implement resync** in `src/api/users.ts`: load the user, update every post whose `ownerId` equals that user's id, setting the `author` object from the current profile; audit it; fire `revalidateBlogPaths({ type: 'settings-changed' })` so affected pages regenerate (the coarse pattern is correct here — bylines appear on listings and post pages alike). Add the button to `UserManager.tsx` with a `confirm()` naming what it will rewrite.

- [ ] **Step 5: Full suite, then commit**

```bash
git add src/lib/db.ts src/api/users.ts src/admin/UserManager.tsx tests/
git commit -m "Take bylines from the person who wrote the post

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 10: Docs and final verification

**Files:**
- Modify: `docs/api.md` (auth + users endpoints, the third principal kind, CSRF rule, the 1.4.0 upgrade section), `docs/configuration.md` (accounts section: bootstrap, session lifetime, the rate-limiting deployment note), `docs/components.md` (`UserManager`, `ProfilePage`)

- [ ] **Step 1: Write the docs.** In each file's existing voice, and only claims the code supports: the four auth routes and their uniform failure; the users endpoints including that there is no delete; the `user` principal and how roles/ownership/audit already apply to it; the CSRF origin rule and the Bearer exemption; **the master key is the guaranteed way back in if the last admin account is lost**; sessions last 30 days and are revoked on deactivate/role-change/password-change; the first account is created by signing in with the master key; **scrypt makes `/auth/login` the one CPU-expensive route, so rate limiting is a deployment concern** (the spec's own risk note); and the upgrade carve-out — hand-upgraded installs need the `auth` and `users` route files scaffolded for any of this to exist.
- [ ] **Step 2: Final gates.** `pnpm typecheck && pnpm lint && pnpm test && pnpm build` all green; version still `1.3.0`; `git status --porcelain` shows only intended files (a pre-existing untracked `--force/` and `.superpowers/` are not yours).
- [ ] **Step 3: Commit**

```bash
git add docs/
git commit -m "Document team accounts

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

## Self-Review

**Spec coverage:** §1 data model → Tasks 1-2 (both collections, every field, both index sets). §2 crypto → Task 1 (parameters single-sourced, the do-not-unify comment, total `verifyPassword`). §3 auth routes → Task 4 (all four, uniform failure with the dummy-hash timing note, cookie flags incl. Secure-from-site-URL). §4 principal + CSRF → Task 3 (third arm, ordering after master/token, `requireSameOrigin` with the Bearer exemption, `users:write` admin-only, `toAuditPrincipal`). §5 admin surfaces → Tasks 6-8 (dual login preserving the key path, users page, profile page). §6 bylines → Task 9 (snapshot + explicit resync + revalidation). §7 migration → Task 2 (indexes, TTL) + Task 10 (upgrade carve-out). §8 error handling → Tasks 1 (total verify), 3 (inactive user), 4 (uniform failures, length messages); the best-effort `lastSeenAt` refresh is Task 2's "at most daily" write. §9 testing → distributed per task, every listed case placed.

**Placeholder scan:** Tasks 7 and 8 describe components by their required behaviour and name the exact existing component to model them on (`RedirectManager`, `redirect-manager.test.tsx`) rather than pasting ~150 lines of JSX that would be stale on contact — the same treatment Task 7 of the 1.2.0 plan used successfully. Every code-bearing step elsewhere carries real code. No TBDs.

**Type consistency:** `User`/`PublicUser`/`Session`, `hashPassword`/`verifyPassword`/`MIN_PASSWORD_LENGTH`, `createSession`/`resolveSession`/`revokeSession`/`revokeAllSessionsForUser`/`SESSION_COOKIE_NAME`/`SESSION_TTL_DAYS`, `createUser`/`getUserByEmail`/`getUserById`/`listUsers`/`updateUser`/`setUserPassword`/`countActiveAdmins`/`toPublicUser`, `requireSameOrigin`, and the `{ kind: 'user'; id; email; name; role }` shape are each defined once and referenced identically everywhere after. `users:write` is the single new action name throughout.
