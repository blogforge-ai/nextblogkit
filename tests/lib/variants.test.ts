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
