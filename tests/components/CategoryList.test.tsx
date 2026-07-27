// @vitest-environment jsdom
/**
 * `hideEmpty` (1.1.0). Consumers who did not want zero-post categories in the
 * sidebar had to filter the array themselves before passing it in.
 */
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, screen } from '@testing-library/react';
import { CategoryList } from '../../src/components/CategoryList';

const CATEGORIES = [
  { name: 'Engineering', slug: 'engineering', postCount: 3 },
  { name: 'Empty', slug: 'empty', postCount: 0 },
];

afterEach(cleanup);

describe('CategoryList hideEmpty', () => {
  it('shows every category by default — unchanged behaviour', () => {
    render(<CategoryList categories={CATEGORIES} />);
    expect(screen.queryByText('Engineering')).not.toBeNull();
    expect(screen.queryByText('Empty')).not.toBeNull();
  });

  it('shows every category when hideEmpty is explicitly false', () => {
    render(<CategoryList categories={CATEGORIES} hideEmpty={false} />);
    expect(screen.queryByText('Empty')).not.toBeNull();
  });

  it('hides zero-post categories when hideEmpty is set', () => {
    render(<CategoryList categories={CATEGORIES} hideEmpty />);
    expect(screen.queryByText('Engineering')).not.toBeNull();
    expect(screen.queryByText('Empty')).toBeNull();
  });

  it('keeps the active category visible even when it is empty', () => {
    // Otherwise the sidebar drops the item the reader is currently filtered on
    // and the "active" state has nothing to attach to.
    render(<CategoryList categories={CATEGORIES} hideEmpty activeCategory="empty" />);
    expect(screen.queryByText('Empty')).not.toBeNull();
  });

  it('keeps a category whose postCount is missing — only a known zero is hidden', () => {
    const partial = [{ name: 'Unknown', slug: 'unknown' } as unknown as (typeof CATEGORIES)[0]];
    render(<CategoryList categories={partial} hideEmpty />);
    expect(screen.queryByText('Unknown')).not.toBeNull();
  });

  it('renders nothing when hideEmpty removes every category', () => {
    const { container } = render(
      <CategoryList categories={[{ name: 'Empty', slug: 'empty', postCount: 0 }]} hideEmpty />
    );
    expect(container.querySelector('.nbp-category-list')).toBeNull();
  });
});
