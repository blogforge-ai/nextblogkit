# next-blogpanel 1.3.0 — The SEO/AEO Engine

**Date:** 2026-07-29
**Status:** Approved, ready for implementation planning
**Builds on:** `next-blogpanel@1.2.0`
**Working version during development:** `1.2.1`. Nothing publishes to npm until the whole engine is done and reviewed; the single release at the end is `1.3.0`. The accounts work previously pencilled in as 1.3.0 shifts to 1.4.0.

## Summary

Make a post published with next-blogpanel as visible as it can be — to search engines and to AI answer engines (ChatGPT, Claude, Perplexity, Google AI Overviews) — without the author doing anything beyond writing. The package already ships meta tags, Article/FAQ/Breadcrumb JSON-LD, a sitemap, RSS and a Yoast-style scorer. This release adds what is missing around that core: the AEO surface (`llms.txt`, `llms-full.txt`, `robots.txt` with an AI-crawler policy), IndexNow pings, a redirect manager so URLs never rot, generated OG cards so every post has a social image, an entity-linked schema graph, and AEO checks in the scorer.

The stance, decided deliberately: **AI crawlers are welcome by default.** AEO is the product; a site owner who wants to shut bots out can do so per-bot in Settings.

## Goals

1. Every published post is discoverable by AI crawlers through `llms.txt`/`llms-full.txt` the moment it is published.
2. The site owner controls crawler access per-bot from Settings, with allow as the default.
3. Search engines that support IndexNow learn about publishes, URL changes and removals within seconds, without the author noticing the machinery.
4. A slug change on a published post never breaks an inbound link.
5. Every post has an OG image, even when nobody uploaded one.
6. The structured data forms one entity graph — Organization, Person, WebSite, Article, FAQ, HowTo — linked by stable `@id`s.
7. The editor tells the author whether an AI engine is likely to cite the post, next to the existing SEO score.
8. Existing deployments upgrade without breaking; apps that never scaffold the new files lose nothing they have today.

## Non-goals

- **404 tracking** and "create redirect from a logged 404" — deferred; the redirects collection is designed so it can be added without schema changes.
- **Google Indexing API** — Google ignores IndexNow and its Indexing API is restricted to job postings and broadcast events. Google is served by the sitemap `lastmod` we already ship.
- **Static generation of robots/llms via CLI** — rejected: `llms.txt` must list current posts, and a file that goes stale on every publish defeats its purpose. These are dynamic routes.
- **Staged shipping (crawler surface first, machinery later)** — rejected in favour of one release: the pieces reference each other (the AEO scorer checks llms.txt inclusion, OG generation feeds `og:image`, redirects protect sitemap URLs), and one review/migration/docs cycle costs less than two.
- **A visual OG card designer** — v1 is one template with configurable colors.

---

## 1. The crawler surface: llms.txt, llms-full.txt, robots.txt

Three new pure modules in `src/lib`, three thin public GET handlers in `src/api`, three one-line scaffolded routes.

### 1.1 `lib/llms.ts`

```ts
export function generateLlmsTxt(settings: BlogSettings, posts: BlogPost[]): string;
export function generateLlmsFullTxt(settings: BlogSettings, posts: BlogPost[]): string;
```

`llms.txt` follows the llmstxt.org convention:

```
# {siteName}
> {llms summary — a Settings field, falls back to the site description}

## Posts
- [{title}]({absolute url}): {metaDescription || excerpt}
```

`llms-full.txt` renders each post fully: title as H1, a metadata line (URL, ISO date, author), then the body as markdown.

**Eligibility, both files:** `status === 'published'` and not `seo.noIndex`. Drafts, scheduled, archived and noIndex posts never appear. Ordered newest-first. No cap in v1 — a blog large enough for this to matter can get a cap config later without a breaking change.

