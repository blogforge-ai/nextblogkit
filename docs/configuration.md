# Configuration

Two things configure Next BlogPanel: environment variables, which carry secrets and connection details, and `next-blogpanel.config.ts`, which carries behaviour.

## Environment variables

Every variable is prefixed `BLOGPANEL_`. They are read on the server only — none of them is exposed to the browser.

### Required

| Variable | Notes |
|---|---|
| `BLOGPANEL_MONGODB_URI` | Any MongoDB connection string. Atlas, self-hosted, or `mongodb://localhost:27017/blog`. |
| `BLOGPANEL_API_KEY` | Master key for the admin panel and the API. Must be at least 32 characters — startup fails otherwise. Generate one with `openssl rand -hex 32`. |

### Optional

| Variable | Default | Notes |
|---|---|---|
| `BLOGPANEL_MONGODB_DB` | database named in the URI | Overrides the database name. |
| `BLOGPANEL_SITE_URL` | `""` | Absolute site URL. Used for canonical tags, sitemap entries and RSS links. |
| `BLOGPANEL_SITE_NAME` | `"Blog"` | Appears in meta titles, RSS and the sitemap. |
| `BLOGPANEL_STORAGE` | auto | `gridfs` or `r2`. Forces a backend regardless of what else is set. |
| `BLOGPANEL_R2_ACCOUNT_ID` | — | Cloudflare account ID. |
| `BLOGPANEL_R2_ACCESS_KEY` | — | R2 access key ID. |
| `BLOGPANEL_R2_SECRET_KEY` | — | R2 secret access key. |
| `BLOGPANEL_R2_BUCKET` | — | Bucket name. |
| `BLOGPANEL_R2_PUBLIC_URL` | — | Public base URL of the bucket, e.g. `https://media.example.com`. |

The five `BLOGPANEL_R2_*` variables are all-or-nothing. When every one of them holds a non-empty value, R2 becomes the storage backend automatically; otherwise MongoDB GridFS is used. There is no partial mode. Because the check only tests for non-emptiness, leaving the placeholder values from the generated `.env.local.example` in place is enough to select R2 — see [storage.md](storage.md).

Configuration errors are reported at startup as a single `Next BlogPanel configuration error:` message listing every missing or invalid variable.

## `next-blogpanel.config.ts`

`init` writes a minimal file:

```typescript
import { defineConfig } from 'next-blogpanel';

export default defineConfig({
  basePath: '/blog',
  adminPath: '/admin/blog',
  apiPath: '/api/blog',
  auth: {
    strategy: 'api-key',
  },
});
```

Anything you omit falls back to the default below, including individual keys inside `editor`, `seo`, `auth`, `features`, `theme`, `hooks` and `audit` — you can set `editor.maxImageSize`, or `audit.retentionDays`, on its own without restating every other key in that group. `defineConfig` is a typing helper — it returns its argument unchanged, so the file is just an object with `BlogPanelUserConfig` inference attached.

### Getting the config to the server

The config file does nothing on its own. Nothing in the package looks for it, imports it, or reads it from disk — it reaches the server only because something imports it and hands it over:

```typescript
// app/next-blogpanel.setup.ts — written by `init`
import { setConfig } from 'next-blogpanel';
import config from '../next-blogpanel.config';

setConfig(config);
```

`init` generates that module inside your app directory and adds a one-line `import '<…>/next-blogpanel.setup';` to the top of every file it scaffolds — every API route, both layouts, every page. That looks redundant and it is not. Next.js instantiates server modules per route entry, so module-level state set while handling one route is not guaranteed to be visible to the copy of that module serving another. `setConfig()` stores the merged config on `globalThis`, which every bundle in the process shares, and importing the setup module everywhere guarantees that whichever route Next.js loads first has already installed it.

**If you write your own route handler or server component that calls a `next-blogpanel` API, add the same import to it.** One line at the top:

```typescript
import '../../next-blogpanel.setup';
```

Omitting it is usually harmless — a second route in the same process will have installed the config already — but "usually" is the problem, and one value refuses to depend on it. GridFS media URLs are built from `apiPath` and then written permanently into the media document *and* into the body of every post that embeds the image, so they cannot be repaired by fixing the config later. Rather than guess `/api/blog`, an upload that reaches a runtime with no config installed fails with:

```
Next BlogPanel: no configuration has been installed in this server runtime, so
the URL for this GridFS upload cannot be resolved.
```

Nothing is written to storage when that happens. Add the setup import to the route and retry.

