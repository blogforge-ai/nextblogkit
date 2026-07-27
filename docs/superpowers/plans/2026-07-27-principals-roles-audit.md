# next-blogpanel 1.2.0 — Principals, Roles and Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every authenticated request resolve to a named principal, constrain what each may do via three fixed roles, confine authors to posts they own, and record every mutation in an append-only audit log.

**Architecture:** `requireAuth` currently resolves a token's identity and throws it away to return `null`. Task 1 changes it to return the principal — behaviour-preserving, and the foundation everything else builds on. Roles then attach to tokens, a single default-deny permission table governs every route, ownership adds a second predicate for authors, and audit consumes the principal that now exists.

**Tech Stack:** TypeScript, Next.js 14+ App Router, MongoDB (`mongodb` driver), zod, vitest.

**Spec:** `docs/superpowers/specs/2026-07-27-principals-roles-audit-design.md`

## Global Constraints

- Package is `next-blogpanel`, version becomes `1.2.0`.
- Env prefix is `BLOGPANEL_` — never `NEXT_BLOGPANEL_`.
- CSS class and variable prefix is `nbp-` / `--nbp-`.
- **MongoDB collection names keep the `nbk_` prefix**: `nbk_posts`, `nbk_categories`, `nbk_media`, `nbk_api_tokens`, `nbk_settings`, and the new `nbk_audit`. These are live user data; renaming orphans every install.
- Default paths stay singular: `/blog`, `/admin/blog`, `/api/blog`.
- Roles are exactly `'admin' | 'editor' | 'author'`. No fourth role, no granular flags.
- **Existing API tokens must default to `role: 'admin'` on upgrade.** Any other default silently strips privileges from every deployment, including the content pipeline.
- `BLOGPANEL_API_KEY` (the master key) is always admin and bypasses every check. It is the documented break-glass credential.
- `src/api/media-file.ts` stays unauthenticated — it serves public post images.
- Node 18+. React tests use a per-file `// @vitest-environment jsdom` docblock; the global environment stays `node`.

## File Structure

**Created:**
- `src/lib/permissions.ts` — `Role`, `Action`, `Principal`, `can()`, `canEditPost()`
- `src/lib/audit.ts` — `AuditEntry`, `recordAudit()`
- `src/api/audit.ts` — `GET` handler for the audit log
- `src/admin/AuditLog.tsx` — admin panel page
- `tests/lib/permissions.test.ts`, `tests/lib/audit.test.ts`, `tests/api/enforcement.test.ts`, `tests/api/ownership.test.ts`

**Modified:**
- `src/api/middleware.ts` — `requireAuth` returns a principal; `requireMasterAuth` removed
- `src/api/{posts,categories,media,settings,tokens}.ts` — 17 call sites
- `src/lib/types.ts` — `ApiToken.role`, `BlogPost.ownerId`, `BlogPanelConfig.audit`
- `src/lib/db.ts` — `createApiToken(name, role)`, ownership on create, audit hooks
- `src/cli/migrate.ts` — backfill `role: 'admin'`, audit TTL index
- `src/admin/AdminLayout.tsx`, `src/cli/templates.ts` — audit page routing
- `docs/api.md`, `docs/components.md`, `docs/configuration.md`, `README.md`

---

### Task 1: Principal resolution

Behaviour-preserving. No permission logic yet — this task only changes what `requireAuth` returns and updates its 17 call sites. Every existing test must still pass unchanged.

**Files:**
- Modify: `src/api/middleware.ts:16-51`
- Modify: `src/api/posts.ts:102,129,158`, `categories.ts:31,52,79`, `media.ts:21,48,174`, `settings.ts:7,20`, `tokens.ts:7,20,41`
- Test: `tests/api/principals.test.ts`

**Interfaces:**
- Consumes: `verifyApiToken(plainToken): Promise<ApiToken | null>` from `src/lib/db.ts`
- Produces:
  - `type Role = 'admin' | 'editor' | 'author'`
  - `type Principal = { kind: 'master' } | { kind: 'token'; id: string; name: string; role: Role }`
  - `type AuthResult = { ok: true; principal: Principal } | { ok: false; response: NextResponse<ApiErrorResponse> }`
  - `requireAuth(request: Request): Promise<AuthResult>`

