# Page Variant System Implementation Plan (1.4.0 part 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nine admin-selectable listing variants and four post-page variants, chosen from a wireframe picker in Settings → Appearance, applied through the existing components, live instantly via part 1's `settings-changed` revalidation.

**Architecture:** CSS-first over shared markup: one `variant` prop per page component; listing variants are `nbp-posts-<variant>` classes over the same `BlogCard`s (plus a `hideImage` knob); post variants are presets over `BlogPostPage`'s existing toggles plus a wrapper class. Settings carry two optional enum fields; scaffolded ISR pages read them at regeneration time.

**Tech Stack:** Existing React/CSS/zod/vitest stack — no new dependencies.

**Spec:** `docs/superpowers/specs/2026-07-30-page-variants-design.md`. Branch: `isr-caching` (continues the 1.4.0 train; part 1's revalidation events already exist here).

## Global Constraints

- All existing tests pass unchanged (645 at start); `git diff -- tests/` additive except template-content assertions that must change with the templates — call each out.
- `pnpm typecheck && pnpm lint && pnpm test` green before every commit; version stays **1.3.0**; never push/publish.
- Precedence everywhere: **explicit prop > variant preset > component default**. Defaults `'grid'` / `'classic'` must render byte-identically to today (regression-pinned).
- All variant CSS uses `--nbp-*` variables only — no hardcoded colors/fonts/radii beyond neutral structure.
- Variant names, exact and closed: listing `grid list magazine minimal masonry split newspaper mosaic timeline`; post `classic centered split-header minimal`.
- Commit style: plain imperative sentence + trailer `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`.

## File Structure (locked in)

```
src/lib/types.ts             constants, types, settings fields, coercers   (Task 1)
src/components/BlogCard.tsx  hideImage prop                                (Task 2)
src/components/BlogListPage.tsx  variant prop + alias                      (Task 2)
src/styles/blog.css          six new listing blocks + three post wrappers  (Tasks 2-3)
src/components/BlogPostPage.tsx  variant presets + split-header row        (Task 3)
src/admin/VariantPicker.tsx  the wireframe picker                          (Task 4)
src/admin/SettingsPage.tsx   Appearance section                            (Task 4)
src/cli/templates.ts         getSettings + variant pass-through            (Task 5)
docs/components.md, configuration.md, api.md                               (Task 6)
```

---

### Task 1: The variant contract

**Files:**
- Modify: `src/lib/types.ts` (constants near the top, settings schema at `BlogSettingsSchema`, interface at `BlogSettings`)
- Test: `tests/lib/variants.test.ts`

**Interfaces — Produces (every later task uses these exact names):**

```ts
export const LISTING_VARIANTS = ['grid', 'list', 'magazine', 'minimal', 'masonry', 'split', 'newspaper', 'mosaic', 'timeline'] as const;
export const POST_VARIANTS = ['classic', 'centered', 'split-header', 'minimal'] as const;
export type ListingVariant = (typeof LISTING_VARIANTS)[number];
export type PostVariant = (typeof POST_VARIANTS)[number];
export function coerceListingVariant(value: unknown): ListingVariant;  // unknown → 'grid' + one [blogpanel] warn
export function coercePostVariant(value: unknown): PostVariant;        // unknown → 'classic' + one [blogpanel] warn
```

Settings: `listingVariant: z.enum(LISTING_VARIANTS).optional()` and `postVariant: z.enum(POST_VARIANTS).optional()` in `BlogSettingsSchema`; `listingVariant?: ListingVariant; postVariant?: PostVariant;` on the `BlogSettings` interface.

- [ ] **Step 1: Write the failing test**

`tests/lib/variants.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import {
  LISTING_VARIANTS, POST_VARIANTS,
  coerceListingVariant, coercePostVariant,
  BlogSettingsSchema,
} from '../../src/lib/types';

describe('variant constants', () => {
  it('are the exact closed sets the spec names', () => {
    expect([...LISTING_VARIANTS]).toEqual([
      'grid', 'list', 'magazine', 'minimal', 'masonry', 'split', 'newspaper', 'mosaic', 'timeline',
    ]);
    expect([...POST_VARIANTS]).toEqual(['classic', 'centered', 'split-header', 'minimal']);
  });
});

describe('coercers', () => {
  it('pass valid values through', () => {
    expect(coerceListingVariant('timeline')).toBe('timeline');
    expect(coercePostVariant('split-header')).toBe('split-header');
  });

  it('fall back with a warn on anything else — a hand-edited DB must not crash a page', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(coerceListingVariant('funky')).toBe('grid');
    expect(coercePostVariant(42)).toBe('classic');
    expect(coerceListingVariant(undefined)).toBe('grid');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[blogpanel]'));
    warn.mockRestore();
  });

  it('undefined coerces silently — absent is normal, not a defect', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    coerceListingVariant(undefined);
    coercePostVariant(undefined);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('settings schema', () => {
  it('accepts the new fields and refuses out-of-enum values', () => {
    expect(BlogSettingsSchema.partial().safeParse({ listingVariant: 'mosaic', postVariant: 'centered' }).success).toBe(true);
    expect(BlogSettingsSchema.partial().safeParse({ listingVariant: 'compact' }).success).toBe(false);
  });
});
```

- [ ] **Step 2: Run to verify it fails.** `pnpm vitest run tests/lib/variants.test.ts` — FAIL (exports missing).

- [ ] **Step 3: Implement in `src/lib/types.ts`**

Near the top (after the existing imports/early types):

```ts
// ============================================================
// Page variants (1.4.0) — the closed sets the admin picker offers.
// ============================================================

export const LISTING_VARIANTS = [
  'grid', 'list', 'magazine', 'minimal', 'masonry',
  'split', 'newspaper', 'mosaic', 'timeline',
] as const;
export const POST_VARIANTS = ['classic', 'centered', 'split-header', 'minimal'] as const;
export type ListingVariant = (typeof LISTING_VARIANTS)[number];
export type PostVariant = (typeof POST_VARIANTS)[number];

/**
 * A stored variant the enum doesn't know (hand-edited DB, a future version's
 * value read by an old install) renders the default rather than crashing the
 * page. `undefined` is the normal "not configured" state and coerces silently;
 * anything else present-but-unknown is reported once per call.
 */
export function coerceListingVariant(value: unknown): ListingVariant {
  if ((LISTING_VARIANTS as readonly string[]).includes(value as string)) return value as ListingVariant;
  if (value !== undefined) {
    console.warn(`[blogpanel] Unknown listing variant ${JSON.stringify(value)} — rendering 'grid'.`);
  }
  return 'grid';
}

export function coercePostVariant(value: unknown): PostVariant {
  if ((POST_VARIANTS as readonly string[]).includes(value as string)) return value as PostVariant;
  if (value !== undefined) {
    console.warn(`[blogpanel] Unknown post variant ${JSON.stringify(value)} — rendering 'classic'.`);
  }
  return 'classic';
}
```

In `BlogSettingsSchema` (after `indexNowEnabled`): the two `z.enum(...)` fields; on the `BlogSettings` interface: the two optional fields. Export nothing new from barrels — `types.ts` is already re-exported.

- [ ] **Step 4: Run to verify PASS, then the full suite.** Note the warn-test expectation shape: `toHaveBeenCalledWith(expect.stringContaining('[blogpanel]'))` — single string argument; match the implementation (one template-literal argument, as written above).

- [ ] **Step 5: Commit**

```bash
git add src/lib/types.ts tests/lib/variants.test.ts
git commit -m "Define the closed variant sets and their safe coercers

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 2: Listing variants end-to-end

**Files:**
- Modify: `src/components/BlogCard.tsx` (`hideImage` prop), `src/components/BlogListPage.tsx` (`variant` prop + alias), `src/styles/blog.css` (six new blocks + mobile additions)
- Test: `tests/components/BlogListPage.variants.test.tsx`

**Interfaces:**
- Consumes: `ListingVariant`, `coerceListingVariant` from `../lib/types` (Task 1).
- Produces: `BlogListPage`'s `variant?: ListingVariant` prop (Task 5 passes it); `BlogCard`'s `hideImage?: boolean` prop. The `layout` prop stays working as a deprecated alias; `variant` wins when both set.

- [ ] **Step 1: Write the failing test**

`tests/components/BlogListPage.variants.test.tsx` (jsdom docblock + render pattern from `tests/components/BlogListPage.test.tsx` — reuse its post-fixture shape):

```tsx
// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { BlogListPage } from '../../src/components/BlogListPage';
import { LISTING_VARIANTS } from '../../src/lib/types';

afterEach(cleanup);

const post = (slug: string) => ({
  slug, title: `T ${slug}`, excerpt: 'x', categories: [], readingTime: 1,
  coverImage: { url: `/img/${slug}.png` }, author: { name: 'A' }, publishedAt: '2026-07-01',
});
const posts = [post('a'), post('b'), post('c')];
const renderVariant = (props: Record<string, unknown>) =>
  render(<BlogListPage posts={posts} total={3} {...props} />);

describe('listing variants', () => {
  it.each([...LISTING_VARIANTS])('renders the nbp-posts-%s container', (variant) => {
    const { container } = renderVariant({ variant });
    expect(container.querySelector(`.nbp-posts-${variant}`)).not.toBeNull();
  });

  it('minimal and timeline render no images', () => {
    for (const variant of ['minimal', 'timeline']) {
      const { container, unmount } = renderVariant({ variant });
      expect(container.querySelectorAll('.nbp-card-image')).toHaveLength(0);
      unmount();
    }
  });

  it('newspaper keeps exactly the lead image', () => {
    const { container } = renderVariant({ variant: 'newspaper' });
    expect(container.querySelectorAll('.nbp-card-image')).toHaveLength(1);
  });

  it('split renders the same markup as list — the zig-zag is pure CSS', () => {
    const splitHtml = renderVariant({ variant: 'split' }).container.querySelector('.nbp-blog-main')!.innerHTML;
    const listHtml = renderVariant({ variant: 'list' }).container.querySelector('.nbp-blog-main')!.innerHTML;
    expect(splitHtml.replace(/nbp-posts-split/g, 'nbp-posts-list')).toBe(listHtml);
  });

  it('the layout prop still works as an alias, and variant wins over it', () => {
    const aliased = renderVariant({ layout: 'magazine' });
    expect(aliased.container.querySelector('.nbp-posts-magazine')).not.toBeNull();
    aliased.unmount();
    const both = renderVariant({ layout: 'magazine', variant: 'mosaic' });
    expect(both.container.querySelector('.nbp-posts-mosaic')).not.toBeNull();
    expect(both.container.querySelector('.nbp-posts-magazine')).toBeNull();
  });

  it('the default is grid, unchanged from today', () => {
    const { container } = renderVariant({});
    expect(container.querySelector('.nbp-posts-grid')).not.toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify it fails** (unknown variants render `nbp-posts-undefined`-style containers or images persist).

- [ ] **Step 3: Implement**

`BlogCard.tsx`: add `hideImage?: boolean` to props (default `false`); the cover block becomes `{post.coverImage && !hideImage && (<div className="nbp-card-image">…)}`.

`BlogListPage.tsx`:
- Props: add `variant?: ListingVariant;` (import the type + `coerceListingVariant`); document `layout` as `/** @deprecated alias for `variant` — kept for pre-1.4.0 call sites; `variant` wins when both are set. */`.
- Resolution, before the return: `const resolved: ListingVariant = variant ? coerceListingVariant(variant) : coerceListingVariant(layout);` — note `layout`'s destructured default `'grid'` makes the no-props case coerce silently to `'grid'`.
- Container: `nbp-posts-${resolved}`.
- Card mapping: `const cardLayout = resolved === 'list' || resolved === 'split' ? 'horizontal' : 'vertical';` and `hideImage={resolved === 'minimal' || resolved === 'timeline' || (resolved === 'newspaper' && index > 0)}` (switch the `.map` to `(post, index)`).

`blog.css`, after the existing `.nbp-posts-magazine` block — six new sections, each commented, all on `--nbp-*` tokens:

```css
/* ---- Variant: minimal — no images, generous text list ---- */
.nbp-posts-minimal { display: flex; flex-direction: column; gap: 2.5rem; }
.nbp-posts-minimal .nbp-card { border: none; background: transparent; box-shadow: none; }
.nbp-posts-minimal .nbp-card-excerpt { display: none; }
.nbp-posts-minimal .nbp-card-title { font-size: 1.35rem; }

/* ---- Variant: masonry — CSS columns; cards must not break across columns ---- */
.nbp-posts-masonry { columns: 3; column-gap: 1.5rem; }
.nbp-posts-masonry .nbp-card { break-inside: avoid; margin-bottom: 1.5rem; display: inline-block; width: 100%; }

/* ---- Variant: split — horizontal rows that alternate image side, pure CSS ---- */
.nbp-posts-split { display: flex; flex-direction: column; gap: 1.5rem; }
.nbp-posts-split .nbp-card-horizontal:nth-child(even) .nbp-card-link { flex-direction: row-reverse; }

/* ---- Variant: newspaper — dense text columns under a full-width lead ---- */
.nbp-posts-newspaper { columns: 3; column-gap: 2rem; column-rule: 1px solid var(--nbp-border); }
.nbp-posts-newspaper .nbp-card { break-inside: avoid; margin-bottom: 1.25rem; border: none; background: transparent; box-shadow: none; }
.nbp-posts-newspaper .nbp-card:first-child { column-span: all; border-bottom: 1px solid var(--nbp-border); padding-bottom: 1.25rem; }
.nbp-posts-newspaper .nbp-card-title { font-size: 1.05rem; }
.nbp-posts-newspaper .nbp-card:first-child .nbp-card-title { font-size: 1.6rem; }

/* ---- Variant: mosaic — mixed-size tiles, image-led ---- */
.nbp-posts-mosaic { display: grid; grid-template-columns: repeat(4, 1fr); grid-auto-rows: 11rem; gap: 1rem; }
.nbp-posts-mosaic .nbp-card { position: relative; overflow: hidden; }
.nbp-posts-mosaic .nbp-card:nth-child(6n + 1) { grid-column: span 2; grid-row: span 2; }
.nbp-posts-mosaic .nbp-card:nth-child(6n + 4) { grid-column: span 2; }
.nbp-posts-mosaic .nbp-card-image { position: absolute; inset: 0; }
.nbp-posts-mosaic .nbp-card-image img { width: 100%; height: 100%; object-fit: cover; }
.nbp-posts-mosaic .nbp-card-content { position: absolute; inset: auto 0 0 0; padding: 0.75rem 1rem; background: color-mix(in srgb, var(--nbp-bg) 85%, transparent); }
.nbp-posts-mosaic .nbp-card-excerpt, .nbp-posts-mosaic .nbp-card-meta { display: none; }

/* ---- Variant: timeline — dated entries on a vertical rail ---- */
.nbp-posts-timeline { position: relative; display: flex; flex-direction: column; gap: 2rem; padding-left: 2rem; }
.nbp-posts-timeline::before { content: ''; position: absolute; left: 0.5rem; top: 0; bottom: 0; width: 2px; background: var(--nbp-border); }
.nbp-posts-timeline .nbp-card { position: relative; border: none; background: transparent; box-shadow: none; }
.nbp-posts-timeline .nbp-card::before { content: ''; position: absolute; left: -1.85rem; top: 0.45rem; width: 0.7rem; height: 0.7rem; border-radius: 50%; background: var(--nbp-primary); }
.nbp-posts-timeline .nbp-card-meta { font-weight: 600; }
.nbp-posts-timeline .nbp-card-excerpt { display: none; }
```

And inside the existing mobile media query block: `.nbp-posts-masonry, .nbp-posts-newspaper { columns: 1; } .nbp-posts-mosaic { grid-template-columns: 1fr; grid-auto-rows: 13rem; } .nbp-posts-mosaic .nbp-card { grid-column: auto !important; grid-row: auto !important; } .nbp-posts-split .nbp-card-horizontal:nth-child(even) .nbp-card-link { flex-direction: column; }` — verify the existing mobile rules for `.nbp-card-horizontal` (they likely already stack columns) and mirror their approach.

Adjust selectors to BlogCard's real internals while implementing (`.nbp-card-link` is the flex row in horizontal mode — confirmed at `src/components/BlogCard.tsx:48`; if the horizontal flex lives on a different element, target that one and say so in the report).

- [ ] **Step 4: Run the variants test + full suite. Then commit**

```bash
git add src/components/BlogCard.tsx src/components/BlogListPage.tsx src/styles/blog.css tests/components/BlogListPage.variants.test.tsx
git commit -m "Give the listing nine admin-selectable variants

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 3: Post-page variants

**Files:**
- Modify: `src/components/BlogPostPage.tsx`, `src/styles/blog.css` (three wrapper sections)
- Test: `tests/components/BlogPostPage.variants.test.tsx`

**Interfaces:**
- Consumes: `PostVariant`, `coercePostVariant` (Task 1).
- Produces: `BlogPostPage`'s `variant?: PostVariant` prop (Task 5 passes it). Preset resolution rule (the load-bearing part): the four preset-controlled props lose their destructuring defaults so "not passed" is distinguishable; precedence explicit prop > preset > default.

- [ ] **Step 1: Write the failing test**

`tests/components/BlogPostPage.variants.test.tsx` (reuse the post fixture + render pattern from `tests/components/BlogPostPage.jsonld.test.tsx`, including any required props it passes):

```tsx
// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { BlogPostPage } from '../../src/components/BlogPostPage';

afterEach(cleanup);

// Copy the fixture builder from BlogPostPage.jsonld.test.tsx verbatim; it
// must include a coverImage and enough headings that the TOC renders.
declare const makePost: () => any; // replace with the real fixture import/copy

const renderVariant = (props: Record<string, unknown> = {}) =>
  render(<BlogPostPage post={makePost()} {...props} />);

describe('post variants', () => {
  it('classic output is byte-identical to passing no variant — the regression pin', () => {
    const a = renderVariant({}).container.innerHTML;
    cleanup();
    const b = renderVariant({ variant: 'classic' }).container.innerHTML;
    expect(b).toBe(a);
  });

  it.each(['centered', 'split-header', 'minimal'] as const)('%s applies its wrapper class', (variant) => {
    const { container } = renderVariant({ variant });
    expect(container.querySelector(`.nbp-post--${variant}`)).not.toBeNull();
  });

  it('minimal hides the cover, TOC, share and related', () => {
    const { container } = renderVariant({ variant: 'minimal' });
    expect(container.querySelector('.nbp-post-cover')).toBeNull();
    expect(container.querySelector('.nbp-toc')).toBeNull();
    expect(container.querySelector('.nbp-share-buttons')).toBeNull();
  });

  it('explicit props beat the preset', () => {
    const { container } = renderVariant({ variant: 'minimal', showShareButtons: true });
    expect(container.querySelector('.nbp-share-buttons')).not.toBeNull();
  });

  it('split-header renders the title/cover header row', () => {
    const { container } = renderVariant({ variant: 'split-header' });
    expect(container.querySelector('.nbp-post-header-split')).not.toBeNull();
    expect(container.querySelector('.nbp-post-header-split .nbp-post-cover')).not.toBeNull();
  });
});
```

Before running, replace the `declare const makePost` line with the real fixture (copy it from the jsonld test file); verify the actual class names for cover (`.nbp-post-cover`), TOC and share buttons against the component/`blog.css` and adjust the selectors to the real ones — the assertions' *meanings* are the contract.

- [ ] **Step 2: Run to verify failure, then implement `BlogPostPage.tsx`**

- Props: add `variant?: PostVariant;` and REMOVE the destructuring defaults from exactly `tocPosition`, `showRelatedPosts`, `showShareButtons` (leave `showAuthor` and others untouched unless a preset needs them). Then:

```ts
const PRESETS: Record<PostVariant, { tocPosition?: 'sidebar' | 'top' | 'none'; showRelatedPosts?: boolean; showShareButtons?: boolean; hideCover?: boolean; }> = {
  classic: {},
  centered: { tocPosition: 'top' },
  'split-header': {},
  minimal: { tocPosition: 'none', showRelatedPosts: false, showShareButtons: false, hideCover: true },
};

const v = coercePostVariant(variant);
const preset = PRESETS[v];
const resolvedToc = tocPosition ?? preset.tocPosition ?? 'sidebar';
const resolvedRelated = showRelatedPosts ?? preset.showRelatedPosts ?? true;
const resolvedShare = showShareButtons ?? preset.showShareButtons ?? true;
const hideCover = preset.hideCover ?? false;
```

Use the resolved values everywhere the raw props were used. Wrapper class: the root `<article>`'s class list gains `` `nbp-post--${v}` `` (yes, also `nbp-post--classic` — harmless, and it makes the class deterministic; the regression pin then requires the DEFAULT no-variant render to also produce `nbp-post--classic`, which it does since the coercer defaults there — byte-identical holds).
- Cover rendering gates on `!hideCover`.
- Split-header markup delta: when `v === 'split-header'`, the existing header (categories/title/meta) and the cover render inside `<div className="nbp-post-header-split">` as two columns; otherwise markup is exactly today's. Keep it one conditional wrapper, not a parallel header implementation.

- [ ] **Step 3: CSS** — append to `blog.css`:

```css
/* ---- Post variant: centered — narrow single column ---- */
.nbp-post--centered .nbp-post-content-wrap, .nbp-post--centered .nbp-post-header { max-width: 42rem; margin-left: auto; margin-right: auto; }

/* ---- Post variant: split-header — title beside cover ---- */
.nbp-post-header-split { display: flex; gap: 2rem; align-items: center; margin-bottom: 2rem; }
.nbp-post-header-split > * { flex: 1 1 0; min-width: 0; }

/* ---- Post variant: minimal — width relaxed, chrome gone via presets ---- */
.nbp-post--minimal .nbp-post-content-wrap { max-width: 42rem; margin-left: auto; margin-right: auto; }
```

Verify `.nbp-post-content-wrap`/`.nbp-post-header` against the component's real content-container classes and adjust; add `.nbp-post-header-split { flex-direction: column; }` to the mobile media query.

- [ ] **Step 4: Run tests + full suite. Commit**

```bash
git add src/components/BlogPostPage.tsx src/styles/blog.css tests/components/BlogPostPage.variants.test.tsx
git commit -m "Give the post page four admin-selectable variants

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 4: The Appearance picker

**Files:**
- Create: `src/admin/VariantPicker.tsx`
- Modify: `src/admin/SettingsPage.tsx` (Appearance section above Crawlers & AI), `src/admin/index.ts` (export), `src/styles/admin.css` (picker styles)
- Test: `tests/admin/VariantPicker.test.tsx` + one SettingsPage assertion

**Interfaces:**
- Consumes: `LISTING_VARIANTS`, `POST_VARIANTS` types/constants (Task 1); SettingsPage's existing settings state/update flow (read how CrawlersSection binds fields — `src/admin/SettingsPage.tsx`, the `update` helper — and bind the same way).
- Produces: `VariantPicker` component with props `{ listingVariant?: ListingVariant; postVariant?: PostVariant; onChange: (patch: { listingVariant?: ListingVariant; postVariant?: PostVariant }) => void }`.

- [ ] **Step 1: Write the failing test**

`tests/admin/VariantPicker.test.tsx` (jsdom; RTL patterns from `tests/admin/redirect-manager.test.tsx`):

```tsx
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { VariantPicker } from '../../src/admin/VariantPicker';
import { LISTING_VARIANTS, POST_VARIANTS } from '../../src/lib/types';

afterEach(cleanup);

describe('VariantPicker', () => {
  it('renders one tile per variant, thirteen total', () => {
    const { container } = render(<VariantPicker onChange={() => {}} />);
    expect(container.querySelectorAll('.nbp-variant-tile')).toHaveLength(LISTING_VARIANTS.length + POST_VARIANTS.length);
  });

  it('marks the current selections (defaults when unset)', () => {
    const { container } = render(<VariantPicker listingVariant="mosaic" onChange={() => {}} />);
    expect(container.querySelector('.nbp-variant-tile.selected[data-variant="mosaic"]')).not.toBeNull();
    expect(container.querySelector('.nbp-variant-tile.selected[data-variant="classic"]')).not.toBeNull();
  });

  it('clicking a tile reports a patch for its group only', () => {
    const onChange = vi.fn();
    const { container } = render(<VariantPicker onChange={onChange} />);
    fireEvent.click(container.querySelector('[data-variant="timeline"]')!);
    expect(onChange).toHaveBeenCalledWith({ listingVariant: 'timeline' });
    fireEvent.click(container.querySelector('[data-variant="centered"]')!);
    expect(onChange).toHaveBeenCalledWith({ postVariant: 'centered' });
  });
});
```

- [ ] **Step 2: Implement `VariantPicker.tsx`**

Structure: two `<fieldset>`-style groups ("Listing layout", "Post layout"); each variant a `<button type="button" data-variant={name} className={...'nbp-variant-tile' + selected}>` containing a `<VariantThumb name={...} />` + a label. Thumbnails are CSS-drawn skeletons built from two tiny primitives:

```tsx
const Bar = ({ w = '100%', h = 5, o = 1 }: { w?: string | number; h?: number; o?: number }) => (
  <span className="nbp-vt-bar" style={{ width: w, height: h, opacity: o }} />
);
const Img = ({ w = '100%', h = 18 }: { w?: string | number; h?: number }) => (
  <span className="nbp-vt-img" style={{ width: w, height: h }} />
);
const Row = ({ children }: { children: React.ReactNode }) => <span className="nbp-vt-row">{children}</span>;
const Col = ({ children, flex = 1 }: { children: React.ReactNode; flex?: number }) => (
  <span className="nbp-vt-col" style={{ flex }}>{children}</span>
);
```

Thumb compositions, one per variant (compact but complete — these are the wireframes the user approved, miniaturized):

```tsx
const THUMBS: Record<string, React.ReactNode> = {
  grid: <><Row><Col><Img /><Bar /></Col><Col><Img /><Bar /></Col><Col><Img /><Bar /></Col></Row><Row><Col><Img h={14} /></Col><Col><Img h={14} /></Col><Col><Img h={14} /></Col></Row></>,
  list: <><Row><Img w="36%" h={14} /><Col><Bar h={6} /><Bar w="60%" /></Col></Row><Row><Img w="36%" h={14} /><Col><Bar h={6} /><Bar w="60%" /></Col></Row></>,
  magazine: <><Img h={22} /><Bar w="70%" h={6} /><Row><Col><Img h={10} /></Col><Col><Img h={10} /></Col><Col><Img h={10} /></Col></Row></>,
  minimal: <><Bar w="80%" h={7} /><Bar w="26%" o={0.5} /><Bar w="64%" h={7} /><Bar w="26%" o={0.5} /><Bar w="72%" h={7} /></>,
  masonry: <Row><Col><Img h={22} /><Img h={12} /></Col><Col><Img h={12} /><Img h={22} /></Col><Col><Img h={17} /><Img h={14} /></Col></Row>,
  split: <><Row><Img w="42%" h={16} /><Col><Bar h={6} /><Bar w="70%" /></Col></Row><Row><Col><Bar h={6} /><Bar w="70%" /></Col><Img w="42%" h={16} /></Row></>,
  newspaper: <Row><Col flex={1.5}><Bar h={7} /><Img h={16} /><Bar /></Col><Col><Bar h={6} /><Bar /><Bar w="80%" /></Col><Col><Bar h={6} /><Bar w="70%" /></Col></Row>,
  mosaic: <><Row><Col flex={2}><Img h={24} /></Col><Col><Img h={11} /><Img h={11} /></Col></Row><Row><Col><Img h={12} /></Col><Col><Img h={12} /></Col><Col flex={1.5}><Img h={12} /></Col></Row></>,
  timeline: <Row><span className="nbp-vt-rail" /><Col><Bar w="25%" o={0.5} /><Bar w="85%" h={6} /><Bar w="25%" o={0.5} /><Bar w="68%" h={6} /></Col></Row>,
  classic: <><Bar w="70%" h={7} /><Img h={16} /><Row><Col flex={2.6}><Bar /><Bar /><Bar w="85%" /></Col><Col><Bar o={0.6} /><Bar w="80%" o={0.6} /></Col></Row></>,
  centered: <><Bar w="60%" h={7} /><Img w="70%" h={14} /><Bar w="70%" /><Bar w="70%" /><Bar w="60%" /></>,
  'split-header': <><Row><Col><Bar h={8} /><Bar w="75%" h={8} /></Col><Img w="44%" h={18} /></Row><Bar /><Bar w="88%" /></>,
  minimalPost: <><Bar w="64%" h={7} /><Bar w="26%" o={0.5} /><Bar /><Bar /><Bar w="80%" /></>,
};
```

(`minimal` appears in both groups — key the post one `minimalPost` in the map and resolve by group when rendering, so `data-variant` still says `minimal`.) Centered thumb bars/images need `margin: 0 auto` — handled by a `.nbp-vt-center` modifier class on that tile's thumb container.

`admin.css`: `.nbp-variant-grid` (grid of tiles), `.nbp-variant-tile` (card-like button, `--nbp-border`, hover, `.selected` with a `--nbp-primary` ring), `.nbp-vt-row/.nbp-vt-col` (flex, gap 3px), `.nbp-vt-bar/.nbp-vt-img` (display:block, border-radius 2px, backgrounds `--nbp-border` / `--nbp-text-muted`), `.nbp-vt-rail` (2px wide, full height, `--nbp-text-muted`), thumb container fixed height ~72px with overflow hidden.

- [ ] **Step 3: Mount in `SettingsPage.tsx`** — a new `AppearanceSection` between Custom CSS and `CrawlersSection`, binding through the page's existing settings-state update helper: `<VariantPicker listingVariant={settings.listingVariant} postVariant={settings.postVariant} onChange={(patch) => update(patch)} />` (match the real update-helper name/shape from CrawlersSection). Extend the existing SettingsPage test with one assertion that the Appearance section and 13 tiles render.

- [ ] **Step 4: Run admin tests + full suite. Commit**

```bash
git add src/admin/VariantPicker.tsx src/admin/SettingsPage.tsx src/admin/index.ts src/styles/admin.css tests/admin/
git commit -m "Add the Appearance picker with wireframe variant thumbnails

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 5: Wire the scaffolded templates

**Files:**
- Modify: `src/cli/templates.ts` — the listing, `page/[n]`, category, category `page/[n]`, and `[slug]` templates
- Test: additions to `tests/cli/init.test.ts`

**Interfaces:** Consumes `getSettings` (already exported from `next-blogpanel/lib`? verify — it's in `src/lib/db.ts`; check `src/lib/index.ts` exports it and add it if absent, noting the addition), plus the components' `variant` props (Tasks 2-3).

- [ ] **Step 1: Template edits.** In each of the four listing/category templates: add `getSettings` to the `next-blogpanel/lib` import; inside the component body add `const settings = await getSettings();` beside the existing fetches (join the existing `Promise.all` where one exists); pass `variant={settings.listingVariant}` — the templates currently render `BlogCard` grids directly rather than `BlogListPage`, so ALSO pass the same knowledge the component encodes: **check each template's actual structure first** — where a template renders raw `BlogCard`s inside `nbp-posts-grid` (the listing/pagination/category templates do), change the container class to `` nbp-posts-${settings.listingVariant ?? 'grid'} `` via `coerceListingVariant` imported from `next-blogpanel/lib`, and mirror Task 2's `cardLayout`/`hideImage` logic inline (it is four lines; duplicating the component's mapping in the template is the honest cost of the templates not using `BlogListPage` — note it in the report as a candidate future refactor). In the `[slug]` template: `const settings = await getSettings();` and pass `variant={settings.postVariant}`… **check first**: the `[slug]` template composes atomic components rather than `BlogPostPage` (it renders `AuthorCard`/`BreadcrumbNav` directly). If so, apply only the pieces a template can honestly apply — the wrapper class `` nbp-post--${coercePostVariant(settings.postVariant)} `` on its article container and the cover/TOC/share conditionals that exist in that template, mirroring Task 3's preset table inline. Record precisely which preset knobs the template honors.
- [ ] **Step 2: Tests** — extend the ISR describe block in `tests/cli/init.test.ts`: each of the five templates contains `getSettings` and either `variant={settings.` or `coerceListingVariant`/`coercePostVariant`; run `pnpm vitest run tests/cli/` (the transpile test re-validates every template).
- [ ] **Step 3: Full suite. Commit**

```bash
git add src/cli/templates.ts src/lib/index.ts tests/cli/init.test.ts
git commit -m "Let the scaffolded pages render the variants Settings chose

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 6: Docs and final verification

**Files:**
- Modify: `docs/components.md` (variants section: both prop tables, the layout-prop deprecation, the masonry reading-order note), `docs/configuration.md` (Appearance section: what the picker sets, instant effect via revalidation), `docs/api.md` (the 1.4.0 upgrade section grows: settings-driven variants need the `getSettings()` line in hand-upgraded pages; new scaffolds get it free)

- [ ] **Step 1: Write the three doc sections** in each file's existing voice; factual claims only — the variant name lists, the precedence rule (explicit prop > preset > default), the deprecation, the CSS-masonry column-order caveat, and the upgrade carve-out mirroring the ISR one.
- [ ] **Step 2: Final gates.** `pnpm typecheck && pnpm lint && pnpm test && pnpm build` all green; version still `1.3.0`; `git diff isr-caching-start --stat` sanity (or `git log --oneline` review) — only planned files.
- [ ] **Step 3: Commit**

```bash
git add docs/
git commit -m "Document the variant system

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

## Self-Review

**Spec coverage:** §1 contract + coercers + settings fields → Task 1. §2 listing prop/alias/hideImage/orientation → Task 2 (alias precedence and split-markup-identity tests included). §3 post presets/precedence/split-header/wrapper → Task 3 (classic regression pin included; the destructuring-default removal is the load-bearing implementation note). §4 CSS per variant on `--nbp-*` + mobile → Tasks 2-3 with concrete CSS. §5 settings→template flow → Task 5, including the honest complication the spec glossed: scaffolded templates compose atomic components rather than the page components, so they mirror the mapping inline — recorded as a future refactor candidate rather than silently absorbed. §6 picker → Task 4 with all 13 thumbs as real code. §7 error handling → Task 1 coercers + picker's enum-only tiles. §8 testing → distributed per task as specified.

**Placeholder scan:** Task 3's `declare const makePost` is explicitly an instruction to copy the named existing fixture before running — the source is named exactly. Tasks 3/5 contain verify-then-adjust notes for class names and template structure; each names the file and the invariant that governs the adjustment. No TBDs.

**Type consistency:** `ListingVariant`/`PostVariant`/`coerceListingVariant`/`coercePostVariant`/`LISTING_VARIANTS`/`POST_VARIANTS` defined once (Task 1), consumed with identical names in 2-5. `hideImage` (Task 2) and `variant` props consistent. `nbp-posts-<variant>`, `nbp-post--<variant>`, `nbp-variant-tile`, `nbp-vt-*` class names consistent across components, CSS, and tests.
