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

Anything you omit falls back to the default below. `defineConfig` is a typing helper — it returns its argument unchanged, so the file is just an object with `BlogPanelConfig` inference attached.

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
│   └── settings/page.tsx           # SettingsPage
└── api/blog/
    ├── posts/route.ts
    ├── media/route.ts
    ├── media/file/[...key]/route.ts   # public GridFS image streaming
    ├── categories/route.ts
    ├── settings/route.ts
    ├── tokens/route.ts
    ├── sitemap.xml/route.ts
    └── rss.xml/route.ts
```

Plus `next-blogpanel.config.ts` and `.env.local.example` at the project root.

Every API route file is a one-line re-export, and the admin pages are near enough. The blog pages are full source built from atomic components, so they are the ones to edit when you want a different layout. Nothing is overwritten: if a file already exists, `init` logs `⚠ Skipping <path> (already exists)` and moves on.