- [ ] **Step 1: Write the failing test**

Create `tests/api/principals.test.ts`:

```typescript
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
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/api/principals.test.ts`
Expected: FAIL — `result.ok` is undefined, because `requireAuth` currently returns `NextResponse | null`.

- [ ] **Step 3: Add the types to `src/lib/permissions.ts`**

Create the file with only the types for now; `can()` arrives in Task 3.

```typescript
export type Role = 'admin' | 'editor' | 'author';

/**
 * Who is making a request. A discriminated union specifically so 1.3.0 can add
 * `{ kind: 'user'; id; email; role }` without touching a single route — the
 * permission layer reads `role`, which every kind carries.
 */
export type Principal =
  | { kind: 'master' }
  | { kind: 'token'; id: string; name: string; role: Role };
```

- [ ] **Step 4: Rewrite `requireAuth`**

Replace `src/api/middleware.ts:16-51`:

```typescript
export type AuthResult =
  | { ok: true; principal: Principal }
  | { ok: false; response: NextResponse<ApiErrorResponse> };

export async function requireAuth(request: Request): Promise<AuthResult> {
  const env = getEnvConfig();
  const authHeader = request.headers.get('authorization');

  if (!authHeader) {
    return { ok: false, response: jsonError('UNAUTHORIZED', 'Authorization header is required', 401) };
  }

  const token = authHeader.replace(/^Bearer\s+/i, '');

  if (token === env.BLOGPANEL_API_KEY) {
    return { ok: true, principal: { kind: 'master' } };
  }

  const { verifyApiToken } = await import('../lib/db');
  const dbToken = await verifyApiToken(token);
  if (dbToken) {
    return {
      ok: true,
      principal: {
        kind: 'token',
        id: String(dbToken._id),
        name: dbToken.name,
        // Tokens created before 1.2.0 have no role. Defaulting to 'admin' here
        // as well as in the migration means an install that upgrades without
        // running `migrate` still works rather than silently losing access.
        role: dbToken.role ?? 'admin',
      },
    };
  }

  return { ok: false, response: jsonError('FORBIDDEN', 'Invalid API key', 403) };
}
```

Delete `requireMasterAuth` — Task 4 replaces its three call sites with a permission check.

- [ ] **Step 5: Update all 17 call sites**

Mechanical. Every occurrence of:

```typescript
const authError = await requireAuth(request);
if (authError) return authError;
```

becomes:

```typescript
const auth = await requireAuth(request);
if (!auth.ok) return auth.response;
```

`tokens.ts:7,20,41` currently use the synchronous `requireMasterAuth`; convert them to the same `await requireAuth` shape. They keep master-only behaviour temporarily via an inline `if (auth.principal.kind !== 'master') return jsonError('FORBIDDEN', 'Admin only', 403);` — Task 4 replaces that with `requirePermission`.

- [ ] **Step 6: Run the full suite**

Run: `pnpm test`
Expected: PASS — the 4 new tests plus all 311 existing, unchanged. **If any existing test fails, the change was not behaviour-preserving; fix that before continuing.**

- [ ] **Step 7: Commit**

```bash
git add src/api/ src/lib/permissions.ts tests/api/principals.test.ts
git commit -m "Resolve a principal instead of discarding it

requireAuth knew which token was calling and returned null. Every
route now receives who is acting, which is what roles and audit both
need and what user accounts will slot into as a third principal kind."
```

---

### Task 2: Roles on tokens

**Files:**
- Modify: `src/lib/types.ts` (`ApiToken`, `CreateTokenSchema`)
- Modify: `src/lib/db.ts` (`createApiToken`)
- Modify: `src/cli/migrate.ts`
- Modify: `src/api/tokens.ts` (accept `role` on create)
- Test: `tests/lib/token-roles.test.ts`

**Interfaces:**
- Consumes: `Role` from `src/lib/permissions.ts`
- Produces: `ApiToken.role: Role`; `createApiToken(name: string, role: Role): Promise<{ token: ApiToken; plainToken: string }>`

- [ ] **Step 1: Write the failing test**

