# next-blogpanel 1.0.0 — Design

**Date:** 2026-07-25
**Status:** Approved, ready for implementation planning
**Supersedes:** `nextblogkit@0.7.4`

## Summary

Rename `nextblogkit` to `next-blogpanel` and ship it as `1.0.0`. Alongside the rename, fix
three defects that share one root cause — configuration keys that look authoritative but are
never read — replace Cloudflare R2 with a zero-setup MongoDB GridFS default, cap stored images
at 2MB through forced optimization, and split the 1,044-line README into a short quick start
plus reference docs.

This is a single breaking release. Users of `nextblogkit` migrate via a documented sed script.

## Goals

1. One name, applied consistently across every surface.
2. Make `/blog` vs `/blogs` structurally impossible to get wrong.
3. A working blog with no storage account, no R2, no third-party signup.
4. Every stored image under 2MB, without rejecting ordinary camera photos.
5. Docs a reader can finish before deciding whether to install.

## Non-goals

- Multi-author accounts or role-based permissions. Auth stays single API key.
- A hosted service. This remains a self-hosted npm package.
- Renaming public component names (`BlogCard`, `BlogPostPage`, …). They describe blogs, not the
  brand, and churning them buys nothing.

---

## 1. Rename

`next-blogpanel` is unregistered on npm. `nextblogkit` has seven published versions
(0.6.0–0.7.4) that stay up and get deprecated with a pointer.

| Surface | Before | After |
|---|---|---|
| npm package | `nextblogkit` | `next-blogpanel` |
| Subpath exports | `nextblogkit/components`, `/admin`, `/lib`, `/editor`, `/api/*`, `/styles/*` | `next-blogpanel/…` (same subpaths) |
| CLI bin | `nextblogkit` | `next-blogpanel` |
| Config file | `nextblogkit.config.ts` | `next-blogpanel.config.ts` |
| Env prefix | `NEXTBLOGKIT_*` | `BLOGPANEL_*` |
| Config type | `NextBlogKitConfig` | `BlogPanelConfig` |
| CSS classes | `nbk-*` | `nbp-*` |
| CSS variables | `--nbk-*` | `--nbp-*` |
| sessionStorage key | `nbk_api_key` | `blogpanel_api_key` |
| Log prefix | `[nextblogkit]` | `[blogpanel]` |
| Display name | NextBlogKit | Next BlogPanel |
| Repository | `butterblogs/nextblogkit` | `butterblogs/next-blogpanel` |

### Why `BLOGPANEL_` rather than `NEXT_BLOGPANEL_`

Next.js gives `NEXT_PUBLIC_` a hard meaning: inline this into the client bundle. A variable named
`NEXT_BLOGPANEL_API_KEY` is one underscore of misreading away from looking client-safe, and that
key is a full write credential for the blog. `BLOGPANEL_` has no such adjacency.

### Files touched

Every file under `src/`. The mechanical renames (`nbk-` → `nbp-`, `NEXTBLOGKIT_` → `BLOGPANEL_`,
import specifiers) are a scripted find-and-replace; the judgment calls are:

- `src/lib/config.ts:4-22` — env schema keys.
- `src/lib/types.ts` — `NextBlogKitConfig` interface and every reference.
- `src/cli/init.ts:63,87` — config filename and `.env.local.example` contents.
- `src/cli/index.ts:38-39` — commander program name and description.
- `src/admin/hooks.ts:22` — sessionStorage key. **Existing admin sessions log out once.** Acceptable
  and expected on a major version; noted in the migration doc.
- `src/styles/*.css` — five files, all `--nbk-`/`nbk-` occurrences.

### Migration

- `npm deprecate nextblogkit "Renamed to next-blogpanel. See https://github.com/butterblogs/next-blogpanel"`.
- `docs/migrating-from-nextblogkit.md` — a sed script covering all renames, plus the two changes a
  script cannot do: the `r2Key` → `storageKey` data migration (§3) and re-running `init` if custom
  paths were used (§2).

---

## 2. Paths

### The defect

`src/cli/index.ts:45-47` accepts `--blog-path`, `--admin-path`, `--api-path`. `src/cli/init.ts:70-72`
writes them into the generated config. But `src/cli/templates.ts` hardcodes every scaffolded path —
`blog/layout.tsx`, `admin/blog/page.tsx`, `api/blog/posts/route.ts`, and so on across all 19
templates. Running `init --blog-path /blogs` produces a config that says `/blogs` and a folder tree
that says `/blog`. The two can never agree.

