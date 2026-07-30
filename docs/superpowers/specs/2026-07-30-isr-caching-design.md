# next-blogpanel 1.4.0 (part 1 of 3) — ISR and On-Demand Revalidation

**Date:** 2026-07-30
**Status:** Approved, ready for implementation planning
**Builds on:** `next-blogpanel@1.3.0`
**Release train:** 1.4.0 ships three specs built sequentially: **this one**, then the page-variant system, then team accounts. Working version during development stays `1.3.0`; the bump happens at release.

## Summary

Today every view of a scaffolded blog page is a live MongoDB query — the pages are fully-dynamic SSR with no caching. This spec makes the read side static: scaffolded pages become ISR (`revalidate = 300`) and the package's own write routes trigger **on-demand revalidation**, so a publish is visible instantly while page views stop touching the database. The admin panel and search stay dynamic (they need fresh data); the crawler routes (sitemap, RSS, llms.txt) keep their existing CDN cache headers and are out of scope — decided during brainstorm.

Rejected alternatives, for the record: pure time-based ISR (a publish invisible for up to N minutes reads as broken to the admin who just hit save); data-layer caching via `unstable_cache` + tags (the same lib functions serve the admin panel, which must never see cached data — every call site would need a cached/uncached split, and the `unstable_` API carries naming risk).

## Goals

1. A page view of the blog listing, a post, or a category page hits MongoDB only when the page is (re)generated — not per request.
2. A publish, update, delete, slug change, category change, or settings change is visible on the affected pages immediately — no waiting for a timer.
3. Existing posts pre-build at deploy time; new posts render on first request and then cache.
4. Nothing about a save can fail or slow down because of revalidation — best-effort, the audit-write/IndexNow philosophy.
5. Existing installs that upgrade without re-scaffolding keep exactly their current behavior, and the docs say plainly what they're missing and how to opt in by hand.
6. The package's 620-test suite passes unchanged.

## Non-goals

- Caching the crawler surface (sitemap/RSS/llms/robots — CDN headers already cover them) or the OG route (it has `nbk_og_cache`).
- Caching admin or search — they must be fresh.
- A config knob for the revalidate interval — the value lives as a literal in the consuming app's own scaffolded file, which is the right place to tune it. A settings-driven knob can come with the variants spec if it earns one.
- Scheduled publishing — separate roadmap item; the 5-minute timer incidentally bounds how stale a page can be after out-of-band DB edits.

---

## 1. Template changes (`src/cli/templates.ts`) — the static restructure

**Discovery that reshaped this section (decided with the user at plan time):** the scaffolded listing and category templates read `searchParams` (`?page=`, `?category=`, `?q=`), and any Next.js page that reads query strings is forced dynamic — a `revalidate` export on them would be silently ignored. Pagination therefore moves to path routes, and the query-string reads are removed entirely. Server-side `?q=`/`?category=` handling on the listing turns out to be vestigial: `BlogSearch` is already a client-side island querying the public API (nothing ever generates `?q=` links), and category filtering already has dedicated `/category/[slug]` pages.

The static shape:

| Route | Template | Rendering |
|---|---|---|
| `{basePath}` | listing page 1, no `searchParams` | ISR, `revalidate = 300` |
| `{basePath}/page/[n]` | **new** — paginated listing, n ≥ 2 | ISR; `generateStaticParams` from the published-post count, `dynamicParams = true` |
| `{basePath}/[slug]` | post page (already `searchParams`-free) | ISR; `generateStaticParams` over published slugs, `dynamicParams = true` |
| `{basePath}/category/[slug]` | category page 1, `searchParams` read removed | ISR; params over `listCategories()` |
| `{basePath}/category/[slug]/page/[n]` | **new** — category pagination | ISR; `dynamicParams = true` |

Every one of these carries:

```ts
// Regenerate at most every 5 minutes; the admin API revalidates affected
// pages instantly on every change, so this is only a safety net for edits
// made directly in the database. Tune freely — this file is yours.
export const revalidate = 300;
```

The `Pagination` component gains an optional, backward-compatible `pageHref?: (page: number) => string` prop; when absent it builds today's query-string URLs (existing installs unchanged), and the new templates pass path-building functions (`p === 1 ? basePath : `${basePath}/page/${p}``). Old `?page=` URLs were never in the sitemap; the static pages simply ignore unknown query strings. The existing `resolveRedirect` fallback in the `[slug]` template is unaffected — a redirected slug is a cache miss that resolves the redirect at request time, exactly as today.

## 2. The revalidation helper (`src/lib/revalidate.ts`)

