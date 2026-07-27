/**
 * `resolveCategorySlugs` against a `categories` value that is not an array.
 *
 * The published 1.1.0 signature says `readonly string[]`, and 1.1.0 leaned on
 * that: `for (const raw of values || [])`. A `string` satisfies `for...of`, so
 * `resolveCategorySlugs('Engineering', refs)` iterated it **character by
 * character** and returned `['E','n','g','i','e','r']` — six categories, none
 * of them anything the caller wrote. `createPost` and `resolvePostCategories`
 * are both exported from the package root and neither is behind the route's
 * zod, so the type was never evidence about what actually arrives.
 *
 * The guard belongs in this function rather than at any one call site: the fix
 * round before this one guarded the migration's call site and left every other
 * caller shredding strings exactly as before.
 */
import { describe, it, expect } from 'vitest';
import {
  resolveCategorySlugs,
  readCategoryField,
  invalidCategoryValuesWarning,
} from '../../src/lib/categories';

const CATEGORIES = [
  { name: 'AI Search & Discovery', slug: 'ai-search-discovery' },
  { name: 'Engineering', slug: 'engineering' },
];

/**
 * The cast is the point of the test: the callers this guards are the ones
 * TypeScript never saw — JSON off a webhook, a JS import script, a legacy
 * document read straight out of MongoDB.
 */
function resolve(values: unknown) {
  return resolveCategorySlugs(values as readonly string[], CATEGORIES);
}

describe('resolveCategorySlugs — a `categories` that is not an array', () => {
  it('reads a bare string as one category value, never as its characters', () => {
    expect(resolve('Engineering')).toEqual({
      categories: ['engineering'],
      unmatched: [],
    });
  });

  it('keeps and reports an unmatched bare string rather than shredding it', () => {
    expect(resolve('Ghost Category')).toEqual({
      categories: ['Ghost Category'],
      unmatched: ['Ghost Category'],
    });
  });

  it('does not invent a split for a comma-joined string', () => {
    // One value the resolver cannot match, reported as such — not two guesses.
    expect(resolve('Engineering, Design')).toEqual({
      categories: ['Engineering, Design'],
      unmatched: ['Engineering, Design'],
    });
  });

  it('reports a number instead of storing it, coercing it, or throwing', () => {
    const result = resolve(42);
    expect(result.categories).toEqual([]);
    expect(result.unmatched).toEqual([]);
    expect(result.invalid).toEqual(['number 42']);
  });

  it('reports an object instead of storing it, coercing it, or throwing', () => {
    const result = resolve({ slug: 'engineering' });
    expect(result.categories).toEqual([]);
    expect(result.invalid).toEqual(['object {"slug":"engineering"}']);
  });

  it('reports a boolean instead of storing it', () => {
    expect(resolve(true).invalid).toEqual(['boolean true']);
  });

  it('treats null and undefined as "no categories supplied", silently', () => {
    expect(resolveCategorySlugs(null, CATEGORIES)).toEqual({
      categories: [],
      unmatched: [],
    });
    expect(resolveCategorySlugs(undefined, CATEGORIES)).toEqual({
      categories: [],
      unmatched: [],
    });
  });

  it('resolves the strings inside a mixed array and reports the rest', () => {
    const result = resolve(['Engineering', 42, { a: 1 }, 'ai-search-discovery']);
    expect(result.categories).toEqual(['engineering', 'ai-search-discovery']);
    expect(result.invalid).toEqual(['number 42', 'object {"a":1}']);
  });

  it('still iterates a non-string iterable, as it always did', () => {
    expect(resolve(new Set(['Engineering', 'Engineering'])).categories).toEqual([
      'engineering',
    ]);
  });

  it('does not propagate a throwing iterator — "total" has to be literally true', () => {
    const hostile = {
      *[Symbol.iterator](): Generator<string> {
        throw new Error('boom');
      },
    };
    expect(() => resolve(hostile)).not.toThrow();
    expect(resolve(hostile).categories).toEqual([]);
    expect(resolve(hostile).invalid).toHaveLength(1);
  });

  it('survives a value that cannot be JSON-stringified', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => resolve(circular)).not.toThrow();
    expect(resolve(circular).categories).toEqual([]);
    expect(resolve(circular).invalid).toHaveLength(1);
  });

  it('leaves well-formed input byte-identical, with no `invalid` key at all', () => {
    const result = resolveCategorySlugs(
      ['Engineering', 'ai-search-discovery', 'Ghost'],
      CATEGORIES
    );
    expect(result).toEqual({
      categories: ['engineering', 'ai-search-discovery', 'Ghost'],
      unmatched: ['Ghost'],
    });
    expect('invalid' in result).toBe(false);
  });
});

describe('readCategoryField', () => {
  it('separates the usable strings from what cannot be stored', () => {
    expect(readCategoryField(['a', 3, 'b'])).toEqual({
      values: ['a', 'b'],
      invalid: ['number 3'],
    });
  });

  it('reads a legacy scalar field as the single value it is', () => {
    expect(readCategoryField('engineering')).toEqual({
      values: ['engineering'],
      invalid: [],
    });
  });

  it('reads a missing field as nothing at all', () => {
    expect(readCategoryField(undefined)).toEqual({ values: [], invalid: [] });
    expect(readCategoryField(null)).toEqual({ values: [], invalid: [] });
  });

  it('drops empty array slots without calling them a problem', () => {
    // `[null]` carries no value to lose, so there is nothing to report.
    expect(readCategoryField([null, undefined, 'a'])).toEqual({
      values: ['a'],
      invalid: [],
    });
  });
});

describe('invalidCategoryValuesWarning', () => {
  it('names the values and says what happened to them', () => {
    const message = invalidCategoryValuesWarning(['number 42']);
    expect(message).toContain('number 42');
    expect(message).toContain('post.categories');
    expect(message.toLowerCase()).toContain('not stored');
  });

  it('does not read as reassurance that the post kept working', () => {
    // "Everything else in the field was stored as normal" is true of the field
    // and useless to someone whose post just did (or did not) lose its
    // categories. The message has to say which.
    const message = invalidCategoryValuesWarning(['number 42']);
    expect(message).toContain('existing categories');
  });
});