The same defect appears at runtime. `AdminLayout.tsx:14-21` correctly derives its nav from
`adminPath`, but nine links elsewhere hardcode the default:

- `src/admin/Dashboard.tsx:99,120,135,138`
- `src/admin/PostList.tsx:97,151,196,211`
- `src/admin/PostEditor.tsx:120`

Set `adminPath: '/admin/articles'` and the sidebar works while every button in the panel 404s.

### The fix

**Scaffolding.** `getTemplates(options)` derives both file paths and template contents from
`blogPath` / `adminPath` / `apiPath`. Leading slash stripped, used as the directory under `app/`.
No literal `blog/` survives in `templates.ts`.

**Runtime.** `src/admin/hooks.ts` gains `setAdminPath` / `getAdminPath` beside the existing
`setApiBase` / `setBasePath` (`hooks.ts:5-18`). `AdminLayout` sets all three on mount. The nine
hardcoded links read `getAdminPath()`.

**Also.** `src/admin/SettingsPage.tsx:263,289` builds its sample curl from `getApiBase()` instead of
a literal `/api/blog`.

**Storage keys.** `src/lib/storage.ts:59` prefixes objects with `blog/`, and `:108` lists with the
same prefix. That is storage layout, unrelated to the public route, and it should never have
carried the route's name. Becomes `media/`.

### Defaults and documentation

Defaults stay singular — `/blog`, `/admin/blog`, `/api/blog` — matching current code. The docs state
the rule once, in the quick start, rather than hedging across 56 separate mentions:

> Three independent paths, and all three are defaults you own. Set them at `init` and every
> scaffolded folder, link, and fetch follows. Nothing in the package hardcodes the word "blog."

`init` warns if a target directory already exists with content from a different path configuration.

---

## 3. Storage

### Current state

`StorageProvider` is declared as an interface at `src/lib/storage.ts:23-27` and nothing dispatches
through it. `src/api/media.ts:79,129` constructs `R2StorageProvider` directly. `src/lib/image.ts:1,15,58`
types its parameter as the concrete class. The interface is decoration.

Consequences: a fresh install cannot upload an image. `api/media.ts:52-58` returns 503 when R2 is
unconfigured, and the editor falls back to `blob:` URLs that vanish on reload.

### Design

**Provider selection.** `getStorageProvider()` in `lib/storage.ts` returns `R2StorageProvider` when
all five R2 variables are present, otherwise `GridFSStorageProvider`. `BLOGPANEL_STORAGE=gridfs|r2`
overrides. Selection is logged once at startup so the choice is never a mystery.

**GridFS provider.** Implements the same three methods against the existing MongoDB connection from
`lib/db.ts`, bucket name `media`. No new account, no new env var, no new dependency — the `mongodb`
driver ships `GridFSBucket`.

**Serving.** New route `${apiPath}/media/file/[...key]` streams objects with
`Cache-Control: public, max-age=31536000, immutable`. Added to `templates.ts` and exported as
`src/api/media-file.ts`.

This route is **deliberately unauthenticated** — images are public assets referenced from public
posts. Every other media operation stays behind `requireAuth`. This asymmetry is called out in the
API docs so nobody "fixes" it later.

**Type correction.** `lib/image.ts` parameters become the `StorageProvider` interface. Behavior
unchanged; the concrete-class dependency was always a mistake.

**Upload path.** `api/media.ts` calls `getStorageProvider()`. The `isR2Configured()` gate at
`media.ts:52-58` is deleted — uploads work on a fresh install. The editor's `blob:` fallback and the
README's "Local Development (without R2)" section both disappear.

### Schema migration

- `Media.r2Key` → `Media.storageKey` (`types.ts:56,71`).
- New `Media.provider: 'gridfs' | 'r2'`, so mixed-provider libraries delete correctly.
- `cli/migrate.ts` renames the field on existing documents, backfills `provider: 'r2'` for them, and
  rebuilds the unique index at `db.ts:57`. Idempotent — safe to run twice.

### SVG is a stored-XSS vector under GridFS

Worth stating plainly because this is a **regression the storage change introduces**. SVG is in
`allowedTypes` (`api/media.ts:72`). Today R2 serves it from a separate origin
(`media.yourdomain.com`), which contains the damage. GridFS serves from the application's own
origin, so an SVG carrying `<script>` becomes same-origin stored XSS against the admin panel.

