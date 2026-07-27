// @vitest-environment jsdom
/**
 * Display resolution for category badges (1.1.0).
 *
 * `post.categories` stores slugs. Before normalisation an API consumer's posts
 * happened to store *names*, so the badge read "AI Search & Discovery" by
 * accident. Normalising writes turns that into `ai-search-discovery`, and a fix
 * that visibly degrades the listing is not a fix — so `BlogCard` takes the
 * category catalogue and resolves slug → name, with a readable fallback when
 * it is not given one.
 */
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, screen } from '@testing-library/react';
import { BlogCard } from '../../src/components/BlogCard';

const CATEGORIES = [
  { name: 'AI Search & Discovery', slug: 'ai-search-discovery' },
  { name: 'Engineering', slug: 'engineering' },
];

function post(categories: string[]) {
  return {
    slug: 'a-post',
    title: 'A post',
    excerpt: 'An excerpt',
    categories,
    readingTime: 2,
    author: { name: 'Author' },
  };
}

afterEach(cleanup);

describe('BlogCard category badges', () => {
  it('renders the category name when given the catalogue', () => {
    render(<BlogCard post={post(['ai-search-discovery'])} categories={CATEGORIES} />);
    expect(screen.queryByText('AI Search & Discovery')).not.toBeNull();
    expect(screen.queryByText('ai-search-discovery')).toBeNull();
  });

  it('still renders standalone, with no catalogue, using a readable fallback', () => {
    render(<BlogCard post={post(['ai-search-discovery'])} />);
    expect(screen.queryByText('Ai Search Discovery')).not.toBeNull();
  });

  it('renders a stored name verbatim when it is not a slug', () => {
    // Pre-migration data and unmatched pass-through values must not be mangled.
    render(<BlogCard post={post(['AI Search & Discovery'])} />);
    expect(screen.queryByText('AI Search & Discovery')).not.toBeNull();
  });

  it('resolves a legacy stored name to the canonical name when the catalogue is given', () => {
    render(<BlogCard post={post(['ai search & discovery'])} categories={CATEGORIES} />);
    expect(screen.queryByText('AI Search & Discovery')).not.toBeNull();
  });

  it('renders every category, resolved independently', () => {
    render(
      <BlogCard post={post(['ai-search-discovery', 'engineering'])} categories={CATEGORIES} />
    );
    expect(screen.queryByText('AI Search & Discovery')).not.toBeNull();
    expect(screen.queryByText('Engineering')).not.toBeNull();
  });

  it('keys and links off the stored value, not the label', () => {
    const { container } = render(
      <BlogCard post={post(['ai-search-discovery'])} categories={CATEGORIES} basePath="/blog" />
    );
    // The badge is not a link, but the card is; the point here is that adding a
    // label lookup did not disturb the post link.
    expect(container.querySelector('a')!.getAttribute('href')).toBe('/blog/a-post');
  });
});
