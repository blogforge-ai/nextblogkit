// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { BlogPostPage } from '../../src/components/BlogPostPage';
import type { BlogPost } from '../../src/lib/types';

// jsdom has no IntersectionObserver, and `TableOfContentsComponent` (rendered
// whenever the TOC is shown) constructs one in a `useEffect`. Every fixture
// below has >2 headings specifically so the TOC renders — see makePost — so
// without this stub the very first render would throw.
beforeAll(() => {
  if (!('IntersectionObserver' in globalThis)) {
    (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

afterEach(cleanup);

// Fixture builder copied from tests/components/BlogPostPage.jsonld.test.tsx's
// `post` object, turned into a function (per-call fresh object) and extended
// with a coverImage and enough headings (>2) for the TOC to actually render —
// without both, the minimal/centered assertions below would prove nothing.
function makePost(): BlogPost {
  return {
    title: 'A post',
    slug: 'a-post',
    excerpt: 'An excerpt',
    contentHTML:
      '<h2 id="one">One</h2><p>Body</p>' +
      '<h2 id="two">Two</h2><p>More</p>' +
      '<h2 id="three">Three</h2><p>End</p>',
    categories: ['engineering'],
    tags: [],
    author: { name: 'Author' },
    coverImage: { url: '/cover.jpg', alt: 'Cover' },
    wordCount: 400,
    readingTime: 2,
    publishedAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
    createdAt: new Date('2026-01-01T00:00:00Z'),
  } as unknown as BlogPost;
}

const relatedPost = {
  slug: 'related-post',
  title: 'A related post',
  excerpt: 'Excerpt',
  categories: [],
  readingTime: 1,
  author: { name: 'Author' },
};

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
    const { container } = renderVariant({ variant: 'minimal', relatedPosts: [relatedPost] });
    expect(container.querySelector('.nbp-post-cover')).toBeNull();
    expect(container.querySelector('.nbp-toc')).toBeNull();
    expect(container.querySelector('.nbp-share-buttons')).toBeNull();
    expect(container.querySelector('.nbp-related')).toBeNull();
  });

  it('explicit props beat the preset', () => {
    const { container } = renderVariant({ variant: 'minimal', showShareButtons: true });
    expect(container.querySelector('.nbp-share-buttons')).not.toBeNull();
  });

  // The direction above (explicit true overriding a preset's false) can't
  // catch a `||` in place of `??`, or a preset consulted before the explicit
  // prop, either of which would silently swallow an explicit `false` — `false
  // || preset.x` and `preset.x ?? explicit` both produce the preset's value
  // instead of `false`. These three pin the opposite direction: an explicit
  // `false`/`'none'` overriding a preset (or the component default) that
  // would otherwise show the thing.
  it('explicit showShareButtons=false beats the classic default', () => {
    const { container } = renderVariant({ variant: 'classic', showShareButtons: false });
    expect(container.querySelector('.nbp-share-buttons')).toBeNull();
  });

  it('explicit showRelatedPosts=false beats the classic default', () => {
    const { container } = renderVariant({
      variant: 'classic',
      showRelatedPosts: false,
      relatedPosts: [relatedPost],
    });
    expect(container.querySelector('.nbp-related')).toBeNull();
  });

  it("explicit tocPosition='none' beats a preset that wants a TOC", () => {
    // centered's preset sets tocPosition: 'top' — an explicit 'none' must win.
    const { container } = renderVariant({ variant: 'centered', tocPosition: 'none' });
    expect(container.querySelector('.nbp-toc')).toBeNull();
  });

  it('split-header renders the title/cover header row', () => {
    const { container } = renderVariant({ variant: 'split-header' });
    expect(container.querySelector('.nbp-post-header-split')).not.toBeNull();
    expect(container.querySelector('.nbp-post-header-split .nbp-post-cover')).not.toBeNull();
  });
});