Mitigation: the media-file route sends `Content-Security-Policy: default-src 'none'; sandbox` and
`X-Content-Type-Options: nosniff` for every object, and `Content-Disposition: inline` only for
raster types. This neutralizes script execution without dropping SVG support.

### Free-tier comparison (for `docs/storage.md`)

GridFS is the default because MongoDB is already a hard requirement — every alternative adds an
account. Its honest cost: no CDN (images stream through the Next.js server) and roughly 512MB on the
Atlas free tier, which after WebP conversion and the 2MB cap is comfortably over 2,000 images.

| Option | Free tier | Setup | Trade-off |
|---|---|---|---|
| **MongoDB GridFS** (default) | Shares your Atlas 512MB | None | No CDN; served by your server |
| **Cloudflare R2** | 10GB, 10M reads/mo, no egress fees | 5 env vars + bucket | Best at scale; recommended upgrade |
| Vercel Blob | ~1GB | Zero on Vercel | Ties the free path to one host |
| Supabase Storage | 1GB | Project + keys | Another dashboard |
| Backblaze B2 | 10GB | Bucket + keys | Needs a CDN in front to be cheap |
| ImageKit | 20GB bandwidth/mo | Account | Transforms included; another vendor |
| UploadThing | 2GB | Account | Simplest API of the third parties |

`StorageProvider` becomes documented public API, so any of these is roughly a 40-line class.

---

## 4. Image pipeline — 2MB cap via forced optimization

### The defect

Three independent size limits, none connected to each other, and the config key is dead:

- `src/lib/config.ts:77` — `editor.maxImageSize: 10MB`. **Declared in the type at `types.ts:339` and
  never read by anything.**
- `src/api/media.ts:61` — hardcoded `10 * 1024 * 1024`.
- `src/editor/extensions/image-upload.ts:23` — hardcoded `10 * 1024 * 1024`.

Same disease as §2: a config key that looks authoritative and does nothing.

### Behavior

Two keys, each with one job, both read from config instead of hardcoded:

- **`editor.maxImageSize`** (default **2MB**) — the ceiling on the **stored** result. Enforced by the
  compression ladder in `lib/image.ts`, never by rejection.
- **`editor.maxUploadSize`** (default **10MB**) — the raw **ingest** ceiling. The point past which a
  request is refused before buffering, protecting serverless memory and timeouts.

Which limit each caller enforces matters, and getting it backwards would defeat the whole feature.
`src/editor/extensions/image-upload.ts:59,133,152` rejects client-side before upload; it must check
**`maxUploadSize`**, not `maxImageSize`. If the editor checked the 2MB stored ceiling, a 5MB camera
photo would be refused in the browser and never reach the ladder that exists to compress it.
`api/media.ts` likewise gates on `maxUploadSize` only.

```
upload 5.2MB JPEG
  → webp q85     2.9MB  ✗
  → webp q75     1.8MB  ✓  stored

upload 12MB JPEG
  → rejected: over 10MB ingest limit
```

### Compression ladder

In `lib/image.ts`, replacing the single fixed `webp({ quality: 85 })` at `image.ts:34`:

```
QUALITY_STEPS  = [85, 75, 65, 55]
DIMENSION_CAPS = [none, 2560, 1920]

for cap in DIMENSION_CAPS:
  for q in QUALITY_STEPS:
    pipe = sharp(buf)
    if cap is not none:
      pipe = pipe.resize(cap, null, { withoutEnlargement: true })   // width only, aspect preserved
    out = pipe.webp({ quality: q }).toBuffer()
    if out.length <= maxImageSize: return out
throw ImageTooLargeError
```

The first pass (`cap = none`) applies no resize at all, so an image already under the ceiling is
stored at native dimensions — the ladder only degrades what it has to.

Returns on first success, so the common case is a single encode. Worst case is 12 encodes before
`ImageTooLargeError`, which surfaces as a 422 naming the achieved size — reachable only for
pathological input, since a 1920px q55 WebP essentially always lands under 2MB.

**SVG bypasses the ladder.** Sharp cannot meaningfully compress it and resizing is meaningless. SVG
over `maxImageSize` is hard-rejected; a 2MB SVG is pathological by definition.