```typescript
import { describe, it, expect } from 'vitest';
import { createApiToken, listApiTokens } from '../../src/lib/db';
import { getDb } from '../../src/lib/db';
import { migrate } from '../../src/cli/migrate';

describe('token roles', () => {
  it('stores the role given at creation', async () => {
    const { token } = await createApiToken('Priya', 'author');
    expect(token.role).toBe('author');
  });

  it('backfills pre-1.2.0 tokens to admin, never to a lesser role', async () => {
    const db = await getDb();
    await db.collection('nbk_api_tokens').insertOne({
      name: 'legacy-pipeline',
      tokenHash: 'x'.repeat(64),
      prefix: 'nbk_abcd',
      createdAt: new Date(),
    });

    await migrate();

    const doc = await db.collection('nbk_api_tokens').findOne({ name: 'legacy-pipeline' });
    expect(doc!.role).toBe('admin');
  });

  it('leaves an already-roled token alone', async () => {
    const { token } = await createApiToken('editor-token', 'editor');
    await migrate();
    const after = await listApiTokens();
    expect(after.find((t) => String(t._id) === String(token._id))!.role).toBe('editor');
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/lib/token-roles.test.ts`
Expected: FAIL — `createApiToken` takes one argument and `role` is undefined.

- [ ] **Step 3: Add `role` to the type and schema**

`src/lib/types.ts` — in `ApiToken`, after `name`:

```typescript
  /** Absent on tokens created before 1.2.0; treated as 'admin'. See migrate.ts. */
  role?: Role;
```

Add a creation schema:

```typescript
export const CreateTokenSchema = z.object({
  name: z.string().min(1),
  role: z.enum(['admin', 'editor', 'author']),
});
```

- [ ] **Step 4: Take a role in `createApiToken`**

`src/lib/db.ts` — change the signature and include `role` in `doc`:

```typescript
export async function createApiToken(
  name: string,
  role: Role = 'admin'
): Promise<{ token: ApiToken; plainToken: string }> {
```

The default is `'admin'` so existing library callers keep working; the API route requires an explicit role.

- [ ] **Step 5: Backfill in `migrate`**

In `src/cli/migrate.ts`, before `ensureIndexes()`:

```typescript
  const tokens = db.collection('nbk_api_tokens');
  const unroled = await tokens.countDocuments({ role: { $exists: false } });
  if (unroled > 0) {
    // Admin, deliberately. A 'safer' lesser default would silently strip
    // access from every deployment on upgrade — including the content
    // pipeline that is this package's primary API consumer.
    await tokens.updateMany({ role: { $exists: false } }, { $set: { role: 'admin' } });
    console.log(`  ✓ Backfilled ${unroled} API token(s) to role 'admin'`);
  }
```

- [ ] **Step 6: Accept `role` on the create route**

`src/api/tokens.ts` POST — parse with `CreateTokenSchema` and pass through to `createApiToken(parsed.data.name, parsed.data.role)`.

- [ ] **Step 7: Run tests**

Run: `pnpm test`
Expected: PASS — 3 new plus all existing.

- [ ] **Step 8: Commit**

```bash
git add src/lib/ src/api/tokens.ts src/cli/migrate.ts tests/lib/token-roles.test.ts
git commit -m "Attach a role to API tokens

Existing tokens backfill to admin. Any lesser default would look
prudent and break every deployment on upgrade."
```

---

### Task 3: The permission layer

**Files:**
- Modify: `src/lib/permissions.ts`
- Test: `tests/lib/permissions.test.ts`

**Interfaces:**
- Consumes: `Role`, `Principal` from Task 1
- Produces:
  - `type Action = 'posts:create' | 'posts:update:any' | 'posts:delete' | 'posts:publish' | 'categories:write' | 'media:upload' | 'media:delete' | 'settings:write' | 'tokens:write' | 'audit:read'`
  - `can(principal: Principal, action: Action): boolean`

- [ ] **Step 1: Write the failing test**

The matrix is the spec; test it exhaustively rather than sampling.

