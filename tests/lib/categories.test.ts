/**
 * Unit coverage for the category-value resolver introduced in 1.1.0.
 *
 * The field `post.categories` is typed `z.array(z.string())` and stores
 * *slugs* — that is what `updateCategoryPostCount()` counts with and what
 * `/blog/category/[slug]` routes on. The admin panel sends slugs; an API
 * consumer naturally sends names, and nothing used to notice. These are the
 * matching rules that turn either into the canonical slug, plus the display
 * side that turns a slug back into a human label.
 */
import { describe, it, expect } from 'vitest';
import {
  resolveCategorySlugs,
  categoryLabel,
  humanizeSlug,
  normalizeCategoryKey,
  unmatchedCategoryWarning,
} from '../../src/lib/categories';

const CATEGORIES = [
  { name: 'AI Search & Discovery', slug: 'ai-search-discovery' },
  { name: 'Engineering', slug: 'engineering' },
];

describe('resolveCategorySlugs', () => {
  it('passes an exact slug through untouched', () => {
    expect(resolveCategorySlugs(['engineering'], CATEGORIES)).toEqual({
      categories: ['engineering'],
      unmatched: [],
    });
  });

  it('resolves a category name to its slug', () => {
    expect(resolveCategorySlugs(['AI Search & Discovery'], CATEGORIES).categories).toEqual([
      'ai-search-discovery',
    ]);
  });

  it('matches names case-insensitively and tolerates surrounding/repeated whitespace', () => {
    expect(resolveCategorySlugs(['  ai search & discovery '], CATEGORIES).categories).toEqual([
      'ai-search-discovery',
    ]);
    expect(resolveCategorySlugs(['AI  Search  &  Discovery'], CATEGORIES).categories).toEqual([
      'ai-search-discovery',
    ]);
    expect(resolveCategorySlugs(['ENGINEERING'], CATEGORIES).categories).toEqual(['engineering']);
  });

  it('tolerates case and whitespace on slugs too', () => {
    expect(resolveCategorySlugs([' Engineering '], CATEGORIES).categories).toEqual(['engineering']);
  });

  it('prefers an exact slug match over a name match', () => {
    // Pathological but decidable: one category is *named* the same string that
    // is another category's slug. The exact slug wins, because the slug is the
    // canonical stored form and the only value with a guaranteed 1:1 mapping.
    const tricky = [
      { name: 'Engineering', slug: 'eng' },
      { name: 'eng', slug: 'engineering' },
    ];
    expect(resolveCategorySlugs(['eng'], tricky).categories).toEqual(['eng']);
  });

  it('does not guess past case and whitespace — punctuation differences are not a match', () => {
    // "AI Search and Discovery" is plausibly a *different* category from
    // "AI Search & Discovery". Normalising punctuation away would invent data.
    const { categories, unmatched } = resolveCategorySlugs(
      ['AI Search and Discovery'],
      CATEGORIES
    );
    expect(categories).toEqual(['AI Search and Discovery']);
    expect(unmatched).toEqual(['AI Search and Discovery']);
  });

  it('passes an unmatched value through and reports it — never drops it, never invents a category', () => {
    const { categories, unmatched } = resolveCategorySlugs(
      ['engineering', 'Ghost Category'],
      CATEGORIES
    );
    expect(categories).toEqual(['engineering', 'Ghost Category']);
    expect(unmatched).toEqual(['Ghost Category']);
  });

  it('dedupes values that resolve to the same slug, keeping first-seen order', () => {
    const { categories } = resolveCategorySlugs(
      ['AI Search & Discovery', 'ai-search-discovery', 'Engineering'],
      CATEGORIES
    );
    expect(categories).toEqual(['ai-search-discovery', 'engineering']);
  });

  it('drops blank entries', () => {
    expect(resolveCategorySlugs(['', '   ', 'engineering'], CATEGORIES)).toEqual({
      categories: ['engineering'],
      unmatched: [],
    });
  });

  it('with no categories defined, every value is unmatched and preserved', () => {
    expect(resolveCategorySlugs(['Anything'], [])).toEqual({
      categories: ['Anything'],
      unmatched: ['Anything'],
    });
  });

  it('is idempotent — re-resolving its own output changes nothing', () => {
    const once = resolveCategorySlugs(['AI Search & Discovery', 'Ghost'], CATEGORIES);
    const twice = resolveCategorySlugs(once.categories, CATEGORIES);
    expect(twice.categories).toEqual(once.categories);
    expect(twice.unmatched).toEqual(once.unmatched);
  });
});

describe('normalizeCategoryKey', () => {
  it('lowercases, trims and collapses whitespace', () => {
    expect(normalizeCategoryKey('  AI  Search & Discovery ')).toBe('ai search & discovery');
  });
});

describe('categoryLabel', () => {
  it('resolves a stored slug to the category name', () => {
    expect(categoryLabel('ai-search-discovery', CATEGORIES)).toBe('AI Search & Discovery');
  });

  it('resolves a legacy stored name to the canonical name', () => {
    // Pre-migration data, or an unmatched value that later became a category.
    expect(categoryLabel('ai search & discovery', CATEGORIES)).toBe('AI Search & Discovery');
  });

  it('humanises a slug when no catalogue is available', () => {
    expect(categoryLabel('ai-search-discovery')).toBe('Ai Search Discovery');
    expect(categoryLabel('engineering', [])).toBe('Engineering');
  });

  it('renders a non-slug value verbatim rather than mangling it', () => {
    // An unmatched pass-through value is already human-readable; humanising it
    // would be strictly worse than leaving it alone.
    expect(categoryLabel('AI Search & Discovery')).toBe('AI Search & Discovery');
    expect(categoryLabel('Ghost Category', CATEGORIES)).toBe('Ghost Category');
  });
});

describe('humanizeSlug', () => {
  it('splits on hyphens and underscores and capitalises each word', () => {
    expect(humanizeSlug('ai-search-discovery')).toBe('Ai Search Discovery');
    expect(humanizeSlug('product_updates')).toBe('Product Updates');
  });
});

describe('unmatchedCategoryWarning', () => {
  it('names the offending values and the slugs that do exist', () => {
    const message = unmatchedCategoryWarning(['Ghost'], CATEGORIES);
    expect(message).toContain('Ghost');
    expect(message).toContain('ai-search-discovery');
    expect(message).toContain('engineering');
  });
});