```ts
export type RevalidateEvent =
  | { type: 'post-created'; slug: string; categories: string[] }
  | { type: 'post-updated'; oldSlug: string; newSlug: string; categories: string[] }
  | { type: 'post-deleted'; slug: string; categories: string[] }
  | { type: 'category-changed'; slug: string }
  | { type: 'settings-changed' };

export async function revalidateBlogPaths(event: RevalidateEvent): Promise<void>;
```

Event → path mapping, all built from `getConfig().basePath`:

| Event | Revalidated |
|---|---|
| `post-created` | listing; `/{slug}`; pagination pattern; each affected category page + the category-pagination pattern |
| `post-updated` | listing; `/{oldSlug}` **and** `/{newSlug}`; pagination pattern; each affected category page + the category-pagination pattern |
| `post-deleted` | listing; `/{slug}`; pagination pattern; each affected category page + the category-pagination pattern |
| `category-changed` | listing; that category page; both pagination patterns |
| `settings-changed` | listing; the `[slug]`, `page/[n]`, `category/[slug]` and category-pagination patterns — everything at once. Deliberately future-proof: this is exactly what a variant switch needs in the next spec. |

"Pattern" means `revalidatePath(route, 'page')` against the dynamic route (e.g. `` `${basePath}/page/[n]` ``), which invalidates every instance of it — coarse for the category-pagination case (all categories' pagination regenerates, not just the affected one), and accepted: pagination pages are cheap to regenerate and per-category precision isn't expressible with pattern invalidation.

Two hard rules:

1. **Best-effort.** The entire body — including the `next/cache` import — is wrapped; failure (or running outside a Next.js request scope, which is precisely where the vitest API tests live) logs a `[blogpanel]`-prefixed `console.warn` and returns. A save never fails or slows because of revalidation. `next/cache` is loaded via dynamic `import()` inside the try so non-Next contexts degrade cleanly.
2. **Server-only reach.** The module is **not** exported from `src/lib/index.ts` or any client-reachable barrel — `next/cache` leaking into client component builds would break consuming apps. The API handlers import it by relative path, the same way they import `../lib/audit`.

## 3. Wiring (`src/api/posts.ts`, `src/api/categories.ts`, `src/api/settings.ts`)

After each successful write — and only then:

- **posts POST**: `post-created` (created post's slug + categories) — fired regardless of status; revalidating a path for a draft that isn't linked anywhere is a harmless no-op, and conditioning on status would silently miss the draft→published PUT transition matrix already handled below.
- **posts PUT**: `post-updated` with the pre-update slug (`existing.slug`, already fetched once in the handler), the post-update slug, and the union of old + new categories.
- **posts DELETE**: `post-deleted` from the pre-delete fetch.
- **categories POST/PUT/DELETE**: `category-changed`.
- **settings PUT**: `settings-changed`.

Calls are `await`ed (revalidation is local and cheap — no network), placed beside the existing `recordAudit` calls, after the response-determining work. Validation failures and permission denials never fire an event.

On an install whose pages are still fully dynamic (upgraded, never re-scaffolded), `revalidatePath` against an uncached path is a no-op — the wiring is universally safe.

## 4. Upgrade story

`init` skips existing files, so upgraded installs keep fully-dynamic pages: nothing breaks, nothing gets faster, same as today. `docs/api.md`'s upgrade section (extend the existing "Upgrading" pattern) shows the exact lines to add by hand — the `revalidate` export and `generateStaticParams` — for installs that won't re-init, and states the API-side revalidation ships either way and no-ops harmlessly until the pages opt in.

## 5. Testing

- **Helper unit tests** (mock `next/cache`): each event maps to its exact path set; slug change revalidates both URLs; `settings-changed` uses the `'page'`-type invalidation; the outside-request-scope path warns and returns (this is the named test that explains why the whole existing suite survives).
- **API wiring tests** (spy on the helper): each mutating handler fires the right event with the right payload after success; no event on validation failure or permission denial; posts PUT carries old + new slug on a rename.
- **Template tests**: scaffolded pages contain `export const revalidate = 300`, `dynamicParams`, and `generateStaticParams`.
- Full suite green throughout; `git diff -- tests/` additive; version stays `1.3.0`.

## Risks

| Risk | Mitigation |
|---|---|
| `revalidatePath` semantics differ across Next 14/15 minor versions | The helper is the single call site; peer floor stays `next >= 14`; the plan verifies the `'page'`-type signature against the installed version |
| Revalidation storms on bulk imports (N posts → N calls) | Each call is local and cheap; acceptable for v1, noted for the importer roadmap item |
| A future contributor exports the helper from the lib barrel and breaks client builds | The module carries a header comment stating the rule; the plan adds a test asserting `src/lib/index.ts` does not reference it |
