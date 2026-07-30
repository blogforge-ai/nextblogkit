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

  /**
   * `minimal` is the one variant name both groups share, so an unqualified
   * `[data-variant="minimal"]` selector always finds the LISTING tile — the
   * post one is second in the DOM and every query above would silently skip
   * it. These two scope by the enclosing `<fieldset class="nbp-variant-group">`
   * instead, which is the only thing that tells the two tiles apart.
   */
  const groups = (container: HTMLElement) => {
    const [listing, post] = Array.from(container.querySelectorAll('.nbp-variant-group')) as HTMLElement[];
    return { listing, post };
  };

  it('renders a minimal tile in each group, not one shared between them', () => {
    const { container } = render(<VariantPicker onChange={() => {}} />);
    const { listing, post } = groups(container);
    const listingMinimal = listing.querySelector('.nbp-variant-tile[data-variant="minimal"]');
    const postMinimal = post.querySelector('.nbp-variant-tile[data-variant="minimal"]');
    expect(listingMinimal).not.toBeNull();
    expect(postMinimal).not.toBeNull();
    expect(listingMinimal).not.toBe(postMinimal);
  });

  it('clicking the POST group minimal tile patches postVariant, not listingVariant', () => {
    const onChange = vi.fn();
    const { container } = render(<VariantPicker onChange={onChange} />);
    fireEvent.click(groups(container).post.querySelector('[data-variant="minimal"]')!);
    expect(onChange).toHaveBeenCalledWith({ postVariant: 'minimal' });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('marks the post group minimal tile selected without touching the listing group', () => {
    const { container } = render(<VariantPicker postVariant="minimal" onChange={() => {}} />);
    const { listing, post } = groups(container);
    expect(post.querySelector('[data-variant="minimal"]')!.className).toContain('selected');
    expect(listing.querySelector('[data-variant="minimal"]')!.className).not.toContain('selected');
  });
});
