# ISR and On-Demand Revalidation Implementation Plan (1.4.0 part 1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Scaffolded blog pages become static (ISR, 5-minute safety net) with instant on-demand revalidation from the package's own write routes — page views stop hitting MongoDB.

**Architecture:** A best-effort, server-only `revalidateBlogPaths(event)` helper maps write events to `revalidatePath` calls; the posts/categories/settings handlers fire it after successful writes. The scaffolded templates restructure to a fully static shape: path-based pagination (`/page/[n]`), no `searchParams` reads, `generateStaticParams` everywhere.

**Tech Stack:** Next.js `revalidatePath` (from `next/cache`, peer floor stays `next >= 14`), existing vitest + mongodb-memory-server harness.

**Spec:** `docs/superpowers/specs/2026-07-30-isr-caching-design.md` — read it first; its §1 table is the target route shape and its §2 table is the event contract.

## Global Constraints

- All existing tests pass unchanged (620 at start); `git diff -- tests/` stays additive except where a template-content assertion in `tests/cli/init.test.ts` must change because the template itself changed — call each such edit out in the report.
- `pnpm typecheck && pnpm lint && pnpm test` green before every commit (0 lint errors; pre-existing warnings fine). Version stays **1.3.0** throughout. Never push, never publish.
- `src/lib/revalidate.ts` must NEVER be exported from `src/lib/index.ts` or `src/index.ts` — `next/cache` leaking into client bundles breaks consuming apps. A test enforces this.
- Revalidation is best-effort: it can never fail or slow a save. Every call site awaits it, but the helper itself swallows and `console.warn`s with the `[blogpanel]` prefix.
- Commit style: plain imperative sentence + trailer `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`.
- Events fire only after successful writes — never on validation failure or permission denial.

## File Structure (locked in)

```
src/lib/revalidate.ts            the helper (Task 1)
src/api/posts.ts                 three call sites (Task 2)
src/api/categories.ts            three call sites (Task 3)
src/api/settings.ts              one call site (Task 3)
src/components/Pagination.tsx    pageHref prop (Task 4)
src/cli/templates.ts             listing restructure + page/[n] (Task 4);
                                 category restructure + its page/[n] (Task 5)
docs/api.md                      upgrade section (Task 6)
tests/lib/revalidate.test.ts     Task 1
tests/api/revalidate-wiring.test.ts  Tasks 2-3
tests/components/Pagination + tests/cli/init.test.ts additions  Tasks 4-5
```

---

### Task 1: The revalidation helper

**Files:**
- Create: `src/lib/revalidate.ts`
- Test: `tests/lib/revalidate.test.ts`

**Interfaces:**
- Consumes: `getConfig()` from `src/lib/config.ts` (for `basePath`); `next/cache`'s `revalidatePath` via dynamic import.
- Produces (Tasks 2-3 import by relative path `../lib/revalidate`, NEVER via a barrel):

```ts
export type RevalidateEvent =
  | { type: 'post-created'; slug: string; categories: string[] }
  | { type: 'post-updated'; oldSlug: string; newSlug: string; categories: string[] }
  | { type: 'post-deleted'; slug: string; categories: string[] }
  | { type: 'category-changed'; slug: string }
  | { type: 'settings-changed' };

export async function revalidateBlogPaths(event: RevalidateEvent): Promise<void>;
```

- [ ] **Step 1: Write the failing test**

`tests/lib/revalidate.test.ts` — mock `next/cache` and capture calls:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const revalidatePath = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: (...args: unknown[]) => revalidatePath(...args) }));

import { revalidateBlogPaths } from '../../src/lib/revalidate';

const calls = () => revalidatePath.mock.calls.map((c) => c.join('|'));

beforeEach(() => revalidatePath.mockClear());