`setConfig` is exported from `next-blogpanel` and `next-blogpanel/lib`, so you can call it directly instead of using the generated module if you prefer, and you can call it more than once. Each call merges over whatever is currently installed — the defaults on the very first call in this process, and the previously installed config on every call after that — not over the defaults every time. That distinction matters the moment you call it a second time yourself: if the generated setup module has already installed your full config and you then call `setConfig({ theme: { darkMode: false } })` from your own code, only `theme.darkMode` changes. Every other key, including `apiPath`, keeps the value already installed rather than resetting to its default. Redundant calls with identical arguments — which is what happens when the setup module is imported by many routes and evaluated more than once — are safe and order-independent either way.

Changing `apiPath` in a later call is still allowed, but not silent: `setConfig` logs a console warning naming the old and new value, because `apiPath` is baked into GridFS media URLs already written to the database and into the body of every post that embeds one of those images.

### Paths

| Key | Default | What it controls |
|---|---|---|
| `basePath` | `/blog` | Public blog URL prefix. Post links, category links, breadcrumbs, share URLs. |
| `adminPath` | `/admin/blog` | Admin panel URL prefix. Sidebar nav targets. |
| `apiPath` | `/api/blog` | API URL prefix. Every admin fetch, the search box, and the URL GridFS images are served from. |

These three are independent and none of them has to contain the word "blog". Set them at `init` time with `--blog-path`, `--admin-path` and `--api-path`, and the flags flow into the scaffolded folder names, the props inside the generated files, and this config file at once.

`init` rejects two shapes of input before writing anything:

- A path that resolves to the site root — `/`, `""`, `///` — because it would collide with the host app's own `app/page.tsx`.
- Two paths that resolve to the same directory, because one tree would silently be dropped on top of the other.

Leading and trailing slashes are normalised, so `articles`, `/articles` and `/articles/` are the same input.

### Pagination and excerpts

| Key | Default | Notes |
|---|---|---|
| `postsPerPage` | `10` | Default page size. |
| `excerptLength` | `160` | Characters used when an excerpt is auto-generated from content. |
| `codeHighlighter` | `'shiki'` | `'shiki'` or `'prism'`. |

### `editor`

| Key | Default | Notes |
|---|---|---|
| `blocks` | all 15 block types | `paragraph`, `heading`, `image`, `codeBlock`, `blockquote`, `bulletList`, `orderedList`, `taskList`, `table`, `embed`, `horizontalRule`, `callout`, `tableOfContents`, `faq`, `html` |
| `maxImageSize` | `2 * 1024 * 1024` | **Ceiling on the stored result.** Enforced by compression, never by rejection. |
| `maxUploadSize` | `10 * 1024 * 1024` | **Ceiling on the raw upload.** Enforced by rejection, before the file is buffered. |
| `imageFormats` | `['jpg','jpeg','png','gif','webp','svg']` | |
| `autosaveInterval` | `30000` | Milliseconds between editor autosaves. |

The two size keys point in opposite directions and are easy to swap by mistake:

- Raise `maxUploadSize` to let bigger originals in the door. Anything above it gets a `413 FILE_TOO_LARGE`.
- Raise `maxImageSize` to allow bigger files to be *kept*. It is a compression target, not a gate — a 5MB photo under a 2MB ceiling is stored at under 2MB, not rejected.

Both defaults live in `src/lib/limits.ts` so there is exactly one definition of each number. The full behaviour, including what happens when compression cannot reach the target, is in [storage.md](storage.md).

### `seo`

| Key | Default | Notes |
|---|---|---|
| `titleTemplate` | `'%s \| %siteName%'` | |
| `defaultOgImage` | — | Fallback Open Graph image. |
| `generateRSS` | `true` | |
| `generateSitemap` | `true` | |
| `structuredData` | `true` | JSON-LD output. |
| `minContentLength` | `300` | Word count the SEO scorer treats as the minimum for a `pass`. |

### `features`

All default to `true`: `search`, `relatedPosts`, `readingProgress`, `tableOfContents`, `shareButtons`, `darkMode`, `scheduling`, `revisionHistory`, `imageOptimization`.

### `auth`

| Key | Default | Notes |
|---|---|---|
| `strategy` | `'api-key'` | `'api-key'`, `'custom'` or `'credentials'`. |
| `verify` | — | `(request: Request) => Promise<boolean>` for `'custom'`. |
| `admins` | — | Optional list of admin identifiers. |

### `theme`

`theme.variables` is a `Record<string, string>` of `--nbp-*` overrides and `theme.darkMode` toggles the dark palette. See [theming.md](theming.md).

### `hooks`

Optional async callbacks: `beforePublish(post)`, `afterPublish(post)`, `beforeDelete(post)`, `onMediaUpload(media)`.

### `audit`

| Key | Default | Notes |
|---|---|---|
| `retentionDays` | `90` | How long entries in the `nbk_audit` collection are kept. `0` disables expiry — entries are kept forever. |

