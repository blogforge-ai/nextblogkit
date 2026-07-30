# next-blogpanel 1.4.0 (part 2 of 3) — The Page Variant System

**Date:** 2026-07-30
**Status:** Approved, ready for implementation planning
**Builds on:** the `isr-caching` branch (part 1) — the `settings-changed` revalidation event is what makes a variant switch take effect instantly.
**Release train:** part 2 of three specs shipping together as 1.4.0. Working version stays `1.3.0`.

## Summary

Clients pick how their blog looks from the admin panel: **nine listing variants** and **four post-page variants**, chosen site-wide in a new Settings → Appearance section with CSS-drawn wireframe thumbnails, applied through the existing page components, live instantly via part 1's revalidation. The variant sets were chosen interactively during brainstorm (visual companion, wireframe cards):

- **Listing (9):** `grid`, `list`, `magazine` (the three that exist today as the `layout` prop), plus `minimal` (no images, titles+dates), `masonry` (staggered tiles), `split` (alternating image left/right), `newspaper` (dense text columns, one lead image), `mosaic` (mixed-size photo tiles), `timeline` (dated vertical rail). Rejected: compact grid, featured+list, full-width banners.
- **Post (4):** `classic` (today's layout), `centered` (narrow single column, Medium-style), `split-header` (title beside cover), `minimal` (no cover/TOC/chrome). Rejected: hero-cover overlay.

Architecture decision (approach A of three): **CSS-first variants over shared markup** — one `variant` prop per page component, variants as CSS classes over the same `BlogCard`/post markup with minimal conditional deltas. Rejected: a component per variant (13× markup maintenance); a public variant registry (API surface we can layer on later without breaking).

Selection is **site-wide only** in this release; per-category/per-post overrides can layer on later without schema breaks.

## Goals

1. An admin switches the blog's look from Settings and sees it live on the site before the save response returns — no deploy, no cache wait.
2. Every variant renders the same data through the same components — no variant needs new queries or post fields.
3. Existing installs change nothing: components default to today's rendering, the old `layout` prop keeps working, old settings documents stay valid.
4. Every variant respects the `--nbp-*` theming variables — a themed site stays themed in every variant.
5. The picker needs zero maintained assets: thumbnails are CSS-drawn wireframes, not screenshots.

## Non-goals

- Per-category or per-post variant overrides (future layer; the site-wide fields don't preclude it).
- A public registry for consumer-defined variants (deliberately deferred — it would freeze API surface; approach A doesn't block adding it later).
- New post/media data to feed variants (e.g. a "featured" flag) — every variant works from existing fields.
- Live-preview iframes in the admin (rejected in brainstorm for weight; wireframe thumbnails chosen).

---

## 1. The variant contract (`src/lib/types.ts`)

```ts
export const LISTING_VARIANTS = [
  'grid', 'list', 'magazine', 'minimal', 'masonry',
  'split', 'newspaper', 'mosaic', 'timeline',
] as const;
export const POST_VARIANTS = ['classic', 'centered', 'split-header', 'minimal'] as const;
export type ListingVariant = (typeof LISTING_VARIANTS)[number];
export type PostVariant = (typeof POST_VARIANTS)[number];
```

`BlogSettingsSchema` gains `listingVariant: z.enum(LISTING_VARIANTS).optional()` and `postVariant: z.enum(POST_VARIANTS).optional()`; the `BlogSettings` interface gains the two optional fields. Absent means default (`'grid'` / `'classic'`) — which is byte-for-byte today's rendering, so every existing settings document keeps meaning what it meant. A stored value outside the enum (hand-edited DB) falls back to the default at the component boundary with a `[blogpanel]` console.warn — degrade, never crash a page.

## 2. `BlogListPage` (`variant` prop)

- New prop `variant?: ListingVariant`, default `'grid'`. The existing `layout?: 'grid' | 'list' | 'magazine'` prop remains as a **deprecated alias** (documented as such): when only `layout` is set it maps to the same-named variant; when both are set, `variant` wins. No existing call site changes behavior.
- Rendering stays one code path: the posts map to `BlogCard`s inside `<div className={"nbp-posts-" + variant}>` — the exact pattern the three current layouts already use (`src/components/BlogListPage.tsx:115`).
- Two knobs pass to `BlogCard`, both existing-markup-conditional rather than new markup:
  - `hideImage` — true for `minimal` and `timeline`; for `newspaper`, true for all but the first card (the lead image).
  - Orientation for `split` is pure CSS (`nth-child(even)` row reversal), not a prop.
- `timeline`'s prominent dates are CSS emphasis on the date `BlogCard` already renders — no new data.

## 3. `BlogPostPage` (`variant` prop)

New prop `variant?: PostVariant`, default `'classic'`. Each variant = a wrapper class (`nbp-post--<variant>`) + a preset over the component's existing toggles:

| Variant | Preset |
|---|---|
| `classic` | today's defaults, unchanged |
| `centered` | `tocPosition: 'top'`, narrow content container |
| `split-header` | title/meta beside the cover in a header row (the one real markup delta: a flex header container), content full-width below |
| `minimal` | cover hidden, `tocPosition: 'none'`, related posts and share buttons off |

Explicit props always override the preset — a consumer passing `showShareButtons={true}` on `minimal` gets share buttons. Precedence: explicit prop > variant preset > component default.

## 4. CSS (`src/styles/blog.css`)

One commented section per variant beside the existing three layout blocks. Techniques per variant: `masonry` via CSS columns; `split` via flex-row with `nth-child(even)` `flex-direction: row-reverse`; `timeline` via a left border rail + positioned date markers; `newspaper` via CSS `columns` on a text-mode card list with the lead card full-width; `mosaic` via a fixed grid-template with spanning tiles; `minimal` a spaced text list. All colors/radii/fonts through `--nbp-*` variables — a themed site stays themed in every variant. Every variant collapses to a sane single column inside the existing mobile media query.

## 5. Settings → components data flow

The scaffolded listing, `page/[n]`, category (both), and `[slug]` templates call `getSettings()` and pass `settings.listingVariant` / `settings.postVariant` to the components. These are ISR pages (part 1), so the read happens at regeneration, not per view. Saving Settings fires part 1's `settings-changed` event, which regenerates every blog surface — **the new look is live before the admin's save returns**. Upgraded installs that never re-scaffold keep passing nothing and render today's defaults; the docs' upgrade section shows the one-line `getSettings()` addition, mirroring the ISR carve-out.

## 6. The admin picker (`src/admin/VariantPicker.tsx`)

A new component rendering two labeled groups — "Listing layout" (9 tiles) and "Post layout" (4 tiles) — each tile a CSS-drawn wireframe skeleton (~15 lines of divs on `--nbp-*` tokens, one small `VariantThumb` sub-component per variant), the selected tile ring-highlighted, click to select. It mounts in a new **Appearance** section of `SettingsPage`, placed above Crawlers & AI, reading and writing `listingVariant`/`postVariant` through the page's existing settings load/save flow (no separate API). No screenshots, no iframes, nothing that drifts when styles change.

## 7. Error handling

- Unknown stored variant → default + one `[blogpanel]` warn (component boundary, §1).
- The picker renders only enum values from the constants — it cannot save an invalid value; the zod schema refuses one anyway.
- No new failure surface: variants change classes and presets, not data access.

## 8. Testing

- **Components:** every listing variant renders `nbp-posts-<variant>`; `minimal`/`timeline` cards render no `<img>`; `newspaper` renders exactly one image (the lead); `split` relies on CSS only (assert markup identical to `list` mode); `layout`→`variant` aliasing and `variant`-wins-over-`layout` pinned. Every post variant applies its preset; explicit props beat presets; `classic` output is byte-identical to today's (regression pin).
- **Settings:** schema accepts both fields, strips unknown values; invalid stored value falls back with a warn.
- **Templates:** scaffolded pages contain the `getSettings()` read and pass both variants (init/templates content tests + the transpile test that already validates every template).
- **Admin:** VariantPicker renders 9 + 4 tiles, selection round-trips through the settings save (existing SettingsPage test patterns).
- Full suite green throughout; `git diff -- tests/` additive; version stays `1.3.0`.

## Risks

| Risk | Mitigation |
|---|---|
| CSS-only fidelity limits on newspaper/mosaic | Accepted trade-off of approach A; wireframe thumbnails set matching expectations in the picker |
| `classic`/`grid` drift from today's rendering | The regression-pin tests assert default output is unchanged |
| Masonry via CSS columns reorders visual reading order (top-to-bottom per column) | Accepted and documented in the picker description — true of every CSS-columns masonry |
| Settings read in templates adds a query per regeneration | Regeneration-time only (ISR), not per view — negligible |