describe('revalidateBlogPaths', () => {
  it('post-created hits listing, the post, the pagination pattern, and each category surface', async () => {
    await revalidateBlogPaths({ type: 'post-created', slug: 'hello', categories: ['news'] });
    expect(calls()).toEqual(expect.arrayContaining([
      '/blog',
      '/blog/hello',
      '/blog/page/[n]|page',
      '/blog/category/news',
      '/blog/category/[slug]/page/[n]|page',
    ]));
  });

  it('post-updated revalidates BOTH the old and new slug', async () => {
    await revalidateBlogPaths({ type: 'post-updated', oldSlug: 'before', newSlug: 'after', categories: [] });
    expect(calls()).toEqual(expect.arrayContaining(['/blog/before', '/blog/after']));
  });

  it('post-deleted mirrors post-created for its slug', async () => {
    await revalidateBlogPaths({ type: 'post-deleted', slug: 'gone', categories: ['news'] });
    expect(calls()).toEqual(expect.arrayContaining(['/blog', '/blog/gone', '/blog/category/news']));
  });

  it('category-changed hits the listing, that category, and both pagination patterns', async () => {
    await revalidateBlogPaths({ type: 'category-changed', slug: 'news' });
    expect(calls()).toEqual(expect.arrayContaining([
      '/blog', '/blog/category/news', '/blog/page/[n]|page', '/blog/category/[slug]/page/[n]|page',
    ]));
  });

  it('settings-changed invalidates every blog surface via patterns', async () => {
    await revalidateBlogPaths({ type: 'settings-changed' });
    expect(calls()).toEqual(expect.arrayContaining([
      '/blog', '/blog/[slug]|page', '/blog/page/[n]|page',
      '/blog/category/[slug]|page', '/blog/category/[slug]/page/[n]|page',
    ]));
  });

  it('never throws when revalidatePath explodes — a save must not fail on cache plumbing', async () => {
    revalidatePath.mockImplementationOnce(() => { throw new Error('static generation store missing'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(revalidateBlogPaths({ type: 'settings-changed' })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[blogpanel]'), expect.anything());
    warn.mockRestore();
  });

  it('deduplicates categories so a post in the same category twice revalidates it once', async () => {
    await revalidateBlogPaths({ type: 'post-created', slug: 'x', categories: ['a', 'a'] });
    expect(calls().filter((c) => c === '/blog/category/a')).toHaveLength(1);
  });
});

describe('barrel isolation', () => {
  it('revalidate.ts is not reachable from the lib or root barrels', async () => {
    const { readFileSync } = await import('node:fs');
    for (const barrel of ['src/lib/index.ts', 'src/index.ts']) {
      expect(readFileSync(barrel, 'utf-8')).not.toMatch(/revalidate['"]|from '\.\/revalidate'/);
    }
  });
});
```

Note the mock shape: `vi.mock('next/cache', ...)` intercepts the helper's **dynamic** `import('next/cache')` too (vitest resolves both static and dynamic imports through the mock registry).

- [ ] **Step 2: Run to verify it fails.** `pnpm vitest run tests/lib/revalidate.test.ts` — FAIL, module not found.

- [ ] **Step 3: Implement `src/lib/revalidate.ts`**

```ts
import { getConfig } from './config';

/**
 * On-demand ISR invalidation for the scaffolded blog pages.
 *
 * SERVER-ONLY — this module reaches next/cache, which cannot appear in a
 * client bundle. It is deliberately absent from src/lib/index.ts and
 * src/index.ts (a test pins this); API handlers import it by relative path,
 * exactly like ../lib/audit.
 *
 * Best-effort by design, the audit-write/IndexNow philosophy: revalidation
 * that fails — or that runs outside a Next.js request scope, which is where
 * the vitest API tests live — warns and returns. A save never fails or
 * slows because of cache plumbing.
 */
export type RevalidateEvent =
  | { type: 'post-created'; slug: string; categories: string[] }
  | { type: 'post-updated'; oldSlug: string; newSlug: string; categories: string[] }
  | { type: 'post-deleted'; slug: string; categories: string[] }
  | { type: 'category-changed'; slug: string }
  | { type: 'settings-changed' };

export async function revalidateBlogPaths(event: RevalidateEvent): Promise<void> {
  try {
    const { revalidatePath } = await import('next/cache');
    const base = getConfig().basePath;

    /** Literal paths regenerate one page; 'page'-type calls regenerate every
     *  instance of a dynamic route (coarse for category pagination — accepted,
     *  see spec §2). */
    const literal = (path: string) => revalidatePath(path);
    const pattern = (route: string) => revalidatePath(route, 'page');

    const categorySurfaces = (categories: string[]) => {
      for (const cat of new Set(categories)) literal(`${base}/category/${cat}`);
      if (categories.length > 0) pattern(`${base}/category/[slug]/page/[n]`);
    };

    switch (event.type) {
      case 'post-created':
      case 'post-deleted':
        literal(base);
        literal(`${base}/${event.slug}`);
        pattern(`${base}/page/[n]`);
        categorySurfaces(event.categories);
        break;
      case 'post-updated':
        literal(base);
        literal(`${base}/${event.oldSlug}`);
        if (event.newSlug !== event.oldSlug) literal(`${base}/${event.newSlug}`);
        pattern(`${base}/page/[n]`);
        categorySurfaces(event.categories);
        break;
      case 'category-changed':
        literal(base);
        literal(`${base}/category/${event.slug}`);
        pattern(`${base}/page/[n]`);
        pattern(`${base}/category/[slug]/page/[n]`);
        break;
      case 'settings-changed':
        literal(base);
        pattern(`${base}/[slug]`);
        pattern(`${base}/page/[n]`);
        pattern(`${base}/category/[slug]`);
        pattern(`${base}/category/[slug]/page/[n]`);
        break;
    }
  } catch (err) {
    console.warn('[blogpanel] Revalidation failed (ignored):', err);
  }
}
```

Check the test's expected strings against this mapping before running — the `'/blog/page/[n]|page'` join encodes the two-argument call.

- [ ] **Step 4: Run to verify it passes**, then the full suite: `pnpm test` (the barrel test must pass against the real barrels).

- [ ] **Step 5: Commit**

```bash
git add src/lib/revalidate.ts tests/lib/revalidate.test.ts
git commit -m "Map blog write events to the pages they must regenerate

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 2: Wire the posts handlers

**Files:**
- Modify: `src/api/posts.ts` (three call sites)
- Test: `tests/api/revalidate-wiring.test.ts` (new)

**Interfaces:**
- Consumes: `revalidateBlogPaths` + `RevalidateEvent` from `../lib/revalidate` (Task 1's exact shape).

- [ ] **Step 1: Write the failing test**

`tests/api/revalidate-wiring.test.ts` — spy on the helper module, drive the real handlers (reuse the request-builder pattern from `tests/api/redirects.test.ts`; remember `vi.mock` must target the path AS RESOLVED FROM THE API FILE, i.e. mock `'../../src/lib/revalidate'`):

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const revalidateBlogPaths = vi.fn(async () => {});
vi.mock('../../src/lib/revalidate', () => ({ revalidateBlogPaths }));

import { POST as postPost, PUT as putPost, DELETE as deletePost } from '../../src/api/posts';
// authedRequest: copy the helper from tests/api/redirects.test.ts verbatim.

beforeEach(() => revalidateBlogPaths.mockClear());

describe('posts handlers fire revalidation', () => {
  it('POST fires post-created with slug and categories', async () => {
    const res = await postPost(authedRequest('POST', { title: 'Hello', slug: 'hello', content: [], contentHTML: '', status: 'published' }));
    expect(res.status).toBe(201);
    expect(revalidateBlogPaths).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'post-created', slug: 'hello' })
    );
  });

  it('PUT with a rename carries old and new slug', async () => {
    const created = await postPost(authedRequest('POST', { title: 'Move', slug: 'old-slug', content: [], contentHTML: '', status: 'published' }));
    const { data } = await created.json();
    revalidateBlogPaths.mockClear();
    await putPost(authedRequest('PUT', { slug: 'new-slug' }, `?id=${data._id}`));
    expect(revalidateBlogPaths).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'post-updated', oldSlug: 'old-slug', newSlug: 'new-slug' })
    );
  });

  it('DELETE fires post-deleted with the pre-delete slug', async () => {
    const created = await postPost(authedRequest('POST', { title: 'Bye', slug: 'bye', content: [], contentHTML: '', status: 'published' }));
    const { data } = await created.json();
    revalidateBlogPaths.mockClear();
    await deletePost(authedRequest('DELETE', undefined, `?id=${data._id}`));
    expect(revalidateBlogPaths).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'post-deleted', slug: 'bye' })
    );
  });

  it('a validation failure fires nothing', async () => {
    await postPost(authedRequest('POST', { title: '' }));
    expect(revalidateBlogPaths).not.toHaveBeenCalled();
  });

  it('a permission denial fires nothing', async () => {
    // author-role token attempting DELETE — copy the token-creation helper
    // from tests/api/redirects.test.ts's 403 test.
  });
});
```

Complete the two commented helpers from the named source file; check POST's actual success status (201 vs 200) in `src/api/posts.ts:141` region and match it.

- [ ] **Step 2: Run to verify it fails** (helper never called — handlers don't import it yet).

- [ ] **Step 3: Wire `src/api/posts.ts`**

Add `import { revalidateBlogPaths } from '../lib/revalidate';` and place — always AFTER the success is determined, beside the existing `recordAudit` calls:

- **POST** (near line 141, after `reclaimUrl`/ping block): `await revalidateBlogPaths({ type: 'post-created', slug: post.slug, categories: post.categories ?? [] });`
- **PUT** (near line 269, after the ping block — `existing` and `post` both in scope): `await revalidateBlogPaths({ type: 'post-updated', oldSlug: existing.slug, newSlug: post.slug, categories: [...new Set([...(existing.categories ?? []), ...(post.categories ?? [])])] });`
- **DELETE** (near line 308): `await revalidateBlogPaths({ type: 'post-deleted', slug: existing.slug, categories: existing.categories ?? [] });`

- [ ] **Step 4: Run the new test file, then the full suite.** The pre-existing suite passes because the helper (unmocked elsewhere) swallows the outside-request-scope failure — if any pre-existing posts test now fails, the helper's catch is wrong; fix the helper, not the tests.

- [ ] **Step 5: Commit**

```bash
git add src/api/posts.ts tests/api/revalidate-wiring.test.ts
git commit -m "Regenerate affected pages the moment a post changes

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 3: Wire categories and settings

