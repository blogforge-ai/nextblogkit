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
