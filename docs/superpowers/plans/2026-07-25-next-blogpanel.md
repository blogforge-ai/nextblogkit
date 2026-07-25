# next-blogpanel 1.0.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rename `nextblogkit` to `next-blogpanel@1.0.0`, make the URL path options actually work, replace Cloudflare R2 with a zero-setup MongoDB GridFS default, and cap stored images at 2MB through forced compression rather than rejection.

**Architecture:** Four defects share one root cause — configuration keys that look authoritative and are never read. Each is fixed by making the declared key the single source of truth: `blogPath`/`adminPath`/`apiPath` drive scaffolding and runtime links, `StorageProvider` becomes a real dispatch point with a GridFS implementation, and `editor.maxImageSize` drives a compression ladder in the image pipeline. The rename is mechanical and lands first because it touches every file.

**Tech Stack:** TypeScript, Next.js 14+ App Router, MongoDB (`mongodb` driver, including `GridFSBucket`), sharp, TipTap, tsup, vitest.

**Spec:** `docs/superpowers/specs/2026-07-25-next-blogpanel-design.md`

## Global Constraints

- Package name is `next-blogpanel`. Version is `1.0.0`.
- Env prefix is `BLOGPANEL_` — **never** `NEXT_BLOGPANEL_` (avoids adjacency to Next.js's client-exposing `NEXT_PUBLIC_` convention).
- CSS class and variable prefix is `nbp-` / `--nbp-`.
- **MongoDB collection names keep the `nbk_` prefix: `nbk_posts`, `nbk_categories`, `nbk_media`, `nbk_api_tokens`, `nbk_settings`.** These are live user data, not brand surface. Renaming them orphans every existing install's content. A blanket `nbk` find-and-replace WILL break this — see Task 2. (`nbk_settings` at `db.ts:344,361` was missed in the first draft of this constraint and survived Task 2 only because the replacement rules target `nbk-` with a hyphen. Any future rule touching `nbk_` must account for all five.)
- **Issued API tokens keep the `nbk_` prefix** (`db.ts:381`, documented at `SettingsPage.tsx:264`). Changing the generator would not invalidate existing tokens — validation is hash-based — but the prefix is user-visible credential surface and is deliberately out of scope for 1.0.0. Recorded as a known brand leak, not a defect.
- Public component names (`BlogCard`, `BlogPostPage`, `BlogListPage`, …) are unchanged. They describe blogs, not the brand.
- Default paths stay singular: `basePath: '/blog'`, `adminPath: '/admin/blog'`, `apiPath: '/api/blog'`.
- `editor.maxImageSize` = 2MB governs the **stored** result, enforced by compression. `editor.maxUploadSize` = 10MB governs **ingest**, enforced by rejection. Never swap these.
- Node 18+, Next.js 14+ App Router only.

## Spec Gap Found During Planning

The spec's rename table did not cover MongoDB collection names (`db.ts:41,50,54,57`). They are deliberately excluded from the rename and this is now recorded in Global Constraints above. No spec change needed — the constraint is additive and preserves user data.

## File Structure

**Created:**
- `vitest.config.ts` — test runner config
- `tests/cli/templates.test.ts` — path derivation
- `tests/lib/storage.test.ts` — provider selection + GridFS round-trip
- `tests/lib/image.test.ts` — compression ladder
- `tests/cli/migrate.test.ts` — schema migration idempotency
- `src/api/media-file.ts` — public GridFS streaming route
- `docs/configuration.md`, `docs/components.md`, `docs/api.md`, `docs/theming.md`, `docs/storage.md`, `docs/migrating-from-nextblogkit.md`

**Modified:**
- Every file under `src/` (rename, Task 2)
- `src/cli/templates.ts` — derive paths and contents from options
- `src/admin/hooks.ts` — add `setAdminPath`/`getAdminPath`
- `src/admin/{AdminLayout,Dashboard,PostList,PostEditor,SettingsPage}.tsx` — consume configured paths
- `src/lib/storage.ts` — `getStorageProvider()`, `GridFSStorageProvider`
- `src/lib/image.ts` — compression ladder, `StorageProvider` interface typing, awaited derivatives
- `src/lib/types.ts` — `BlogPanelConfig`, `Media.storageKey`, `Media.provider`, `editor.maxUploadSize`
- `src/lib/config.ts` — env schema, `maxImageSize: 2MB`, `maxUploadSize: 10MB`
- `src/lib/db.ts` — index on `storageKey`
- `src/api/media.ts` — provider dispatch, size gates, error mapping
- `src/cli/migrate.ts` — `r2Key` → `storageKey` migration
- `package.json`, `tsup.config.ts`, `README.md`

---

### Task 1: Test infrastructure

Nothing downstream can be written test-first without this. No production code changes.

**Files:**
- Create: `vitest.config.ts`
- Create: `tests/setup.ts`
- Modify: `package.json` (devDependencies, scripts)

**Interfaces:**
- Consumes: nothing
- Produces: `pnpm test` runs vitest; `mongodb-memory-server` available to tests via `globalThis.__MONGO_URI__`

- [ ] **Step 1: Install test dependencies**

```bash
pnpm add -D vitest@^1.3.0 mongodb-memory-server@^9.1.6
```

- [ ] **Step 2: Create `vitest.config.ts`**

```typescript
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    testTimeout: 30000,
    include: ['tests/**/*.test.ts'],
  },
});
```

`testTimeout` is 30s because `mongodb-memory-server` downloads a MongoDB binary on first run.

- [ ] **Step 3: Create `tests/setup.ts`**

```typescript
import { MongoMemoryServer } from 'mongodb-memory-server';
import { beforeAll, afterAll } from 'vitest';

let mongo: MongoMemoryServer | undefined;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.BLOGPANEL_MONGODB_URI = mongo.getUri();
  process.env.BLOGPANEL_MONGODB_DB = 'blogpanel_test';
  process.env.BLOGPANEL_API_KEY = 'test-api-key-that-is-at-least-32-characters-long';
});

afterAll(async () => {
  await mongo?.stop();
});
```

Note the env vars already use the post-rename `BLOGPANEL_` prefix — Task 2 renames the source to match, so this file needs no follow-up edit.

- [ ] **Step 4: Add a smoke test at `tests/setup.test.ts`**

```typescript
import { describe, it, expect } from 'vitest';

describe('test harness', () => {
  it('provides a mongo URI and api key', () => {
    expect(process.env.BLOGPANEL_MONGODB_URI).toMatch(/^mongodb:\/\//);
    expect(process.env.BLOGPANEL_API_KEY!.length).toBeGreaterThanOrEqual(32);
  });
});
```

- [ ] **Step 5: Run it**

Run: `pnpm test`
Expected: PASS, 1 test. First run is slow (binary download).

- [ ] **Step 6: Commit**

```bash
git add vitest.config.ts tests/ package.json pnpm-lock.yaml
git commit -m "test: add vitest and mongodb-memory-server harness"
```

---

### Task 2: Rename to next-blogpanel

Mechanical and repo-wide. Verified by grep assertions plus typecheck and build, not unit tests.

**Files:**
- Modify: every file under `src/`, plus `package.json`

**Interfaces:**
- Consumes: nothing
- Produces: `BlogPanelConfig` type (was `NextBlogKitConfig`); env vars `BLOGPANEL_MONGODB_URI`, `BLOGPANEL_MONGODB_DB`, `BLOGPANEL_API_KEY`, `BLOGPANEL_SITE_URL`, `BLOGPANEL_SITE_NAME`, `BLOGPANEL_R2_*`; CSS prefix `nbp-`/`--nbp-`; import specifier `next-blogpanel/*`

- [ ] **Step 1: Read this warning before running anything**

`src/lib/db.ts` uses `nbk_posts`, `nbk_categories`, `nbk_media`, `nbk_api_tokens` as **MongoDB collection names**. These are live user data. The replacements below target `nbk-` (hyphen) and the single literal `nbk_api_key`, and deliberately never match `nbk_posts` and friends. Do not add a `nbk_` → `blogpanel_` rule.

- [ ] **Step 2: Run the ordered replacement script**

Order matters — longer and more specific patterns run first.

```bash
FILES=$(git ls-files 'src/*' | grep -E '\.(ts|tsx|css)$')

# 1. Config type name (before the generic NextBlogKit rule)
perl -pi -e 's/NextBlogKitConfig/BlogPanelConfig/g' $FILES
# 2. Env var prefix
perl -pi -e 's/NEXTBLOGKIT_/BLOGPANEL_/g' $FILES
# 3. Log prefix (before the generic nextblogkit rule)
perl -pi -e 's/\[nextblogkit\]/[blogpanel]/g' $FILES
# 4. Package name: import specifiers, config filename, CLI name
perl -pi -e 's/nextblogkit/next-blogpanel/g' $FILES
# 5. Remaining display-name strings (console output, CSS comments, sidebar <h2>)
perl -pi -e 's/NextBlogKit/Next BlogPanel/g' $FILES
# 6. CSS class and variable prefix — hyphen only, never touches nbk_ collections
perl -pi -e 's/nbk-/nbp-/g' $FILES
# 7. sessionStorage key
perl -pi -e 's/nbk_api_key/blogpanel_api_key/g' $FILES
```

- [ ] **Step 3: Verify collection names survived**

Run:
```bash
grep -rn "nbk_posts\|nbk_categories\|nbk_media\|nbk_api_tokens" src/lib/db.ts | wc -l
```
Expected: `8` or more (they appear in `ensureIndexes` and every CRUD function). **If this is 0, the collection names were clobbered — `git checkout src/` and restart from Step 2.**

- [ ] **Step 4: Verify no old brand identifiers remain**

Run:
```bash
grep -rn "nextblogkit\|NextBlogKit\|NEXTBLOGKIT_\|nbk-\|nbk_api_key" src/ | grep -v "nbk_posts\|nbk_categories\|nbk_media\|nbk_api_tokens"
```
Expected: no output.

- [ ] **Step 5: Update `package.json`**

Set `"name": "next-blogpanel"`, `"version": "1.0.0"`, and:

```json
  "description": "A drop-in blog engine for Next.js — admin panel, block editor, SEO, and media, all backed by your own MongoDB.",
  "repository": {
    "type": "git",
    "url": "https://github.com/butterblogs/next-blogpanel"
  },
  "keywords": ["nextjs", "blog", "blog-engine", "cms", "seo", "editor", "tiptap", "mongodb", "gridfs"],
  "bin": {
    "next-blogpanel": "./dist/cli/index.cjs"
  },
```

`cloudflare-r2` is removed from keywords; R2 is no longer the headline storage.

- [ ] **Step 6: Typecheck and build**

Run: `pnpm typecheck && pnpm build`
Expected: both succeed with no errors.

- [ ] **Step 7: Run tests**

Run: `pnpm test`
Expected: PASS (the Task 1 smoke test still passes — it already used `BLOGPANEL_` names).

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "refactor!: rename nextblogkit to next-blogpanel

Env prefix BLOGPANEL_ (not NEXT_BLOGPANEL_, which reads as
client-exposed next to Next.js's NEXT_PUBLIC_ convention).
CSS prefix nbp-. MongoDB collection names keep nbk_ because
they are live user data."
```

---

### Task 3: Derive scaffolded paths from CLI options

`src/cli/templates.ts` hardcodes all 19 paths and embeds `/blog` and `/api/blog` inside template contents, so `--blog-path /blogs` produces a config saying `/blogs` and folders saying `/blog`.

**Files:**
- Modify: `src/cli/templates.ts` (all 19 template entries)
- Test: `tests/cli/templates.test.ts`

**Interfaces:**
- Consumes: `getTemplates(options: TemplateOptions): Template[]` where `TemplateOptions = { blogPath: string; adminPath: string; apiPath: string }` (existing signature, `templates.ts:6-10`)
- Produces: same signature; every returned `path` and `content` derives from the options

- [ ] **Step 1: Write the failing test**

Create `tests/cli/templates.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { getTemplates } from '../../src/cli/templates';

const CUSTOM = { blogPath: '/blogs', adminPath: '/admin/blogs', apiPath: '/api/blogs' };
const DEFAULT = { blogPath: '/blog', adminPath: '/admin/blog', apiPath: '/api/blog' };

describe('getTemplates', () => {
  it('derives scaffold file paths from options', () => {
    const paths = getTemplates(CUSTOM).map((t) => t.path);
    expect(paths).toContain('blogs/page.tsx');
    expect(paths).toContain('blogs/[slug]/page.tsx');
    expect(paths).toContain('admin/blogs/settings/page.tsx');
    expect(paths).toContain('api/blogs/posts/route.ts');
  });

  it('leaves no default path behind when options are custom', () => {
    for (const t of getTemplates(CUSTOM)) {
      expect(t.path.startsWith('blog/')).toBe(false);
      expect(t.path.startsWith('admin/blog/')).toBe(false);
      expect(t.path.startsWith('api/blog/')).toBe(false);
    }
  });

  it('derives link and fetch paths inside template contents', () => {
    for (const t of getTemplates(CUSTOM)) {
      expect(t.content).not.toContain('"/blog"');
      expect(t.content).not.toContain('"/api/blog"');
      expect(t.content).not.toContain('/admin/blog');
    }
    const listPage = getTemplates(CUSTOM).find((t) => t.path === 'blogs/page.tsx')!;
    expect(listPage.content).toContain('basePath="/blogs"');
    expect(listPage.content).toContain('apiPath="/api/blogs"');
  });

  it('still produces the documented defaults', () => {
    const paths = getTemplates(DEFAULT).map((t) => t.path);
    expect(paths).toContain('blog/page.tsx');
    expect(paths).toContain('admin/blog/page.tsx');
    expect(paths).toContain('api/blog/posts/route.ts');
  });

  it('tolerates paths with or without leading and trailing slashes', () => {
    const paths = getTemplates({ blogPath: 'writing/', adminPath: '/admin/writing', apiPath: 'api/writing' })
      .map((t) => t.path);
    expect(paths).toContain('writing/page.tsx');
    expect(paths).toContain('admin/writing/page.tsx');
    expect(paths).toContain('api/writing/posts/route.ts');
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/cli/templates.test.ts`
Expected: FAIL — received `blog/page.tsx` where `blogs/page.tsx` was expected.

- [ ] **Step 3: Add the path helper at the top of `src/cli/templates.ts`**

```typescript
/** Strips leading and trailing slashes so a URL path can be used as a directory under app/. */
function toDir(urlPath: string): string {
  return urlPath.replace(/^\/+/, '').replace(/\/+$/, '');
}

/** Normalises a URL path to a single leading slash and no trailing slash. */
function toUrl(urlPath: string): string {
  return '/' + toDir(urlPath);
}
```

- [ ] **Step 4: Convert every template entry to use them**

Inside `getTemplates`, destructure once at the top:

```typescript
export function getTemplates(options: TemplateOptions): Template[] {
  const blogDir = toDir(options.blogPath);
  const adminDir = toDir(options.adminPath);
  const apiDir = toDir(options.apiPath);
  const blogUrl = toUrl(options.blogPath);
  const adminUrl = toUrl(options.adminPath);
  const apiUrl = toUrl(options.apiPath);

  return [
    // ...
  ];
}
```

Then rewrite each entry. Every `path` becomes a template literal, and every hardcoded URL inside `content` becomes an interpolation. The list page is representative — apply the same treatment to all 19:

```typescript
    {
      path: `${blogDir}/page.tsx`,
      content: `import { BlogCard, BlogSearch, Pagination, CategoryList } from 'next-blogpanel/components';
import { listPosts, listCategories } from 'next-blogpanel/lib';

interface Props {
  searchParams: Promise<{ page?: string; category?: string; q?: string }>;
}

export default async function Blog({ searchParams }: Props) {
  const params = await searchParams;
  const page = parseInt(params.page || '1', 10);

  const [{ posts, total }, categories] = await Promise.all([
    listPosts({
      page,
      limit: 10,
      status: 'published',
      category: params.category || undefined,
      search: params.q || undefined,
      sortBy: 'publishedAt',
      sortOrder: 'desc',
    }),
    listCategories(),
  ]);

  const totalPages = Math.ceil(total / 10);

  return (
    <div className="nbp-blog-list">
      <div className="nbp-blog-header">
        <BlogSearch apiPath="${apiUrl}" />
      </div>

      <div className="nbp-blog-layout">
        <div className="nbp-blog-main">
          {posts.length === 0 ? (
            <div className="nbp-empty-state">
              <p>No posts found.</p>
            </div>
          ) : (
            <div className="nbp-posts-grid">
              {posts.map((post) => (
                <BlogCard
                  key={String(post._id || post.slug)}
                  post={JSON.parse(JSON.stringify(post))}
                  basePath="${blogUrl}"
                />
              ))}
            </div>
          )}

          {totalPages > 1 && (
            <Pagination
              currentPage={page}
              totalPages={totalPages}
              basePath="${blogUrl}"
              category={params.category}
            />
          )}
        </div>

        {categories.length > 0 && (
          <aside className="nbp-blog-sidebar">
            <CategoryList
              categories={JSON.parse(JSON.stringify(categories))}
              activeCategory={params.category}
              basePath="${blogUrl}"
            />
          </aside>
        )}
      </div>
    </div>
  );
}
`,
    },
```

The admin layout entry additionally passes the paths into `AdminLayout` so the runtime picks them up (this is what Task 4 consumes):

```typescript
    {
      path: `${adminDir}/layout.tsx`,
      content: `import { AdminLayout } from 'next-blogpanel/admin';
import 'next-blogpanel/styles/admin.css';

export default function AdminBlogLayout({ children }: { children: React.ReactNode }) {
  return (
    <AdminLayout adminPath="${adminUrl}" apiPath="${apiUrl}" basePath="${blogUrl}">
      {children}
    </AdminLayout>
  );
}
`,
    },
```

API route entries take the same shape, e.g. `` path: `${apiDir}/posts/route.ts` ``.

- [ ] **Step 5: Run tests to verify they pass**

Run: `pnpm vitest run tests/cli/templates.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 6: Add the `init` collision warning**

In `src/cli/init.ts`, after the `appDir` check at line 37, insert:

```typescript
  // Warn when a previous init used different paths — the old tree is left orphaned.
  const knownDefaults = ['blog', 'admin/blog', 'api/blog'];
  const chosen = [options.blogPath, options.adminPath, options.apiPath].map((p) =>
    p.replace(/^\/+/, '').replace(/\/+$/, '')
  );
  for (const [i, def] of knownDefaults.entries()) {
    if (chosen[i] !== def && fs.existsSync(path.join(appDir, def))) {
      console.log(`  ⚠ Found an existing app/${def}/ from a previous init.`);
      console.log(`    You are scaffolding to app/${chosen[i]}/ — remove the old folder when ready.`);
    }
  }
```

- [ ] **Step 7: Verify build**

Run: `pnpm typecheck && pnpm build`
Expected: both succeed.

- [ ] **Step 8: Commit**

```bash
git add src/cli/templates.ts src/cli/init.ts tests/cli/templates.test.ts
git commit -m "fix: derive scaffolded paths from CLI options

--blog-path /blogs previously wrote basePath: '/blogs' into the
config while scaffolding app/blog/. Paths and template contents
now both derive from the options, so the two cannot disagree."
```

---

### Task 4: Honour adminPath at runtime

`AdminLayout.tsx:14-21` derives its nav from `adminPath`, but nine links elsewhere hardcode `/admin/blog`. Setting a custom `adminPath` yields a working sidebar and 404s on every button.

**Files:**
- Modify: `src/admin/hooks.ts:5-18`
- Modify: `src/admin/AdminLayout.tsx:25-38`
- Modify: `src/admin/Dashboard.tsx:99,120,135,138`
- Modify: `src/admin/PostList.tsx:97,151,196,211`
- Modify: `src/admin/PostEditor.tsx:120`
- Modify: `src/admin/SettingsPage.tsx:263,289`

**Interfaces:**
- Consumes: `setApiBase(path: string): void`, `setBasePath(path: string): void`, `getBasePath(): string` (existing, `hooks.ts:8-18`)
- Produces: `setAdminPath(path: string): void`, `getAdminPath(): string`, `getApiBase(): string` — all exported from `src/admin/hooks.ts`

- [ ] **Step 1: Add the admin path accessors to `src/admin/hooks.ts`**

Replace lines 5-18 with:

```typescript
let _apiBase = '/api/blog';
let _basePath = '/blog';
let _adminPath = '/admin/blog';

export function setApiBase(path: string) {
  _apiBase = path;
}

export function setBasePath(path: string) {
  _basePath = path;
}

export function setAdminPath(path: string) {
  _adminPath = path;
}

export function getBasePath(): string {
  return _basePath;
}

export function getAdminPath(): string {
  return _adminPath;
}
```

- [ ] **Step 2: Export `getApiBase` from the same file**

`getApiBase` exists at `hooks.ts:25` but is module-private. Change its declaration to `export function getApiBase(): string {` — `SettingsPage` needs it in Step 6.

- [ ] **Step 3: Set the admin path in `AdminLayout`**

In `src/admin/AdminLayout.tsx`, extend the existing effect at lines 34-38:

```typescript
  useEffect(() => {
    if (apiPath) {
      setApiBase(apiPath);
    }
    if (basePath) {
      setBasePath(basePath);
    }
    if (adminPath) {
      setAdminPath(adminPath);
    }
  }, [apiPath, basePath, adminPath]);
```

Add `setAdminPath` to the import from `./hooks`.

- [ ] **Step 4: Replace the hardcoded links in `Dashboard.tsx`**

Import `getAdminPath` from `./hooks`, then inside the component add `const adminPath = getAdminPath();` and rewrite the four links:

```tsx
<a href={`${adminPath}/${post._id}/edit`} className="nbp-post-link">   // was /admin/blog/${post._id}/edit  (lines 99, 120)
<a href={`${adminPath}/new`} className="nbp-btn nbp-btn-primary">      // was /admin/blog/new             (line 135)
<a href={`${adminPath}/media`} className="nbp-btn nbp-btn-secondary">  // was /admin/blog/media           (line 138)
```

- [ ] **Step 5: Replace the hardcoded links in `PostList.tsx` and `PostEditor.tsx`**

`PostList.tsx` — import `getAdminPath`, add `const adminPath = getAdminPath();`, then:

```tsx
<a href={`${adminPath}/new`} className="nbp-btn nbp-btn-primary">        // lines 97, 151
<a href={`${adminPath}/${post._id}/edit`} className="nbp-post-title-link">  // line 196
<a href={`${adminPath}/${post._id}/edit`} className="nbp-btn nbp-btn-sm">   // line 211
```

`PostEditor.tsx:120` — inside the save handler:

```typescript
          window.location.href = `${getAdminPath()}/${res.data._id}/edit`;
```

- [ ] **Step 6: Build the sample curl from the configured API base in `SettingsPage.tsx`**

Import `getApiBase` from `./hooks`, then replace lines 263 and 289:

```typescript
  const sampleCurl = `curl -X POST https://yoursite.com${getApiBase()}/posts \\`;
```

```tsx
          <h3 style={{ fontSize: '0.938rem', fontWeight: 600, marginBottom: '0.75rem' }}>
            Create Post — POST {getApiBase()}/posts
          </h3>
```

- [ ] **Step 7: Verify no hardcoded admin links remain**

Run:
```bash
grep -rn "/admin/blog\|'/api/blog'\|\"/api/blog\"" src/admin/ | grep -v "= '/admin/blog'" | grep -v "= '/api/blog'"
```
Expected: no output. (The two `grep -v` exclusions preserve the intentional defaults in `hooks.ts` and the `AdminLayout` prop default.)

- [ ] **Step 8: Typecheck and build**

Run: `pnpm typecheck && pnpm build`
Expected: both succeed.

- [ ] **Step 9: Commit**

```bash
git add src/admin/
git commit -m "fix: honour configured adminPath throughout the admin panel

AdminLayout derived its nav from adminPath while nine links in
Dashboard, PostList and PostEditor hardcoded /admin/blog, so a
custom adminPath gave a working sidebar and 404s everywhere else."
```

---

### Task 5: GridFS storage provider and dispatch

`StorageProvider` is declared at `storage.ts:23-27` and nothing dispatches through it; `api/media.ts:79,129` constructs `R2StorageProvider` directly.

**Files:**
- Modify: `src/lib/storage.ts`
- Modify: `src/lib/config.ts` (env schema: add `BLOGPANEL_STORAGE`)
- Test: `tests/lib/storage.test.ts`

**Interfaces:**
- Consumes: `getDb(): Promise<Db>` from `src/lib/db.ts:23`; `getConfig(): BlogPanelConfig` from `src/lib/config.ts:128`; existing `StorageProvider`, `MediaUploadResult`, `StorageObject` interfaces
- Produces:
  - `getStorageProvider(): StorageProvider`
  - `class GridFSStorageProvider implements StorageProvider`
  - `StorageProvider.name: 'gridfs' | 'r2'` — new readonly interface member (consumed by Task 9)
  - `GRIDFS_BUCKET = 'media'` (exported const, used by Task 6)
  - `generateKey(filename: string): string` — exported, prefix changed from `blog/` to `media/`
  - `resetEnvCache(): void` from `src/lib/config.ts` — test-only, never called from production paths

- [ ] **Step 1: Write the failing test**

Create `tests/lib/storage.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getStorageProvider, GridFSStorageProvider, R2StorageProvider } from '../../src/lib/storage';
import { resetEnvCache } from '../../src/lib/config';

const R2_VARS = {
  BLOGPANEL_R2_ACCOUNT_ID: 'acct',
  BLOGPANEL_R2_ACCESS_KEY: 'key',
  BLOGPANEL_R2_SECRET_KEY: 'secret',
  BLOGPANEL_R2_BUCKET: 'bucket',
  BLOGPANEL_R2_PUBLIC_URL: 'https://media.example.com',
};

function clearR2() {
  for (const k of Object.keys(R2_VARS)) delete process.env[k];
  delete process.env.BLOGPANEL_STORAGE;
  resetEnvCache();
}

describe('getStorageProvider', () => {
  beforeEach(clearR2);
  afterEach(clearR2);

  it('falls back to GridFS when R2 is not configured', () => {
    expect(getStorageProvider()).toBeInstanceOf(GridFSStorageProvider);
  });

  it('selects R2 when every R2 variable is present', () => {
    Object.assign(process.env, R2_VARS);
    expect(getStorageProvider()).toBeInstanceOf(R2StorageProvider);
  });

  it('selects GridFS when R2 is only partially configured', () => {
    process.env.BLOGPANEL_R2_ACCOUNT_ID = 'acct';
    expect(getStorageProvider()).toBeInstanceOf(GridFSStorageProvider);
  });

  it('honours the BLOGPANEL_STORAGE override', () => {
    Object.assign(process.env, R2_VARS);
    process.env.BLOGPANEL_STORAGE = 'gridfs';
    expect(getStorageProvider()).toBeInstanceOf(GridFSStorageProvider);
  });
});

describe('GridFSStorageProvider', () => {
  it('round-trips upload, list and delete', async () => {
    const provider = new GridFSStorageProvider();
    const body = Buffer.from('hello gridfs');

    const uploaded = await provider.upload(body, 'photo.webp', 'image/webp');
    expect(uploaded.key).toMatch(/^media\/\d{4}\/\d{2}\/[0-9a-f]+-photo\.webp$/);
    expect(uploaded.size).toBe(body.length);
    expect(uploaded.contentType).toBe('image/webp');

    const listed = await provider.list();
    expect(listed.map((o) => o.key)).toContain(uploaded.key);

    await provider.delete(uploaded.key);
    const after = await provider.list();
    expect(after.map((o) => o.key)).not.toContain(uploaded.key);
  });

  it('deleting a missing key resolves without throwing', async () => {
    const provider = new GridFSStorageProvider();
    await expect(provider.delete('media/2020/01/deadbeef-gone.webp')).resolves.toBeUndefined();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/lib/storage.test.ts`
Expected: FAIL — `getStorageProvider is not a function`.

- [ ] **Step 3: Add `BLOGPANEL_STORAGE` to the env schema**

In `src/lib/config.ts`, inside `envSchema` after the R2 block (line 17):

```typescript
  // Optional — force a storage backend regardless of what is configured
  BLOGPANEL_STORAGE: z.enum(['gridfs', 'r2']).optional(),
```

`getEnvConfig` caches at `config.ts:26-29`, so tests that mutate `process.env` between cases need a way to invalidate it. Export a reset:

```typescript
/** Test-only: invalidates the cached env so a later getEnvConfig() re-parses process.env. */
export function resetEnvCache(): void {
  cachedEnv = null;
}
```

**Do not call this from `getStorageProvider()` or any other production path.** A getter that clears a global cache as a side effect would re-parse and re-validate the whole env with zod on every upload, and makes the cache useless. The tests call it directly in `beforeEach` instead — add `resetEnvCache()` to the `clearR2()` helper in the test file above.

- [ ] **Step 4: Export `generateKey` and change its prefix**

In `src/lib/storage.ts`, line 53-60 — the `blog/` prefix is storage layout, not a route:

```typescript
export function generateKey(filename: string): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const uuid = randomUUID().split('-')[0];
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase();
  return `media/${year}/${month}/${uuid}-${safeName}`;
}
```

Also update the `list()` default prefix at line 108 from `'blog/'` to `'media/'`.

- [ ] **Step 5: Implement `GridFSStorageProvider`**

Append to `src/lib/storage.ts`:

```typescript
import { GridFSBucket } from 'mongodb';
import { getDb } from './db';
import { getConfig } from './config';

export const GRIDFS_BUCKET = 'media';

export class GridFSStorageProvider implements StorageProvider {
  private async bucket(): Promise<GridFSBucket> {
    const db = await getDb();
    return new GridFSBucket(db, { bucketName: GRIDFS_BUCKET });
  }

  async upload(
    file: Buffer,
    filename: string,
    contentType: string
  ): Promise<MediaUploadResult> {
    const bucket = await this.bucket();
    const key = generateKey(filename);

    await new Promise<void>((resolve, reject) => {
      const stream = bucket.openUploadStream(key, { contentType });
      stream.on('error', reject);
      stream.on('finish', () => resolve());
      stream.end(file);
    });

    const { apiPath } = getConfig();
    return {
      key,
      url: `${apiPath}/media/file/${key}`,
      size: file.length,
      contentType,
    };
  }

  async delete(key: string): Promise<void> {
    const bucket = await this.bucket();
    const files = await bucket.find({ filename: key }).toArray();
    for (const file of files) {
      await bucket.delete(file._id);
    }
  }

  async list(prefix?: string): Promise<StorageObject[]> {
    const bucket = await this.bucket();
    const pattern = new RegExp('^' + (prefix || 'media/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const files = await bucket.find({ filename: { $regex: pattern } }).toArray();

    return files.map((f) => ({
      key: f.filename,
      size: f.length,
      lastModified: f.uploadDate,
    }));
  }
}
```

`delete` iterates rather than assuming one match, and resolves silently on zero matches — deleting an already-gone object is not an error.

- [ ] **Step 6: Implement `getStorageProvider`**

```typescript
export function getStorageProvider(): StorageProvider {
  const env = getEnvConfig();

  if (env.BLOGPANEL_STORAGE === 'gridfs') return new GridFSStorageProvider();
  if (env.BLOGPANEL_STORAGE === 'r2') return new R2StorageProvider();

  return isR2Configured() ? new R2StorageProvider() : new GridFSStorageProvider();
}
```

- [ ] **Step 6b: Give `StorageProvider` a `name`**

Task 9 has to record which backend stored each object. It must not infer that from the URL shape — the provider knows its own identity, so it declares it. Add to the interface at `storage.ts:23`:

```typescript
export interface StorageProvider {
  readonly name: 'gridfs' | 'r2';
  upload(file: Buffer, filename: string, contentType: string): Promise<MediaUploadResult>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<StorageObject[]>;
}
```

Then `readonly name = 'r2' as const;` on `R2StorageProvider` and `readonly name = 'gridfs' as const;` on `GridFSStorageProvider`.

Add to the provider-selection describe block in the test file:

```typescript
  it('each provider reports its own name', () => {
    expect(new GridFSStorageProvider().name).toBe('gridfs');
    expect(new R2StorageProvider().name).toBe('r2');
  });
```

- [ ] **Step 7: Run tests to verify they pass**

Run: `pnpm vitest run tests/lib/storage.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 8: Commit**

```bash
git add src/lib/storage.ts src/lib/config.ts tests/lib/storage.test.ts
git commit -m "feat: add GridFS storage provider and real provider dispatch

StorageProvider was a decorative interface — api/media.ts always
constructed R2 directly. getStorageProvider() now picks GridFS by
default so a fresh install can upload with no storage account."
```

---

### Task 6: Public media streaming route

GridFS objects need a public URL. This route is deliberately unauthenticated and therefore carries the SVG hardening.

**Files:**
- Create: `src/api/media-file.ts`
- Modify: `src/cli/templates.ts` (one new template entry)
- Modify: `tsup.config.ts` (one new entry point)
- Modify: `package.json` (exports map already covers `./api/*` — verify only)

**Interfaces:**
- Consumes: `getDb()` from `src/lib/db.ts:23`; `GRIDFS_BUCKET` from `src/lib/storage.ts`
- Produces: `GET(request: Request, context: { params: Promise<{ key: string[] }> }): Promise<Response>` exported from `src/api/media-file.ts`

- [ ] **Step 1: Create `src/api/media-file.ts`**

```typescript
import { GridFSBucket } from 'mongodb';
import { getDb } from '../lib/db';
import { GRIDFS_BUCKET } from '../lib/storage';

/**
 * Public, unauthenticated read route for GridFS-backed media.
 *
 * Images are public assets referenced from published posts, so this route has
 * no auth check by design — every *other* media operation stays behind
 * requireAuth. Do not "fix" this by adding requireAuth; it would break every
 * <img> on the public blog.
 *
 * Because objects are served from the application's own origin (unlike R2,
 * which serves from a separate host), an uploaded SVG carrying <script> would
 * otherwise be same-origin stored XSS. The CSP and nosniff headers below
 * neutralise script execution without dropping SVG support.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ key: string[] }> }
): Promise<Response> {
  const { key } = await context.params;
  const objectKey = key.join('/');

  const db = await getDb();
  const bucket = new GridFSBucket(db, { bucketName: GRIDFS_BUCKET });

  const files = await bucket.find({ filename: objectKey }).limit(1).toArray();
  const file = files[0];
  if (!file) {
    return new Response('Not found', { status: 404 });
  }

  const contentType = file.contentType || 'application/octet-stream';
  const stream = bucket.openDownloadStream(file._id) as unknown as ReadableStream;

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(file.length),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': 'inline',
    },
  });
}
```

- [ ] **Step 2: Add the scaffolded route to `src/cli/templates.ts`**

In the API routes section, after the `media/route.ts` entry:

```typescript
    {
      path: `${apiDir}/media/file/[...key]/route.ts`,
      content: `export { GET } from 'next-blogpanel/api/media-file';
`,
    },
```

This does not collide with `${apiDir}/media/route.ts` — `/api/blog/media` and `/api/blog/media/file/a/b` are distinct Next.js routes.

- [ ] **Step 3: Add the tsup entry point**

In `tsup.config.ts`, in the first config block's `entry` map, after `'api/media'`:

```typescript
      'api/media-file': 'src/api/media-file.ts',
```

- [ ] **Step 4: Extend the templates test**

Append to `tests/cli/templates.test.ts` inside the `getTemplates` describe:

```typescript
  it('scaffolds the public media file route under the configured api path', () => {
    const paths = getTemplates(CUSTOM).map((t) => t.path);
    expect(paths).toContain('api/blogs/media/file/[...key]/route.ts');
  });
```

- [ ] **Step 5: Run tests**

Run: `pnpm vitest run tests/cli/templates.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 6: Build and confirm the entry point emits**

Run: `pnpm build && ls dist/api/media-file.js dist/api/media-file.d.ts`
Expected: both files exist.

- [ ] **Step 7: Commit**

```bash
git add src/api/media-file.ts src/cli/templates.ts tsup.config.ts tests/cli/templates.test.ts
git commit -m "feat: add public GridFS media streaming route

Unauthenticated by design (public post images). Ships CSP sandbox
and nosniff headers because same-origin serving makes an uploaded
SVG a stored-XSS vector, which R2's separate host had contained."
```

---

### Task 7: Migrate r2Key to storageKey

**Files:**
- Modify: `src/lib/types.ts:56,71` (`MediaSchema`, `Media`)
- Modify: `src/lib/db.ts:57` (index)
- Modify: `src/cli/migrate.ts`
- Test: `tests/cli/migrate.test.ts`

**Interfaces:**
- Consumes: `getDb()` from `src/lib/db.ts:23`
- Produces: `Media.storageKey: string`, `Media.provider: 'gridfs' | 'r2'`; `migrate(): Promise<void>` from `src/cli/migrate.ts` is idempotent

- [ ] **Step 1: Write the failing test**

Create `tests/cli/migrate.test.ts`:

```typescript
import { describe, it, expect, beforeEach } from 'vitest';
import { getDb } from '../../src/lib/db';
import { migrate } from '../../src/cli/migrate';

describe('migrate', () => {
  beforeEach(async () => {
    const db = await getDb();
    await db.collection('nbk_media').deleteMany({});
    await db.collection('nbk_media').dropIndexes().catch(() => {});
  });

  it('renames r2Key to storageKey and backfills provider', async () => {
    const db = await getDb();
    await db.collection('nbk_media').insertOne({
      filename: 'old.webp',
      originalName: 'old.png',
      mimeType: 'image/webp',
      size: 1234,
      r2Key: 'blog/2025/01/abc-old.webp',
      url: 'https://media.example.com/blog/2025/01/abc-old.webp',
      createdAt: new Date(),
    });

    await migrate();

    const doc = await db.collection('nbk_media').findOne({ filename: 'old.webp' });
    expect(doc!.storageKey).toBe('blog/2025/01/abc-old.webp');
    expect(doc!.provider).toBe('r2');
    expect(doc!.r2Key).toBeUndefined();
  });

  it('is idempotent — a second run changes nothing', async () => {
    const db = await getDb();
    await db.collection('nbk_media').insertOne({
      filename: 'old.webp',
      r2Key: 'blog/2025/01/abc-old.webp',
      createdAt: new Date(),
    });

    await migrate();
    const first = await db.collection('nbk_media').findOne({ filename: 'old.webp' });
    await migrate();
    const second = await db.collection('nbk_media').findOne({ filename: 'old.webp' });

    expect(second).toEqual(first);
  });

  it('leaves already-migrated documents untouched', async () => {
    const db = await getDb();
    await db.collection('nbk_media').insertOne({
      filename: 'new.webp',
      storageKey: 'media/2026/07/def-new.webp',
      provider: 'gridfs',
      createdAt: new Date(),
    });

    await migrate();

    const doc = await db.collection('nbk_media').findOne({ filename: 'new.webp' });
    expect(doc!.provider).toBe('gridfs');
    expect(doc!.storageKey).toBe('media/2026/07/def-new.webp');
  });

  it('creates a unique index on storageKey', async () => {
    await migrate();
    const db = await getDb();
    const indexes = await db.collection('nbk_media').indexes();
    const idx = indexes.find((i) => i.key.storageKey === 1);
    expect(idx).toBeDefined();
    expect(idx!.unique).toBe(true);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/cli/migrate.test.ts`
Expected: FAIL — `storageKey` is undefined.

- [ ] **Step 3: Update the types**

In `src/lib/types.ts`, `MediaSchema` (line 56) — replace `r2Key: z.string(),` with:

```typescript
  storageKey: z.string(),
  provider: z.enum(['gridfs', 'r2']),
```

`Media` interface (line 71) — replace `r2Key: string;` with:

```typescript
  storageKey: string;
  provider: 'gridfs' | 'r2';
```

- [ ] **Step 4: Update the index in `src/lib/db.ts:57`**

```typescript
  await media.createIndex({ storageKey: 1 }, { unique: true });
```

- [ ] **Step 5: Write the migration in `src/cli/migrate.ts`**

Add before the existing `ensureIndexes()` call, and make sure `migrate` is exported:

```typescript
export async function migrate(): Promise<void> {
  console.log('');
  console.log('  Next BlogPanel — Database Migration');
  console.log('');

  const db = await getDb();
  const media = db.collection('nbk_media');

  // 0.7.x → 1.0.0: r2Key became storageKey, and provider records the backend.
  const legacy = await media.countDocuments({ r2Key: { $exists: true } });
  if (legacy > 0) {
    await media.updateMany({ r2Key: { $exists: true } }, [
      { $set: { storageKey: '$r2Key', provider: 'r2' } },
      { $unset: 'r2Key' },
    ]);
    console.log(`  ✓ Migrated ${legacy} media record(s): r2Key → storageKey`);
  }

  // Drop the superseded index if a previous version created it.
  await media.dropIndex('r2Key_1').catch(() => {});

  await ensureIndexes();
  console.log('  ✓ Indexes created');
  console.log('');
}
```

Import `getDb` and `ensureIndexes` from `../lib/db`. The `$unset` aggregation stage requires MongoDB 4.2+, which is already implied by the `mongodb@^6` driver.

- [ ] **Step 6: Run tests to verify they pass**

Run: `pnpm vitest run tests/cli/migrate.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 7: Typecheck — and expect it to fail**

Run: `pnpm typecheck`
Expected: exactly two errors, both in `src/api/media.ts` (lines 102 and 130), referencing `r2Key`. **This is the planned intermediate state**; Task 9 fixes them.

`pnpm build` fails here too, and for the same reason: `tsup.config.ts` sets `dts: true` and declares `api/media` as an entry point, so the declaration build type-checks that file and reports the identical two errors. Both commands stay red from the end of this task until Task 9 Step 7 clears them.

Errors in any file other than `src/api/media.ts` mean the rename reached somewhere unintended — stop and investigate rather than continuing.

`pnpm test` must still pass throughout (22/22), because vitest transpiles without type-checking.

- [ ] **Step 8: Commit**

```bash
git add src/lib/types.ts src/lib/db.ts src/cli/migrate.ts tests/cli/migrate.test.ts
git commit -m "feat!: rename Media.r2Key to storageKey and add provider

Idempotent migration backfills provider: 'r2' for existing records
and rebuilds the unique index. api/media.ts still references the
old field and is fixed in the media pipeline task."
```

---

### Task 8: 2MB cap via compression ladder

Three disconnected size limits today, and the config key is dead: `config.ts:77` declares `editor.maxImageSize: 10MB` which nothing reads, while `api/media.ts:61` and `image-upload.ts:23` each hardcode their own 10MB.

**Files:**
- Modify: `src/lib/types.ts` (`editor` config block, ~line 337)
- Modify: `src/lib/config.ts:77`
- Modify: `src/lib/image.ts`
- Modify: `src/editor/extensions/image-upload.ts:23`
- Test: `tests/lib/image.test.ts`

**Interfaces:**
- Consumes: `StorageProvider`, `MediaUploadResult` from `src/lib/storage.ts`; `getConfig()` from `src/lib/config.ts:128`
- Produces:
  - `class ImageTooLargeError extends Error` with `achievedBytes: number`, `limitBytes: number`
  - `processImage(file: Buffer, filename: string, storage: StorageProvider): Promise<ProcessedImage>` — note the parameter type widens from `R2StorageProvider` to the interface
  - config keys `editor.maxImageSize` (2MB) and `editor.maxUploadSize` (10MB)

- [ ] **Step 1: Write the failing test**

Create `tests/lib/image.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { compressToLimit, ImageTooLargeError } from '../../src/lib/image';

/** Noise compresses poorly, so this reliably exceeds a small byte ceiling. */
async function noisyJpeg(width: number, height: number): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 2654435761) % 256;
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 100 })
    .toBuffer();
}

describe('compressToLimit', () => {
  it('returns the first encode when the image already fits', async () => {
    const small = await sharp({
      create: { width: 100, height: 100, channels: 3, background: '#4477aa' },
    }).jpeg().toBuffer();

    const out = await compressToLimit(small, 2 * 1024 * 1024);
    expect(out.length).toBeLessThanOrEqual(2 * 1024 * 1024);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(100); // no resize applied on the first pass
  });

  it('compresses a large photo under the 2MB ceiling', async () => {
    const big = await noisyJpeg(4000, 3000);
    expect(big.length).toBeGreaterThan(2 * 1024 * 1024);

    const out = await compressToLimit(big, 2 * 1024 * 1024);
    expect(out.length).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it('throws ImageTooLargeError when even the floor cannot fit', async () => {
    const big = await noisyJpeg(4000, 3000);
    await expect(compressToLimit(big, 1024)).rejects.toBeInstanceOf(ImageTooLargeError);
  });

  it('reports the best achieved size on failure', async () => {
    const big = await noisyJpeg(4000, 3000);
    try {
      await compressToLimit(big, 1024);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ImageTooLargeError);
      expect((err as ImageTooLargeError).achievedBytes).toBeGreaterThan(1024);
      expect((err as ImageTooLargeError).limitBytes).toBe(1024);
    }
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/lib/image.test.ts`
Expected: FAIL — `compressToLimit` is not exported.

- [ ] **Step 3: Add the config keys**

`src/lib/types.ts`, inside the `editor` block of `BlogPanelConfig`:

```typescript
  editor: {
    blocks: BlockType[];
    /** Ceiling on the STORED result. Enforced by compression, never by rejection. */
    maxImageSize: number;
    /** Ceiling on the RAW upload. Enforced by rejection, before buffering. */
    maxUploadSize: number;
    imageFormats: string[];
    autosaveInterval: number;
  };
```

`src/lib/config.ts`, replacing line 77:

```typescript
    maxImageSize: 2 * 1024 * 1024,   // stored result ceiling — compression target
    maxUploadSize: 10 * 1024 * 1024, // raw ingest ceiling — rejection threshold
```

- [ ] **Step 4: Implement the ladder in `src/lib/image.ts`**

Replace the import at line 1 and add the ladder. The parameter type widens to the interface:

```typescript
import type { StorageProvider, MediaUploadResult } from './storage';

const QUALITY_STEPS = [85, 75, 65, 55];
const DIMENSION_CAPS: (number | null)[] = [null, 2560, 1920];

export class ImageTooLargeError extends Error {
  constructor(
    public readonly achievedBytes: number,
    public readonly limitBytes: number
  ) {
    super(
      `Could not compress image below ${limitBytes} bytes (best achieved: ${achievedBytes})`
    );
    this.name = 'ImageTooLargeError';
  }
}

/**
 * Encodes to WebP, degrading quality then dimensions until the result fits
 * limitBytes. Returns on the first success, so a normal image costs one encode.
 * Worst case is 12 encodes before ImageTooLargeError.
 */
export async function compressToLimit(file: Buffer, limitBytes: number): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  let best = Number.POSITIVE_INFINITY;

  for (const cap of DIMENSION_CAPS) {
    for (const quality of QUALITY_STEPS) {
      let pipe = sharp(file);
      if (cap !== null) {
        pipe = pipe.resize(cap, null, { withoutEnlargement: true });
      }
      const out = await pipe.webp({ quality }).toBuffer();
      if (out.length <= limitBytes) return out;
      best = Math.min(best, out.length);
    }
  }

  throw new ImageTooLargeError(best, limitBytes);
}
```

- [ ] **Step 5: Use the ladder in `processImage` and await the derivatives**

Replace `processImage` (lines 12-52). Two changes: the fixed `webp({ quality: 85 })` at line 34 becomes `compressToLimit`, and the fire-and-forget `generateResponsiveSizes` at lines 39-45 is awaited.

```typescript
export async function processImage(
  file: Buffer,
  filename: string,
  storage: StorageProvider
): Promise<ProcessedImage> {
  let sharp: typeof import('sharp');
  try {
    sharp = (await import('sharp')).default;
  } catch {
    // sharp not available — upload raw file
    const result = await storage.upload(file, filename, getMimeType(filename));
    return { original: result, width: 0, height: 0, format: getExtension(filename) };
  }

  const image = sharp(file);
  const metadata = await image.metadata();

  const { maxImageSize } = getConfig().editor;
  const webpBuffer = await compressToLimit(file, maxImageSize);
  const webpFilename = filename.replace(/\.[^.]+$/, '.webp');

  const original = await storage.upload(webpBuffer, webpFilename, 'image/webp');

  // Awaited, not fire-and-forget: serverless runtimes may freeze the process
  // once the response is returned, which would silently drop these writes and
  // leave the media library showing broken thumbnails.
  await generateResponsiveSizes(file, webpFilename, storage, metadata.width || 0);

  return {
    original,
    width: metadata.width || 0,
    height: metadata.height || 0,
    format: 'webp',
  };
}
```

Add `import { getConfig } from './config';` at the top, and widen `generateResponsiveSizes`'s `storage` parameter (line 58) from `R2StorageProvider` to `StorageProvider`.

- [ ] **Step 6: Point the editor extension at `maxUploadSize`**

This is the one that would defeat the whole feature if reversed. `src/editor/extensions/image-upload.ts:23` gates client-side, before upload, so it must use the **ingest** ceiling — gating on the 2MB stored ceiling would refuse a 5MB camera photo in the browser and it would never reach the ladder built to compress it.

```typescript
      maxSize: 10 * 1024 * 1024, // maxUploadSize — the ingest ceiling, NOT maxImageSize
```

- [ ] **Step 7: Add the editor-gate regression test**

Append to `tests/lib/image.test.ts`:

```typescript
import { getConfig } from '../../src/lib/config';

describe('size limit configuration', () => {
  it('separates the stored ceiling from the ingest ceiling', () => {
    const { maxImageSize, maxUploadSize } = getConfig().editor;
    expect(maxImageSize).toBe(2 * 1024 * 1024);
    expect(maxUploadSize).toBe(10 * 1024 * 1024);
    expect(maxUploadSize).toBeGreaterThan(maxImageSize);
  });

  it('lets a 5MB upload through the ingest gate so the ladder can compress it', () => {
    const fiveMB = 5 * 1024 * 1024;
    const { maxUploadSize } = getConfig().editor;
    expect(fiveMB).toBeLessThanOrEqual(maxUploadSize);
  });
});
```

- [ ] **Step 8: Run tests to verify they pass**

Run: `pnpm vitest run tests/lib/image.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 9: Commit**

```bash
git add src/lib/image.ts src/lib/config.ts src/lib/types.ts src/editor/extensions/image-upload.ts tests/lib/image.test.ts
git commit -m "feat: cap stored images at 2MB via compression ladder

editor.maxImageSize was declared and never read while two call
sites hardcoded 10MB. Now maxImageSize (2MB) is the compression
target and maxUploadSize (10MB) the rejection threshold, so a 5MB
photo is compressed rather than refused. Responsive derivatives
are awaited because serverless freezes post-response work."
```

---

### Task 9: Wire the media API to the provider

Ties Tasks 5–8 together and clears the typecheck errors from Task 7.

**Files:**
- Modify: `src/api/media.ts`

**Interfaces:**
- Consumes: `getStorageProvider()` from `src/lib/storage.ts`; `compressToLimit`, `ImageTooLargeError`, `processImage` from `src/lib/image.ts`; `getConfig()` from `src/lib/config.ts`; `Media.storageKey`, `Media.provider` from `src/lib/types.ts`
- Produces: `GET`, `POST`, `DELETE` handlers with unchanged external shapes apart from new error codes `FILE_TOO_LARGE` (413) and `IMAGE_TOO_LARGE` (422)

- [ ] **Step 1: Replace the imports at `src/api/media.ts:1-11`**

```typescript
import { createMedia, deleteMedia, listMedia } from '../lib/db';
import { getStorageProvider } from '../lib/storage';
import { processImage, ImageTooLargeError } from '../lib/image';
import { getConfig } from '../lib/config';
import {
  jsonSuccess,
  jsonError,
  requireAuth,
  getSearchParams,
  parseIntParam,
} from './middleware';
```

`getEnvConfig` and `isR2Configured` are no longer used here.

- [ ] **Step 2: Delete the R2 gate and fix the size check in `POST`**

Remove lines 52-58 entirely (the `isR2Configured()` 503). Replace the size check at lines 60-64:

```typescript
    const config = getConfig();
    const { maxUploadSize, maxImageSize } = config.editor;

    if (file.size > maxUploadSize) {
      return jsonError(
        'FILE_TOO_LARGE',
        `File must be under ${Math.round(maxUploadSize / 1024 / 1024)}MB`,
        413
      );
    }
```

- [ ] **Step 3: Add the SVG special case after the MIME type check**

Sharp cannot meaningfully compress SVG and resizing it is meaningless, so it is the one type that is rejected on size rather than compressed:

```typescript
    // SVG bypasses the compression ladder — sharp cannot usefully shrink it.
    if (file.type === 'image/svg+xml' && file.size > maxImageSize) {
      return jsonError(
        'FILE_TOO_LARGE',
        `SVG must be under ${Math.round(maxImageSize / 1024 / 1024)}MB`,
        413
      );
    }
```

- [ ] **Step 4: Use the provider and map the ladder's failure**

Replace lines 78-93:

```typescript
    const buffer = Buffer.from(await file.arrayBuffer());
    const storage = getStorageProvider();

    const isImage = file.type.startsWith('image/') && file.type !== 'image/svg+xml';
    let uploadResult;
    let width: number | undefined;
    let height: number | undefined;

    if (isImage) {
      try {
        const processed = await processImage(buffer, file.name, storage);
        uploadResult = processed.original;
        width = processed.width;
        height = processed.height;
      } catch (error) {
        if (error instanceof ImageTooLargeError) {
          return jsonError(
            'IMAGE_TOO_LARGE',
            `Could not compress this image below ${Math.round(error.limitBytes / 1024 / 1024)}MB ` +
              `(best achieved ${Math.round(error.achievedBytes / 1024)}KB). Try a smaller image.`,
            422
          );
        }
        throw error;
      }
    } else {
      uploadResult = await storage.upload(buffer, file.name, file.type);
    }
```

- [ ] **Step 5: Record the storage key and provider**

Replace the `createMedia` call at lines 95-107:

```typescript
    const media = await createMedia({
      filename: uploadResult.key.split('/').pop() || file.name,
      originalName: file.name,
      mimeType: uploadResult.contentType,
      size: uploadResult.size,
      width,
      height,
      storageKey: uploadResult.key,
      provider: storage.name,
      url: uploadResult.url,
      alt: (formData.get('alt') as string) || '',
      caption: (formData.get('caption') as string) || '',
      createdAt: new Date(),
    });
```

`storage.name` comes from the `StorageProvider` interface (Task 5, Step 6b). Do not infer the provider from the URL shape — the provider knows its own identity.

- [ ] **Step 6: Fix `DELETE` at lines 128-132**

```typescript
    // Delete from whichever backend holds it
    const storage = getStorageProvider();
    await storage.delete(media.storageKey).catch((err) => {
      console.error('[blogpanel] Failed to delete stored object:', err);
    });
```

- [ ] **Step 7: Typecheck**

Run: `pnpm typecheck`
Expected: PASS with no errors — this clears the `r2Key` errors deferred from Task 7.

- [ ] **Step 8: Run the full suite and build**

Run: `pnpm test && pnpm build`
Expected: all tests PASS, build succeeds.

- [ ] **Step 9: Commit**

```bash
git add src/api/media.ts
git commit -m "feat!: dispatch media uploads through the storage provider

Drops the isR2Configured 503 gate, so uploads work on a fresh
install with no storage account. Adds IMAGE_TOO_LARGE (422) for
images the ladder cannot fit and rejects oversized SVG, which
cannot be compressed."
```

---

### Task 10: Documentation

Last, so it describes shipped behaviour rather than intent.

**Files:**
- Modify: `README.md` (1,044 lines → ~250)
- Create: `docs/configuration.md`, `docs/components.md`, `docs/api.md`, `docs/theming.md`, `docs/storage.md`, `docs/migrating-from-nextblogkit.md`

**Interfaces:**
- Consumes: shipped behaviour from Tasks 2–9
- Produces: no code

- [ ] **Step 1: Extract reference sections out of the README**

Move, near-verbatim but with names and defaults updated to match shipped behaviour:

| Current README lines | Destination |
|---|---|
| 112-318 (Configuration, Custom URL Paths) | `docs/configuration.md` |
| 196-318 (Theming, CSS Variables, Presets, Dark Mode) | `docs/theming.md` |
| 319-610 (Components, Admin Components, Admin Overview) | `docs/components.md` |
| 635-676, 714-840 (Package Exports, API Routes, Slash Commands) | `docs/api.md` |
| 841-874, 940-959 (Custom Image Upload, Local Development) | `docs/storage.md` |

- [ ] **Step 2: Write `docs/storage.md`**

Must contain: GridFS as the default with no setup; the honest costs (no CDN, served by your server, ~512MB on Atlas free ≈ 2,000+ images after WebP and the 2MB cap); R2 as the scale-up with its five env vars; `BLOGPANEL_STORAGE` override; the `StorageProvider` interface as public extension API; and this table:

```markdown
| Option | Free tier | Setup | Trade-off |
|---|---|---|---|
| **MongoDB GridFS** (default) | Shares your Atlas 512MB | None | No CDN; served by your server |
| **Cloudflare R2** | 10GB, 10M reads/mo, no egress fees | 5 env vars + bucket | Best at scale; recommended upgrade |
| Vercel Blob | ~1GB | Zero on Vercel | Ties the free path to one host |
| Supabase Storage | 1GB | Project + keys | Another dashboard |
| Backblaze B2 | 10GB | Bucket + keys | Needs a CDN in front to be cheap |
| ImageKit | 20GB bandwidth/mo | Account | Transforms included; another vendor |
| UploadThing | 2GB | Account | Simplest API of the third parties |
```

Also document the 2MB behaviour explicitly:

```
upload 5.2MB JPEG
  → webp q85     2.9MB  ✗
  → webp q75     1.8MB  ✓  stored

upload 12MB JPEG
  → rejected: over 10MB ingest limit
```

- [ ] **Step 3: Write `docs/migrating-from-nextblogkit.md`**

```bash
# 1. Swap the package
pnpm remove nextblogkit && pnpm add next-blogpanel

# 2. Rename identifiers across your app (review the diff before committing)
FILES=$(git ls-files | grep -E '\.(ts|tsx|css)$')
perl -pi -e 's/NextBlogKitConfig/BlogPanelConfig/g' $FILES
perl -pi -e 's/NEXTBLOGKIT_/BLOGPANEL_/g' $FILES
perl -pi -e 's/nextblogkit/next-blogpanel/g' $FILES
perl -pi -e 's/nbk-/nbp-/g' $FILES

# 3. Rename the config file
git mv nextblogkit.config.ts next-blogpanel.config.ts

# 4. Rename env vars in .env.local (NEXTBLOGKIT_* → BLOGPANEL_*)

# 5. Migrate the media schema — this one is NOT scriptable from your side
npx next-blogpanel migrate
```

State the three things the script cannot do:
1. `npx next-blogpanel migrate` must be run — it renames `r2Key` → `storageKey` and backfills `provider`. Idempotent.
2. Custom `--blog-path`/`--admin-path`/`--api-path` users should re-run `init`, since scaffolded folders previously ignored those options.
3. The admin sessionStorage key changed, so everyone re-enters their API key once.

Also note that MongoDB collection names are unchanged (`nbk_posts` etc.) — no data moves.

- [ ] **Step 4: Rewrite `README.md` to ~250 lines**

Structure: title and one-line description; the badge/positioning line; Features; Prerequisites (**no R2**); Quick Start (install → `npx next-blogpanel init` → env → `migrate` → run); Configuration essentials; a "Paths" callout; Storage summary with a link out; links to all six docs; Tech Stack; License; **ButterBlogs sponsor block at the bottom**.

The paths callout, verbatim:

```markdown
> **Three independent paths, and all three are defaults you own.** Set them at
> `init` and every scaffolded folder, link, and fetch follows. Nothing in the
> package hardcodes the word "blog".
>
> ```bash
> npx next-blogpanel init --blog-path /articles --admin-path /admin/articles --api-path /api/articles
> ```
```

Required corrections from the old README:
- Line 5 sponsor block → bottom of file
- Line 12 "Cloudflare R2 storage" → "Images stored in your MongoDB by default; Cloudflare R2 optional"
- Line 24 R2 prerequisite → deleted
- Line 940 "Local Development (without R2)" → deleted (obsolete)
- All env examples → `BLOGPANEL_*`, with only `BLOGPANEL_MONGODB_URI` and `BLOGPANEL_API_KEY` required

- [ ] **Step 5: Verify no stale references survive**

Run:
```bash
grep -rn "nextblogkit\|NEXTBLOGKIT_\|nbk-" README.md docs/*.md | grep -v migrating-from-nextblogkit
```
Expected: no output. (The migration guide legitimately contains the old names.)

- [ ] **Step 6: Commit**

```bash
git add README.md docs/
git commit -m "docs: split the 1044-line README into quick start plus reference

Sponsor block moves below the fold, R2 drops out of prerequisites,
and the obsolete 'Local Development (without R2)' section is gone."
```

---

### Task 11: Release

**Files:**
- Modify: `.gitignore`
- Verify: `package.json`

- [ ] **Step 1: Stop tracking build artifacts**

Five `.tgz` files sit in the repo root (untracked, ~1.5MB). Add to `.gitignore`:

```
*.tgz
```

- [ ] **Step 2: Full verification**

Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm build`
Expected: all four succeed. **Do not proceed past a failure — report it instead.**

- [ ] **Step 3: Verify the packed contents**

Run: `npm pack --dry-run`
Expected: tarball named `next-blogpanel-1.0.0.tgz`, containing `dist/`, `README.md`, `LICENSE`. Confirm `dist/api/media-file.js` is present.

- [ ] **Step 4: Smoke-test the CLI against a scratch Next.js app**

```bash
pnpm build && npm pack
cd /private/tmp/claude-501/-Users-spatidar-dingg-code-nextblogkit/e582cb81-228c-4f7b-b5ce-a67a9f7f227b/scratchpad
npx create-next-app@latest smoke --ts --app --no-tailwind --no-src-dir --no-eslint --use-npm
cd smoke && npm install /Users/spatidar/dingg/code/nextblogkit/next-blogpanel-1.0.0.tgz
npx next-blogpanel init --blog-path /articles --admin-path /admin/articles --api-path /api/articles
```

Expected: `app/articles/`, `app/admin/articles/`, `app/api/articles/` created; `next-blogpanel.config.ts` written with matching paths; **no `app/blog/` directory anywhere**. Confirm `app/api/articles/media/file/[...key]/route.ts` exists.

- [ ] **Step 5: Commit**

```bash
git add .gitignore
git commit -m "chore: ignore packed tarballs"
```

- [ ] **Step 6: Publishing — hand back to the user**

Publishing is outward-facing and irreversible. Do **not** run these; report that the release is ready and let the user run them:

```bash
npm publish
npm deprecate nextblogkit "Renamed to next-blogpanel. See https://github.com/butterblogs/next-blogpanel"
```

---

## Self-Review

**Spec coverage:** §1 rename → Task 2 (+ package.json in Task 2, docs in Task 10, deprecate in Task 11). §2 paths → Tasks 3 and 4. §3 storage → Tasks 5, 6, 7, 9. §4 image cap → Tasks 8 and 9. §5 docs → Task 10. §6 testing → Task 1 plus per-task tests; all eight rows of the spec's test table appear (paths ×2 in Task 3, storage ×2 in Task 5, image ×3 in Task 8, migration in Task 7, editor-gate in Task 8). Risks: GridFS quota and R2 upgrade path → Task 10 Step 2; SVG XSS → Task 6 Step 1; awaited derivatives → Task 8 Step 5; media rename → Task 7.

**Gap found and closed:** the spec's rename table omitted MongoDB collection names. A naive `nbk` replacement would rename `nbk_posts`/`nbk_categories`/`nbk_media`/`nbk_api_tokens` and orphan every existing install's data. Recorded in Global Constraints, enforced by Task 2 Steps 1 and 3.

**Type consistency:** `storageKey` and `provider` are named identically in Tasks 7 and 9. `getStorageProvider`, `GridFSStorageProvider`, `GRIDFS_BUCKET`, `generateKey` are defined in Task 5 and consumed with the same names in Tasks 6 and 9. `compressToLimit` and `ImageTooLargeError` are defined in Task 8 and consumed in Task 9. `getAdminPath`/`setAdminPath`/`getApiBase` are defined in Task 4 Steps 1–2 and consumed in Steps 4–6. `processImage`'s `storage` parameter widens to `StorageProvider` in Task 8, matching what Task 9 passes from `getStorageProvider()`.

**Sequencing note:** Task 7 deliberately leaves both `pnpm typecheck` AND `pnpm build` failing on `src/api/media.ts` (it still references `r2Key`), and Task 9 Step 7 clears both. Build fails alongside typecheck because `tsup.config.ts` sets `dts: true` with `api/media` as a declared entry, so the declaration build type-checks that file. `pnpm test` stays green throughout, since vitest transpiles without type-checking. This is flagged in both tasks so a reviewer does not treat it as a defect.