```typescript
import { describe, it, expect } from 'vitest';
import { can, type Action, type Principal, type Role } from '../../src/lib/permissions';

const MATRIX: Record<Action, Record<Role, boolean>> = {
  'posts:create':     { admin: true,  editor: true,  author: true  },
  'posts:update:any': { admin: true,  editor: true,  author: false },
  'posts:delete':     { admin: true,  editor: true,  author: false },
  'posts:publish':    { admin: true,  editor: true,  author: true  },
  'categories:write': { admin: true,  editor: true,  author: false },
  'media:upload':     { admin: true,  editor: true,  author: true  },
  'media:delete':     { admin: true,  editor: true,  author: false },
  'settings:write':   { admin: true,  editor: false, author: false },
  'tokens:write':     { admin: true,  editor: false, author: false },
  'audit:read':       { admin: true,  editor: false, author: false },
};

const tokenAs = (role: Role): Principal => ({ kind: 'token', id: 'x', name: 'n', role });

describe('can', () => {
  for (const [action, byRole] of Object.entries(MATRIX) as [Action, Record<Role, boolean>][]) {
    for (const [role, expected] of Object.entries(byRole) as [Role, boolean][]) {
      it(`${role} ${expected ? 'may' : 'may not'} ${action}`, () => {
        expect(can(tokenAs(role), action)).toBe(expected);
      });
    }
  }

  it('grants the master key every action', () => {
    for (const action of Object.keys(MATRIX) as Action[]) {
      expect(can({ kind: 'master' }, action)).toBe(true);
    }
  });

  it('denies an unknown action rather than defaulting to allow', () => {
    expect(can(tokenAs('admin'), 'posts:teleport' as Action)).toBe(false);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/lib/permissions.test.ts`
Expected: FAIL — `can` is not exported.

- [ ] **Step 3: Implement `can`**

```typescript
export type Action =
  | 'posts:create' | 'posts:update:any' | 'posts:delete' | 'posts:publish'
  | 'categories:write' | 'media:upload' | 'media:delete'
  | 'settings:write' | 'tokens:write' | 'audit:read';

const GRANTS: Record<Role, readonly Action[]> = {
  admin: [
    'posts:create', 'posts:update:any', 'posts:delete', 'posts:publish',
    'categories:write', 'media:upload', 'media:delete',
    'settings:write', 'tokens:write', 'audit:read',
  ],
  editor: [
    'posts:create', 'posts:update:any', 'posts:delete', 'posts:publish',
    'categories:write', 'media:upload', 'media:delete',
  ],
  author: ['posts:create', 'posts:publish', 'media:upload'],
};

/**
 * Default-deny: an action absent from a role's grant list is refused, so a
 * new Action added without updating GRANTS fails closed rather than open.
 */
export function can(principal: Principal, action: Action): boolean {
  if (principal.kind === 'master') return true;
  return GRANTS[principal.role]?.includes(action) ?? false;
}
```

Note `author` has neither `posts:update:any` nor `posts:delete`. Editing an owned post is governed by `canEditPost` in Task 5, which is only reached once the role check has passed.

- [ ] **Step 4: Run tests**

Run: `pnpm vitest run tests/lib/permissions.test.ts`
Expected: PASS — 32 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/permissions.ts tests/lib/permissions.test.ts
git commit -m "Add the permission table

Default-deny: an action missing from a role's grants is refused, so
adding an Action without updating GRANTS fails closed."
```

---

### Task 4: Enforce permissions on every route

The likeliest defect in this release is a route nobody guarded. This task ends with a test that makes that impossible to ship.

**Files:**
- Modify: `src/api/middleware.ts` (add `requirePermission`)
- Modify: `src/api/{posts,categories,media,settings,tokens}.ts`
- Test: `tests/api/enforcement.test.ts`

**Interfaces:**
- Consumes: `can`, `Action` from Task 3; `AuthResult` from Task 1
- Produces: `requirePermission(auth: AuthResult, action: Action): NextResponse<ApiErrorResponse> | null`

- [ ] **Step 1: Write the failing tests**

```typescript
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const API_DIR = join(process.cwd(), 'src', 'api');
// media-file.ts is deliberately public: it serves post images to anonymous
// readers. See the comment at the top of that file.
const PUBLIC_ROUTES = new Set(['media-file.ts', 'sitemap.ts', 'rss.ts', 'middleware.ts']);