### Responsive sizes must now be awaited

`image.ts:39-45` fires `generateResponsiveSizes` without awaiting and swallows failures. That was
tolerable writing to R2 over the network; it is not tolerable now. Serverless runtimes may freeze or
kill the process once the response is returned, so background GridFS writes would silently vanish
and the media library would show broken thumbnails.

The responsive set and thumbnail are awaited before responding. Costs a few hundred milliseconds on
upload; buys correctness. Derived sizes (640–1920w, 200px thumb) are inherently under the cap and
need no ladder.

---

## 5. Documentation and offering

### Problems in the current README (1,044 lines)

- **Line 5 is a ButterBlogs sponsor block** — placed above the fold, before the reader knows what the
  package is. Moves to the bottom.
- **Line 12** headlines "Cloudflare R2 storage" as a feature; **line 24** lists R2 under
  Prerequisites. Both become false under §3.
- **Line 940**, "Local Development (without R2)" — obsolete, deleted.
- Package Exports, API Routes, and Components reference sections sit between "install" and "working
  blog," padding the only path that matters on first read.

### New structure

`README.md`, ~250 lines: what it is, five-minute quick start, configuration essentials, links out.

- `docs/configuration.md` — every config key, including which are required
- `docs/components.md` — page-level and atomic components
- `docs/api.md` — routes, auth, sample payloads
- `docs/theming.md` — CSS variables, presets, dark mode
- `docs/storage.md` — providers, the comparison table, writing your own
- `docs/migrating-from-nextblogkit.md` — the 0.7.4 → 1.0.0 path

### Positioning

> A drop-in blog engine for Next.js — admin panel, block editor, SEO, and media, all backed by your
> own MongoDB.

`package.json` `description` and `keywords` updated to match; `cloudflare-r2` drops out of keywords,
`mongodb` and `gridfs` stay.

### Naming concern, recorded

`next-blogpanel` names the admin panel, while roughly 60% of the package is public-facing: 14
components in `src/components/`, the SEO engine, RSS, sitemap, and prose styles. The name may cost
discovery among people searching for a Next.js blog engine. Raised and accepted; the docs
compensate by leading with "blog engine" in the description and keywords.

---

## 6. Testing

`package.json` declares `"test": "vitest run"` with zero test files and no vitest config. For a
release that renames a schema field, migrates existing documents, and swaps the storage backend,
that gap is the main risk. Adding `vitest.config.ts` and a focused suite:

| Area | Test |
|---|---|
| Paths | `getTemplates({blogPath:'/blogs',…})` emits `blogs/` paths and no literal `blog/` |
| Paths | Generated template contents contain no hardcoded `/admin/blog` |
| Storage | `getStorageProvider()` picks R2 with full env, GridFS without, honors the override |
| Storage | GridFS upload → list → delete round-trip |
| Image | 5MB fixture lands ≤2MB; ladder returns on first success |
| Image | Oversized SVG is rejected rather than run through sharp |
| Image | File over `maxUploadSize` is refused before buffering |
| Image | Editor extension gates on `maxUploadSize`, so a 5MB photo reaches the ladder rather than being refused in the browser |
| Migration | `r2Key` → `storageKey` rename is idempotent and backfills `provider` |

MongoDB-touching tests run against `mongodb-memory-server`.

---

## Risks

| Risk | Mitigation |
|---|---|
| GridFS default exhausts a 512MB Atlas free tier | 2MB cap makes the budget explicit; `docs/storage.md` states the math and the R2 upgrade path |
| Images served through the app add server load | Immutable cache headers; R2 documented as the scale-up |
| Existing users' media breaks on field rename | `migrate` is idempotent and backfills `provider: 'r2'`; migration doc calls it out as the one non-scriptable step |
| Awaiting responsive sizes slows uploads | Bounded by the ladder; correctness on serverless outweighs a few hundred ms |
| SVG stored-XSS under same-origin serving | CSP sandbox + `nosniff` on the media-file route |

## Sequencing

Rename first (mechanical, touches everything, blocks the rest). Then paths, then storage plus the
image pipeline together — they share `api/media.ts` and `lib/image.ts` — then tests, then docs last
so they describe shipped behavior rather than intent.

## Out of scope

Removal of the committed `.tgz` build artifacts in the repo root (untracked by git, local clutter
only). Component renames. Anything touching auth strategy.
