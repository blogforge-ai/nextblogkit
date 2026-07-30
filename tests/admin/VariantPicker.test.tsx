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