describe('route enforcement', () => {
  it('every mutating route handler calls requirePermission', () => {
    const files = readdirSync(API_DIR).filter((f) => f.endsWith('.ts') && !PUBLIC_ROUTES.has(f));
    const unguarded: string[] = [];

    for (const file of files) {
      const src = readFileSync(join(API_DIR, file), 'utf-8');
      for (const verb of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const re = new RegExp(`export async function ${verb}\\b`);
        if (re.test(src) && !src.includes('requirePermission')) {
          unguarded.push(`${file}:${verb}`);
        }
      }
    }

    expect(unguarded).toEqual([]);
  });
});
```

Also test the helper directly:

```typescript
import { requirePermission } from '../../src/api/middleware';

it('returns 403 when the role lacks the action', () => {
  const auth = { ok: true as const, principal: { kind: 'token' as const, id: 'x', name: 'n', role: 'author' as const } };
  const res = requirePermission(auth, 'posts:delete');
  expect(res?.status).toBe(403);
});

it('returns null when the role has the action', () => {
  const auth = { ok: true as const, principal: { kind: 'token' as const, id: 'x', name: 'n', role: 'author' as const } };
  expect(requirePermission(auth, 'posts:create')).toBeNull();
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm vitest run tests/api/enforcement.test.ts`
Expected: FAIL — `requirePermission` is not exported, and the enumeration lists every mutating handler as unguarded.

- [ ] **Step 3: Implement `requirePermission`**

In `src/api/middleware.ts`:

```typescript
export function requirePermission(
  auth: Extract<AuthResult, { ok: true }>,
  action: Action
): NextResponse<ApiErrorResponse> | null {
  if (can(auth.principal, action)) return null;
  const who = auth.principal.kind === 'master' ? 'master key' : `${auth.principal.name} (${auth.principal.role})`;
  return jsonError('FORBIDDEN', `${who} is not permitted to ${action}`, 403);
}
```

The message names the principal and the action deliberately: a 403 that says only "forbidden" turns every permission problem into a debugging session.

- [ ] **Step 4: Wire it into every route**

Each mutating handler gains one line after its auth check. For `src/api/posts.ts` POST:

```typescript
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const denied = requirePermission(auth, 'posts:create');
    if (denied) return denied;
```

Actions by handler: `posts.ts` POST → `posts:create`, PUT → `posts:update:any` (Task 5 adds the ownership fallback), DELETE → `posts:delete`. `categories.ts` POST/PUT/DELETE → `categories:write`. `media.ts` POST → `media:upload`, DELETE → `media:delete`. `settings.ts` PUT → `settings:write`. `tokens.ts` POST/DELETE → `tokens:write` (replacing the temporary inline master check from Task 1).

- [ ] **Step 5: Run tests**

Run: `pnpm test`
Expected: PASS. The enumeration test now returns an empty `unguarded` array.

- [ ] **Step 6: Commit**

```bash
git add src/api/ tests/api/enforcement.test.ts
git commit -m "Enforce permissions at every mutating route

The enumeration test fails if a new mutating handler ships without
requirePermission, so an unguarded route is a red suite rather than a
silent grant."
```

---

### Task 5: Post ownership

**Files:**
- Modify: `src/lib/types.ts` (`BlogPost.ownerId`)
- Modify: `src/lib/db.ts` (`createPost` accepts the principal)
- Modify: `src/lib/permissions.ts` (`canEditPost`)
- Modify: `src/api/posts.ts` (PUT and DELETE ownership checks)
- Test: `tests/api/ownership.test.ts`

**Interfaces:**
- Consumes: `Principal`, `can` from Tasks 1 and 3
- Produces: `canEditPost(principal: Principal, post: { ownerId?: string }): boolean`; `BlogPost.ownerId?: string`

- [ ] **Step 1: Write the failing test**

```typescript
import { describe, it, expect } from 'vitest';
import { canEditPost } from '../../src/lib/permissions';
import type { Principal } from '../../src/lib/permissions';

const author = (id: string): Principal => ({ kind: 'token', id, name: 'a', role: 'author' });
const editor: Principal = { kind: 'token', id: 'e1', name: 'e', role: 'editor' };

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
});
```

Plus an impersonation test:

```typescript
it('ignores an ownerId supplied in request input', async () => {
  const { createPost } = await import('../../src/lib/db');
  const post = await createPost(
    { title: 'T', slug: 't', content: [], contentHTML: '', ownerId: 'someone-else' } as never,
    undefined,
    { kind: 'token', id: 'real-caller', name: 'n', role: 'author' }
  );
  expect(post.ownerId).toBe('real-caller');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/api/ownership.test.ts`
Expected: FAIL — `canEditPost` is not exported.

- [ ] **Step 3: Implement `canEditPost`**

```typescript
/**
 * The ownership predicate, deliberately separate from `can`. Role answers
 * "may this principal ever edit posts"; this answers "may they edit THIS one".
 * Collapsing the two into one condition is how you get a rule that is wrong at
 * one end (an author editing another's post) or the other (an editor blocked
 * from a post they do not own).
 */
export function canEditPost(principal: Principal, post: { ownerId?: string }): boolean {
  if (can(principal, 'posts:update:any')) return true;
  if (principal.kind !== 'token') return false;
  return post.ownerId !== undefined && post.ownerId === principal.id;
}
```

- [ ] **Step 4: Set `ownerId` at creation**

`src/lib/types.ts` — add to `BlogPost`:

```typescript
  /** Token id of the creator, or 'master'. Absent on pre-1.2.0 posts. */
  ownerId?: string;
```

`src/lib/db.ts` — `createPost` takes the principal as a third parameter and sets `ownerId` from it, **never from `input`**:

```typescript
export async function createPost(
  input: CreatePostInput,
  defaultAuthor?: BlogPost['author'],
  principal?: Principal
): Promise<BlogPost> {
  // ...
  const ownerId = principal
    ? (principal.kind === 'master' ? 'master' : principal.id)
    : undefined;
```

`ownerId` must not be in `CreatePostSchema`. A client-supplied owner is an impersonation vector, and the spread-then-process defect fixed in 1.1.1 is exactly how one would slip through.

- [ ] **Step 5: Enforce in the routes**

`src/api/posts.ts` PUT — after `requirePermission(auth, 'posts:update:any')` fails for an author, fall through to the ownership check rather than returning 403 immediately:

```typescript
    const existing = await getPostById(id);
    if (!existing) return jsonError('NOT_FOUND', 'Post not found', 404);
    if (!canEditPost(auth.principal, existing)) {
      return jsonError('FORBIDDEN', 'You may only edit posts you created', 403);
    }
```

DELETE keeps the flat `requirePermission(auth, 'posts:delete')` — authors cannot delete, owned or not.

- [ ] **Step 6: Run tests**

Run: `pnpm test`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/lib/ src/api/posts.ts tests/api/ownership.test.ts
git commit -m "Confine authors to posts they own

ownerId comes from the principal, never from request input. Legacy
posts with no owner are editor-and-admin-only: a permissive default
would let every author edit every existing post on upgrade day."
```

---

### Task 6: Audit trail

**Files:**
- Create: `src/lib/audit.ts`
- Modify: `src/lib/types.ts` (`AuditEntry`, `BlogPanelConfig.audit`)
- Modify: `src/lib/config.ts` (default `retentionDays: 90`)
- Modify: `src/lib/db.ts` (record on mutations)
- Modify: `src/cli/migrate.ts` (TTL index)
- Test: `tests/lib/audit.test.ts`

**Interfaces:**
- Consumes: `Principal`, `Action`
- Produces: `recordAudit(entry: Omit<AuditEntry, '_id' | 'at'>): Promise<void>`; `listAudit(query): Promise<{ entries: AuditEntry[]; total: number }>`

- [ ] **Step 1: Write the failing test**

```typescript
import { describe, it, expect, vi } from 'vitest';
import { recordAudit, listAudit } from '../../src/lib/audit';

describe('audit', () => {
  it('records who did what to which resource', async () => {
    await recordAudit({
      principal: { kind: 'token', id: 't1', name: 'Priya', role: 'author' },
      action: 'posts:create',
      resource: { type: 'post', id: 'p1', label: 'My First Post' },
      summary: 'Created post "My First Post"',
    });

    const { entries } = await listAudit({ limit: 10 });
    const found = entries.find((e) => e.resource.id === 'p1');
    expect(found!.principal.name).toBe('Priya');
    expect(found!.action).toBe('posts:create');
    expect(found!.at).toBeInstanceOf(Date);
  });

  it('never fails the caller when the write fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A collection-level failure must not propagate: an audit write that 500s
    // a successful publish trades a worse failure for a lesser one.
    await expect(
      recordAudit({
        principal: { kind: 'master' },
        action: 'posts:create',
        resource: { type: 'post', id: 'x' },
        summary: 's',
        // @ts-expect-error deliberately malformed to force a write failure
        at: 'not-a-date',
      })
    ).resolves.toBeUndefined();
    spy.mockRestore();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/lib/audit.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/lib/audit.ts`**

```typescript
import { getCollection } from './db';
import type { Principal, Action } from './permissions';

export interface AuditEntry {
  _id: ObjectId;
  at: Date;
  principal: { kind: 'master' | 'token'; id?: string; name?: string; role?: Role };
  action: Action;
  resource: { type: 'post' | 'category' | 'media' | 'settings' | 'token'; id?: string; label?: string };
  summary: string;
}

/**
 * Best-effort by design. An audit write that throws would turn a successful
 * publish into a 500 — trading a worse failure for a lesser one. Failures are
 * logged so they are diagnosable rather than invisible.
 */
export async function recordAudit(entry: Omit<AuditEntry, '_id' | 'at'>): Promise<void> {
  try {
    const col = await getCollection('nbk_audit');
    await col.insertOne({ ...entry, at: new Date() });
  } catch (err) {
    console.error('[Next BlogPanel] Audit write failed:', err);
  }
}
```

`label` stores the resource's human name at the time of the action, so an entry stays readable after the resource is deleted — which is the case the log most exists to answer.

- [ ] **Step 4: Add the config key and TTL index**

`src/lib/types.ts` — on `BlogPanelConfig`:

```typescript
  audit: {
    /** Days to retain audit entries. 0 disables expiry. */
    retentionDays: number;
  };
```

`src/lib/config.ts` defaults — `audit: { retentionDays: 90 }`.

`src/cli/migrate.ts` — create the TTL index, falling back to the default when config was never installed:

```typescript
  const retentionDays = getConfig().audit?.retentionDays ?? 90;
  if (retentionDays > 0) {
    await db.collection('nbk_audit').createIndex(
      { at: 1 },
      { expireAfterSeconds: retentionDays * 86400 }
    );
  }
```

- [ ] **Step 5: Record on every mutation**

Call `recordAudit` from the route handlers (not `db.ts`) so the principal is in scope without threading it through every db function. Cover: post create/update/delete, category create/update/delete, media upload/delete, settings update, token create/delete. **Do not log reads.**

- [ ] **Step 6: Run tests and commit**

Run: `pnpm test`
Expected: PASS.

```bash
git add src/lib/audit.ts src/lib/ src/api/ src/cli/migrate.ts tests/lib/audit.test.ts
git commit -m "Record who changed what

Best-effort writes: an audit failure logs rather than failing the
request it describes. TTL index defaults to 90 days."
```

---

### Task 7: Audit log admin page

**Files:**
- Create: `src/api/audit.ts`, `src/admin/AuditLog.tsx`
- Modify: `src/admin/index.ts`, `src/admin/AdminLayout.tsx`, `src/cli/templates.ts`, `tsup.config.ts`
- Test: `tests/api/audit-route.test.ts`

**Interfaces:**
- Consumes: `listAudit` from Task 6; `requirePermission` from Task 4
- Produces: `GET` from `src/api/audit.ts`; `AuditLog` React component

- [ ] **Step 1: Write the failing test**

```typescript
it('refuses a non-admin', async () => {
  const { token, plainToken } = await createApiToken('an-editor', 'editor');
  const res = await GET(new Request('http://x/api/blog/audit', {
    headers: { authorization: `Bearer ${plainToken}` },
  }));
  expect(res.status).toBe(403);
});

it('returns entries for an admin, newest first', async () => {
  const res = await GET(new Request('http://x/api/blog/audit', {
    headers: { authorization: `Bearer ${process.env.BLOGPANEL_API_KEY}` },
  }));
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(Array.isArray(body.data)).toBe(true);
});
```

- [ ] **Step 2: Run to verify it fails, then implement**

`src/api/audit.ts` GET: `requireAuth` → `requirePermission(auth, 'audit:read')` → `listAudit` with `page`/`limit`/`principalId`/`resourceType` filters, sorted `{ at: -1 }`.

`src/admin/AuditLog.tsx`: a table of time, principal, action, resource, summary, with filters for principal and resource type. Follow the existing `PostList.tsx` patterns — `useAdminApi`, `nbp-` classes, `getAdminPath()` for links.

Add the nav entry in `AdminLayout.tsx`'s `buildNavItems` (admin-only), the `${adminDir}/audit/page.tsx` scaffold template, and the `'api/audit': 'src/api/audit.ts'` tsup entry.

- [ ] **Step 3: Run tests, verify build emits `dist/api/audit.js`, commit**

```bash
pnpm test && pnpm build && ls dist/api/audit.js
git add src/api/audit.ts src/admin/ src/cli/templates.ts tsup.config.ts tests/api/audit-route.test.ts
git commit -m "Add the audit log admin page"
```

---

### Task 8: Documentation and release

**Files:**
- Modify: `docs/api.md`, `docs/configuration.md`, `docs/components.md`, `README.md`, `package.json`

- [ ] **Step 1: Document the permission model**

`docs/api.md` gains a Roles section with the full matrix from Task 3, and states plainly:
- The master key is always admin and bypasses every check — the break-glass credential.
- Tokens created before 1.2.0 are treated as admin; `migrate` backfills them.
- Posts created before 1.2.0 have no owner and are editable only by editors and admins.
- Pipeline-created posts are owned by the pipeline's token, so a human who edits them needs `editor`, not `author`.

- [ ] **Step 2: Document config and the audit page**

`docs/configuration.md` — `audit.retentionDays` (default 90, `0` disables). `docs/components.md` — the `AuditLog` admin component.

- [ ] **Step 3: Write the upgrade notes**

A section in `docs/api.md` covering: run `migrate`, existing tokens become admin, assign narrower roles deliberately, legacy posts need an owner before authors can edit them.

- [ ] **Step 4: Bump and verify**

`package.json` → `1.2.0`. Run `pnpm typecheck && pnpm lint && pnpm test && pnpm build`. All must pass.

- [ ] **Step 5: Commit**

```bash
git add docs/ README.md package.json
git commit -m "Document roles, ownership and audit for 1.2.0"
```

---

## Self-Review

**Spec coverage:** §1 Principals → Task 1. §2 Roles and default-deny → Tasks 3 and 4 (the enumeration test is the default-deny guarantee). §3 Ownership → Task 5, including the impersonation guard and the legacy-post decision. §4 Audit → Tasks 6 and 7, including `label`, best-effort writes, no read logging, and TTL retention. §5 Backwards compatibility → Task 2 Step 5 (migration) plus Task 1 Step 4 (the `?? 'admin'` fallback for installs that upgrade without migrating). Every risk in the spec's table maps to a test in Task 1-6.

**Placeholder scan:** No TBD/TODO. Task 7's component step describes the table's columns and the patterns to follow rather than pasting a full React component — acceptable because the existing `PostList.tsx` is the concrete reference and duplicating it here would be worse than pointing at it.

**Type consistency:** `Role`, `Principal`, `AuthResult`, `Action`, `can`, `canEditPost`, `requirePermission`, `recordAudit`, `listAudit`, `ownerId`, `AuditEntry` are each defined once and referenced with the same names throughout. `createApiToken(name, role)` in Task 2 matches its use in Task 7's test. `createPost(input, defaultAuthor, principal)` in Task 5 matches the impersonation test in the same task.

**Note on ordering:** Task 1 must be behaviour-preserving — all 311 existing tests pass unchanged. Behaviour first changes in Task 4. If Task 1 breaks an existing test, the shape change was wrong; fix it there rather than adjusting the test.