Every mutation of a post, category, media item, setting or token is recorded to `nbk_audit`; see [api.md](api.md#audit) for what gets written and when. Retention is enforced by a MongoDB TTL index on the entry's timestamp, sized from `retentionDays * 86400` seconds, and it is created by `next-blogpanel migrate`:

```bash
npx next-blogpanel migrate
```

`0` means "never expire" — `migrate` simply does not create the TTL index in that case, rather than creating one with an effectively-infinite value.

**Changing `retentionDays` after the index already exists breaks the next `migrate` run — it does not just fail to update.** The TTL index is named `at_1` (MongoDB's default name for an ascending index on `at`) and already exists with `expireAfterSeconds` set to the old value. Asking `createIndex` for the *same* key pattern with a *different* `expireAfterSeconds` is a hard conflict, not a silent no-op or an in-place update — MongoDB refuses with an error to that effect ("An equivalent index already exists with the same name but different options"). `migrate` does not catch this specifically, so the error propagates, `next-blogpanel migrate` prints `✗ Migration failed` and exits non-zero, and — because the audit index step runs *before* `ensureIndexes()` in `migrate` — every other index that call would have created or repaired is skipped for that run too, not just the audit one.

If you need to change the retention window on a database that has already run `migrate` at least once, drop the existing index yourself first, then re-run `migrate`:

```js
// in a mongo shell or a one-off script
db.nbk_audit.dropIndex('at_1');
```

```bash
npx next-blogpanel migrate
```

This is a gap worth knowing about before you pick a value, not a bug you are expected to hit day-to-day: most installs set `retentionDays` once, before the first `migrate`, and never touch it again. But it does mean "just bump the number and redeploy" is not safe once the index already exists — a deploy pipeline that runs `migrate` unconditionally on every release will fail loudly the first time someone changes it without also dropping the old index.

## CLI

```bash
npx next-blogpanel init      # scaffold into your Next.js project
npx next-blogpanel migrate   # create indexes, upgrade a pre-1.0 media schema
npx next-blogpanel seed      # insert three example categories and one post
npx next-blogpanel health    # check MongoDB, R2 and environment variables
```

The CLI reads `.env.local` and then `.env` from the current directory, with the same precedence Next.js uses, and never overrides a variable already present in the process environment.

### `init` flags

| Flag | Default |
|---|---|
| `--blog-path <path>` | `/blog` |
| `--admin-path <path>` | `/admin/blog` |
| `--api-path <path>` | `/api/blog` |
| `--no-example` | accepted, currently has no effect — use `seed` to add example content |

`init` requires a `package.json` with `next` as a dependency and an `app/` or `src/app/` directory. It writes into whichever of those two exists.

### `health` output

Reports MongoDB connectivity, R2 connectivity, and whether the required environment variables parse. R2 reports `○ Not configured (optional)` rather than failing when its variables are absent — that is the normal state for a GridFS install.

## What `init` scaffolds

With the default paths:

```
app/
├── next-blogpanel.setup.ts         # installs next-blogpanel.config.ts at runtime
├── blog/
│   ├── layout.tsx                  # imports next-blogpanel/styles/blog.css
│   ├── page.tsx                    # list, search, categories, pagination
│   ├── [slug]/page.tsx             # post page with generateMetadata
│   └── category/[slug]/page.tsx    # category filter page
├── admin/blog/
│   ├── layout.tsx                  # AdminLayout, wired with all three paths
│   ├── page.tsx                    # Dashboard
│   ├── posts/page.tsx              # PostList
│   ├── new/page.tsx                # PostEditor
│   ├── [id]/edit/page.tsx          # PostEditor with postId
│   ├── media/page.tsx              # MediaLibrary
│   ├── categories/page.tsx         # CategoryManager
│   ├── settings/page.tsx           # SettingsPage
│   └── audit/page.tsx              # AuditLog
└── api/blog/
    ├── posts/route.ts
    ├── media/route.ts
    ├── media/file/[...key]/route.ts   # public GridFS image streaming
    ├── categories/route.ts
    ├── settings/route.ts
    ├── tokens/route.ts
    ├── audit/route.ts
    ├── sitemap.xml/route.ts
    └── rss.xml/route.ts
```

Plus `next-blogpanel.config.ts` and `.env.local.example` at the project root.

Every API route file is a one-line re-export plus the setup import, and the admin pages are near enough. The blog pages are full source built from atomic components, so they are the ones to edit when you want a different layout. Nothing is overwritten: if a file already exists, `init` logs `⚠ Skipping <path> (already exists)` and moves on.

Keep the `import '…/next-blogpanel.setup';` line when you edit a scaffolded file — see [Getting the config to the server](#getting-the-config-to-the-server) for what it does.