**Files:**
- Modify: `src/api/categories.ts` (POST ~line 47, PUT ~line 83, DELETE ~line 111 — beside each `recordAudit`), `src/api/settings.ts` (PUT, beside its `recordAudit`)
- Test: extend `tests/api/revalidate-wiring.test.ts`

**Interfaces:** Consumes Task 1's helper, same relative-path import rule.

- [ ] **Step 1: Extend the failing test**

Add to `tests/api/revalidate-wiring.test.ts` (import the category/settings handlers the same way; check each handler's argument shape in its file before writing the requests):

```ts
describe('categories and settings fire revalidation', () => {
  it('category POST/PUT/DELETE fire category-changed with the slug', async () => {
    const res = await postCategory(authedRequest('POST', { name: 'News' }));
    const { data } = await res.json();
    expect(revalidateBlogPaths).toHaveBeenCalledWith({ type: 'category-changed', slug: data.slug });
    revalidateBlogPaths.mockClear();
    await putCategory(authedRequest('PUT', { name: 'Newsroom' }, `?id=${data._id}`));
    expect(revalidateBlogPaths).toHaveBeenCalledWith(expect.objectContaining({ type: 'category-changed' }));
    revalidateBlogPaths.mockClear();
    await deleteCategory(authedRequest('DELETE', undefined, `?id=${data._id}`));
    expect(revalidateBlogPaths).toHaveBeenCalledWith(expect.objectContaining({ type: 'category-changed' }));
  });

  it('settings PUT fires settings-changed', async () => {
    await putSettings(authedRequest('PUT', { postsPerPage: 12 }));
    expect(revalidateBlogPaths).toHaveBeenCalledWith({ type: 'settings-changed' });
  });

  it('a failed category create fires nothing', async () => {
    await postCategory(authedRequest('POST', { name: '' }));
    expect(revalidateBlogPaths).not.toHaveBeenCalled();
  });
});
```

For DELETE, capture the category's slug before deletion inside the handler (the handler already fetches/returns the deleted category — see `deleteCategory` in `src/lib/db.ts:705` returning `Category | null`; use its `slug`).

- [ ] **Step 2: Run to verify the new cases fail**, then wire the four call sites: `await revalidateBlogPaths({ type: 'category-changed', slug: <the category's slug> });` after each successful category write, and `await revalidateBlogPaths({ type: 'settings-changed' });` after the successful settings update.

- [ ] **Step 3: Full suite green, then commit**

```bash
git add src/api/categories.ts src/api/settings.ts tests/api/revalidate-wiring.test.ts
git commit -m "Regenerate category and settings-driven pages on change

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 4: Pagination prop and the static listing

**Files:**
- Modify: `src/components/Pagination.tsx` (new prop), `src/cli/templates.ts` (listing template rewrite + new `page/[n]` template)
- Test: `tests/components/` Pagination additions (or new file matching existing component-test naming), `tests/cli/init.test.ts` additions

**Interfaces:**
- Produces: `Pagination`'s new optional prop `pageHref?: (page: number) => string` — when present it REPLACES the query-string `buildHref` for every link; when absent, behavior is byte-identical to today (existing installs unchanged). Task 5 uses the same prop for category pagination.

- [ ] **Step 1: Failing component test**

Follow the existing Pagination/component test file's render pattern (find it in `tests/components/`; create `tests/components/Pagination.test.tsx` if none exists, modeled on `BlogListPage.test.tsx`'s setup):

```tsx
it('pageHref replaces query-string links entirely', () => {
  render(<Pagination currentPage={2} totalPages={3} pageHref={(p) => (p === 1 ? '/blog' : `/blog/page/${p}`)} />);
  const hrefs = [...document.querySelectorAll('a')].map((a) => a.getAttribute('href'));
  expect(hrefs).toContain('/blog');          // page 1 link
  expect(hrefs).toContain('/blog/page/3');   // next link
  expect(hrefs.some((h) => h?.includes('?page='))).toBe(false);
});

it('without pageHref the query-string behavior is unchanged', () => {
  render(<Pagination currentPage={2} totalPages={3} basePath="/blog" />);
  const hrefs = [...document.querySelectorAll('a')].map((a) => a.getAttribute('href'));
  expect(hrefs).toContain('/blog?page=3');
});
```

- [ ] **Step 2: Implement the prop** in `src/components/Pagination.tsx`: add `pageHref?: (page: number) => string` to `PaginationProps`; in `buildHref`'s callers use `pageHref ? pageHref(page) : buildHref(basePath, page, category)` — or wrap once: `const href = (page: number) => pageHref ? pageHref(page) : buildHref(basePath, page, category);` and swap the three call sites (lines 45, 65, 75).

- [ ] **Step 3: Rewrite the listing template** (`src/cli/templates.ts`, the `${blogDir}/page.tsx` entry at ~line 208):

The rewritten template (adapt the existing template's JSON-LD block and component markup — read the current string first; these are the structural requirements):
- Delete the `Props`/`searchParams` interface and every read of `params.page`/`params.category`/`params.q` — the page takes no arguments.
- `listPosts({ page: 1, limit: 10, status: 'published', sortBy: 'publishedAt', sortOrder: 'desc' })`.
- Add at top level:

```ts
// Regenerate at most every 5 minutes; the admin API revalidates affected
// pages instantly on every change, so this is only a safety net for edits
// made directly in the database. Tune freely — this file is yours.
export const revalidate = 300;
```

- `Pagination` gains `pageHref={(p) => (p === 1 ? '${blogUrl}' : \`${blogUrl}/page/\${p}\`)}` (match the template's existing interpolation idiom for `blogUrl` — the same one the ShareButtons/redirect lines use).
- Everything else (BlogSearch island, CategoryList, JSON-LD graph, card grid) stays.

- [ ] **Step 4: Add the new `page/[n]` template** after the listing entry:

```ts
    {
      path: `${blogDir}/page/[n]/page.tsx`,
      content: `import { BlogCard, Pagination, CategoryList, BlogSearch } from 'next-blogpanel/components';
import { listPosts, listCategories } from 'next-blogpanel/lib';
import { notFound, redirect } from 'next/navigation';

export const revalidate = 300;
export const dynamicParams = true;

export async function generateStaticParams() {
  const { total } = await listPosts({ page: 1, limit: 1, status: 'published' });
  const pages = Math.max(1, Math.ceil(total / 10));
  return Array.from({ length: Math.max(0, pages - 1) }, (_, i) => ({ n: String(i + 2) }));
}

export default async function BlogPage({ params }: { params: Promise<{ n: string }> }) {
  const { n } = await params;
  const page = parseInt(n, 10);
  if (!Number.isInteger(page) || page < 2) redirect('${blogUrl}');

  const [{ posts, total }, categories] = await Promise.all([
    listPosts({ page, limit: 10, status: 'published', sortBy: 'publishedAt', sortOrder: 'desc' }),
    listCategories(),
  ]);
  if (posts.length === 0) notFound();
  const totalPages = Math.ceil(total / 10);
  // ...same markup as the listing page (cards + <Pagination currentPage={page}
  // totalPages={totalPages} pageHref={...same builder...} /> + CategoryList + BlogSearch)
}
`,
    },
```

Complete the markup by copying the listing template's card grid/sidebar JSX exactly — the two templates must render identically apart from the page number. Remember the template loop prepends the setup-module import automatically.

- [ ] **Step 5: Init test additions.** In `tests/cli/init.test.ts` (follow its existing content-assertion style): the listing template contains `export const revalidate = 300` and NO `searchParams`; the `page/[n]` template exists, contains `generateStaticParams`, `dynamicParams`, and the redirect-to-page-1 guard. Update any existing assertion that referenced the listing's old `searchParams` shape (report each).

- [ ] **Step 6: Full suite, then commit**

```bash
git add src/components/Pagination.tsx src/cli/templates.ts tests/
git commit -m "Make the scaffolded listing static with path-based pagination

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 5: The static category pages

**Files:**
- Modify: `src/cli/templates.ts` — the `${blogDir}/category/[slug]/page.tsx` entry (~line 471) + new `${blogDir}/category/[slug]/page/[n]/page.tsx`
- Test: `tests/cli/init.test.ts` additions

**Interfaces:** Consumes `Pagination.pageHref` (Task 4), `listCategories`/`listPosts` as the templates already do. Also: the `[slug]` post template — verify it already carries `generateStaticParams`; if not, add it per the spec's §1 shape along with `export const revalidate = 300` and `export const dynamicParams = true` (this is in-scope for this task; check `sed -n '310,470p' src/cli/templates.ts` first).

- [ ] **Step 1: Rewrite the category template**: drop the `searchParams` read (page 1 only), add `export const revalidate = 300`, `export const dynamicParams = true`, and:

```ts
export async function generateStaticParams() {
  const categories = await listCategories();
  return categories.map((c) => ({ slug: c.slug }));
}
```

`Pagination` gets `pageHref={(p) => (p === 1 ? \`${blogUrl}/category/\${slug}\` : \`${blogUrl}/category/\${slug}/page/\${p}\`)}`.

- [ ] **Step 2: Add the category `page/[n]` template** — same construction as Task 4's Step 4 but with the category filter: params `{ slug, n }`, `listPosts({ page, limit: 10, status: 'published', category: slug, ... })`, redirect target the category's page 1, `generateStaticParams` returning `[]` (pagination depth per category isn't knowable cheaply at build; `dynamicParams = true` renders them on demand — state this in a comment).

- [ ] **Step 3: Post page check**: add `revalidate`/`dynamicParams`/`generateStaticParams` to the `[slug]` template if absent (spec §1 shape, using `listPosts({ status: 'published', page: 1, limit: 10000 })`).

- [ ] **Step 4: Init test additions** mirroring Task 4's (category page: no searchParams, has params function; category pagination template exists; post template has all three exports).

- [ ] **Step 5: Full suite, then commit**

```bash
git add src/cli/templates.ts tests/cli/init.test.ts
git commit -m "Make the scaffolded category and post pages static

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 6: Upgrade docs and final verification

**Files:**
- Modify: `docs/api.md` (extend the existing "Upgrading" section), `docs/configuration.md` (a short "Rendering and caching" note)

- [ ] **Step 1: Docs.** In `docs/api.md`'s upgrade section (match its existing voice): upgraded installs keep fully-dynamic pages until they re-init or hand-edit; show the exact lines to add (`revalidate` export, `generateStaticParams` per page type); state that the API-side revalidation ships regardless and no-ops harmlessly on dynamic pages; note the pagination URL change (`?page=2` → `/page/2`) applies only to freshly scaffolded apps. In `docs/configuration.md`: how the 300-second safety net interacts with instant on-demand revalidation, and that the number lives in the app's own files by design.

- [ ] **Step 2: Final verification.** `pnpm typecheck && pnpm lint && pnpm test && pnpm build` — all green; confirm version still 1.3.0; `git diff main --stat` (or against the branch base) touches only the files this plan names.

- [ ] **Step 3: Commit**

```bash
git add docs/
git commit -m "Document the caching model and its upgrade path

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

## Self-Review

**Spec coverage:** §1 route table → Tasks 4-5 (listing + page/[n] + category + category page/[n] + post-page exports); Pagination `pageHref` → Task 4. §2 helper + event table + both hard rules → Task 1 (the barrel-isolation rule is a named test; the pattern-vs-literal distinction is encoded in the helper and its tests). §3 wiring incl. draft-POST-fires reasoning and old+new-slug on rename → Tasks 2-3 (validation-failure and permission-denial negative tests included). §4 upgrade story → Task 6. §5 testing → every task; the "outside request scope warns and returns" test is Task 1's never-throws case; the wiring tests mock the helper so the suite-survival guarantee rests on Task 1's catch (verified in Task 2 Step 4's note). Spec risks: `'page'`-type signature verified against the installed Next in Task 1's real run; barrel-export regression pinned by test.

**Placeholder scan:** Task 4 Step 4 and Task 5 Step 2 direct copying the listing markup rather than duplicating ~60 lines of JSX twice in this document — the structural requirements and every new/changed line are given; the copied part is explicitly "render identically apart from the page number." Two "check the actual file first" notes (POST status code, existing `[slug]` params) name exact locations. No TBDs.

**Type consistency:** `RevalidateEvent` variants defined once (Task 1), consumed with identical field names in Tasks 2-3 and the tests. `pageHref?: (page: number) => string` identical in Tasks 4 and 5. Route patterns (`/page/[n]`, `/category/[slug]/page/[n]`) identical across helper, tests, and templates.