**Markdown rendering** is a new serializer over the block JSON — the same block types the HTML renderer handles (paragraph, headings, lists, code, quote, table, callout, FAQ, and 1.3.0's HowTo), emitting clean markdown so structure survives for quoting. Unknown or unrenderable blocks fall back to the post's plain text for that block, with a warning — never an error. FAQ blocks render as `**Q:** / **A:**` pairs; HowTo as an ordered list under its title.

### 1.2 `lib/robots.ts`

```ts
export const KNOWN_AI_CRAWLERS: ReadonlyArray<{ userAgent: string; label: string }>;
// GPTBot, ClaudeBot, Claude-User, PerplexityBot, Google-Extended, CCBot,
// Bytespider, Amazonbot, meta-externalagent — one place, one-line additions later.

export function generateRobotsTxt(settings: BlogSettings, config: ResolvedConfig): string;
```

Output: `User-agent: *` with `Disallow:` stanzas for the admin path and the API path, **followed by `Allow:` carve-outs for the public asset routes** — `{apiPath}/og/` and `{apiPath}/media/` — because social and image crawlers must be able to fetch `og:image` URLs and inline media, and a blanket API disallow would newly block them; per-bot `User-agent: X / Disallow: /` stanzas for each bot the owner has **blocked**; a `Sitemap:` line. Allowed bots need no stanza — absence of a block is permission. Settings stores only overrides (`crawlerPolicy: Record<string, 'allow' | 'block'>`, default empty = everything allowed), so extending `KNOWN_AI_CRAWLERS` later changes no stored data.

### 1.3 Routes

`src/api/llms-txt.ts` (serving both files) and `src/api/robots-txt.ts` export public GET handlers returning `text/plain` with a short s-maxage. Scaffolded wrappers: `app/llms.txt/route.ts`, `app/llms-full.txt/route.ts`, `app/robots.txt/route.ts`. If the consuming app already has a robots.txt, `init` detects the collision and skips it with a printed note rather than overwriting.

---

## 2. IndexNow

`src/lib/indexnow.ts`:

```ts
export function generateIndexNowKey(): string;               // called by migrate, stored in Settings
export async function pingIndexNow(urls: string[], settings, config): Promise<void>;
```

Pings `https://api.indexnow.org/indexnow` (propagates to Bing, Yandex, Naver, Seznam) with the changed URLs, the key, and `keyLocation` pointing at a new public GET route that serves the key as `text/plain` — the spec's `keyLocation` parameter means no root-level file is required.

**Triggers, wired into the existing post handlers:**
- draft/scheduled → published: ping the post URL.
- slug change on a published post: ping old and new URLs.
- published → unpublished/archived, or delete: ping the URL so engines re-crawl and find the redirect or 404.

**Best-effort by design**, the audit-write philosophy: a 3-second timeout, failures logged with `console.warn` and otherwise invisible. A publish never fails and never slows down because a search engine is unreachable. Off switch in Settings (`indexNowEnabled`, default true).

---

## 3. Redirects

### 3.1 Collection

```ts
interface Redirect {
  _id: ObjectId;
  from: string;            // path, normalized: leading slash, no trailing slash — unique index
  to: string;              // path or absolute URL
  statusCode: 301 | 302;   // default 301
  source: 'slug-change' | 'manual';
  createdBy: string;       // principal name, as in the audit log
  createdAt: Date;
}
```

`lib/redirects.ts` owns CRUD, lookup and the hygiene rules. All writes go through `requirePermission` — **editor and above** (redirects are content-adjacent, like editing any post) — and are audited. The 1.2.0 route-enumeration test forces this automatically the moment the route exists.

### 3.2 Hygiene rules (each one a named test)

1. **No chains.** Creating `B→C` rewrites any existing `A→B` to `A→C`. One hop, always.
2. **No loops.** Creating `X→Y` deletes any existing `Y→X`. Renaming a slug back cleanly undoes its redirect.
3. **No shadowing.** Creation refuses a `from` that resolves to a live published post. A redirect can never hide real content.
4. **Auto on slug change.** Changing the slug of a *published* post creates `old→new` (301, `source: 'slug-change'`) as a side effect of the save, attributed to the saver. Draft slug changes create nothing.

### 3.3 Resolution, two layers

1. **The blog catch-all page.** When `/blog/[slug]` finds no post, it checks the redirects collection directly (Node runtime, direct MongoDB) and issues the redirect. Zero cost on normal views; covers every slug-change redirect with no middleware.
2. **Scaffolded `middleware.ts`** for manual redirects outside the blog. Edge runtime cannot run the MongoDB driver, so the middleware fetches the full redirect manifest from a new public GET route (`ETag`-revalidated) and caches the parsed map in memory for ~60s. One fetch per instance per minute; per-request cost is a map lookup. The scaffolded matcher excludes `_next`, static assets and the API path; owners can narrow it further.

### 3.4 Admin

A **Redirects** page in the sidebar: table (from → to, status code, source, who, when) with delete, and a create form (from, to, 301/302) validating the hygiene rules server-side and surfacing refusals as field-level errors. Auto-created rows are visibly labeled `slug change`.

---

## 4. OG image generation

`lib/og-image.ts`: one function, `renderOgCard(post, settings): Promise<Buffer>` — a 1200×630 PNG. Template: brand-colored background, site name small, post title in large wrapped type, author and date. Colors (`ogBackground`, `ogAccent`) come from Settings, defaulting to `#0f172a` and `#2563eb` — the admin panel's existing dark-slate and blue.

**Renderer:** an SVG template rasterized by sharp (already a dependency). SVG text needs a font at runtime and serverless Linux images don't reliably ship one, so the package bundles one OFL-licensed font and points fontconfig at it via `FONTCONFIG_PATH` before the first render. **This environment-dependence is the release's highest technical risk.** The plan must include a smoke test that renders a card and asserts non-empty, correctly-sized PNG output; if review finds the approach flaky on Vercel, the renderer's internals swap to satori behind the same `renderOgCard` interface.

**Serving:** scaffolded `app/api/blog/og/[slug]/route.ts` → `src/api/og-image.ts`. Generated lazily on first request, stored through the existing media storage keyed by a hash of (title, author, colors) — a title edit regenerates, an unrelated save does not. Served with long immutable cache headers.

**Wiring:** the `og:image` fallback chain in `generateMetaTags` becomes explicit `seo.ogImage` → cover image → generated card URL. Every post now always has an `og:image`.

---

## 5. Structured data: one entity graph

`lib/jsonld.ts` gains, all with stable `@id`s derived from the site URL:

- **`Organization`** (`{siteUrl}#organization`) — name, logo (default OG image), URL.
- **`Person`** (`{siteUrl}#person-{slug(authorName)}`) — name, avatar, profile URL.
- **`WebSite`** (`{siteUrl}#website`) with **`SearchAction`** pointing at the blog search — the sitelinks-search-box markup, emitted on the blog listing page.
- **Article changes shape, not content:** `author` and `publisher` become `@id` references to the Person and Organization nodes instead of embedded anonymous copies. One graph, not many islands.
- **`HowTo`** — a new editor block, because honest HowTo markup needs authored steps: TipTap extension `src/editor/extensions/how-to.ts` (title + ordered steps, the FAQ block's exact pattern), an HTML renderer case, a markdown renderer case (for `llms-full.txt`), and `generateHowToStructuredData(post)` emitted when the block is present — exactly how FAQ works today.

---

## 6. AEO scoring

New checks in `lib/seo-scorer.ts`, same `SEOCheck` shape, grouped under an "AEO" heading in the existing SEO panel (the panel gains only the group header — no new UI machinery):

| Check id | Passes when |
|---|---|
| `aeo-answer-intro` | The first paragraph addresses the topic within ~60 words — what AI answers actually quote. |
| `aeo-question-heading` | At least one H2 is phrased as a question. |
| `aeo-structured-block` | A FAQ or HowTo block is present. |
| `aeo-extractable-content` | At least one list or table exists. |
| `aeo-author-identified` | The post has a named author (the Person entity will exist). |
| `aeo-llms-visible` | Published and not `noIndex`; **fails** with an explicit message when `noIndex` would hide the post from llms.txt. |
| `aeo-freshness` | Warns when `updatedAt` is more than 12 months old. |

---

## 7. Settings and admin surface

One new Settings section, **Crawlers & AI**: per-bot allow/block toggles rendered from `KNOWN_AI_CRAWLERS` (all "allow" until overridden), the llms.txt summary text, the two OG card colors, and the IndexNow switch. Plus the **Redirects** sidebar page (§3.4). Settings writes already flow through permissions and audit; the new fields ride along.

New `BlogSettings` fields, all optional with defaults so existing settings documents remain valid unread:

```ts
crawlerPolicy?: Record<string, 'allow' | 'block'>;  // keyed by userAgent, default {}
llmsSummary?: string;
ogBackground?: string;   // hex, default '#0f172a'
ogAccent?: string;       // hex, default '#2563eb'
indexNowEnabled?: boolean;  // default true
indexNowKey?: string;       // set by migrate, never shown in the UI
```

---

## 8. Scaffolding and migration

`init` additionally scaffolds: `middleware.ts` (skipped with a note if one exists — never merged), `app/robots.txt/route.ts` (same collision rule), `app/llms.txt/route.ts`, `app/llms-full.txt/route.ts`, `app/api/blog/og/[slug]/route.ts`, and the IndexNow key route. Each is the usual one-line re-export.

`migrate` gains, in its existing idempotent style: the `redirects` unique index on `from`, an IndexNow key generated **only if absent**, and crawler-policy defaults that **never overwrite a value an admin has set** — the exact guard pattern the 1.2.0 retention work established and tested.

Upgrades that bump the package but never re-run `init` keep working: no existing route changes behavior, and every new feature degrades to "not present" without its scaffolded file.

---

## 9. Error handling, stated once

Crawler-facing routes **degrade, never 500**: a post whose markdown rendering throws is skipped from llms-full.txt with a `console.warn`; a failed OG render falls back to the default OG image; robots.txt has no failure mode beyond empty overrides. IndexNow failures are invisible to authors. Only the redirect CRUD surfaces errors — a silently dropped redirect is a broken URL, the one silent failure this release exists to prevent.

## 10. Testing

The 1.2.0 discipline, unchanged:

- Every new lib module unit-tested against real MongoDB (memory server). The markdown serializer tested per block type, including the unknown-block fallback.
- The three redirect hygiene rules and auto-redirect each get named tests; chain-flattening and loop-deletion tested together (rename A→B→A).
- The route-enumeration test automatically fails if the redirects route ships without `requirePermission`.
- OG smoke test: render a card, assert a non-empty 1200×630 PNG — the canary for the fontconfig risk.
- IndexNow tested against a mocked endpoint: correct URL set per trigger, timeout respected, failure swallowed.
- One integration walk: publish → appears in llms.txt → slug change → old URL redirects, both URLs pinged → unpublish → gone from llms.txt.
- Existing tests: all pass unchanged; `git diff -- tests/` stays additive.

## Risks

| Risk | Mitigation |
|---|---|
| Fontconfig/sharp SVG text fails on some serverless hosts | Smoke test in CI; satori swap behind the same interface if it proves flaky |
| Middleware manifest fetch adds latency on cold instances | 60s in-memory cache, ETag revalidation, matcher excludes static assets |
| `llms-full.txt` grows unbounded on large blogs | Accepted for v1; a cap is a non-breaking config addition later |
| A blocked bot list goes stale as new AI crawlers appear | Single `KNOWN_AI_CRAWLERS` constant; additions are one-line, stored settings unaffected |
| Auto-redirect on slug change surprises an author | Visible `slug change` label in the Redirects admin; audit entry attributes it |
