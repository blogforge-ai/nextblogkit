// @vitest-environment jsdom
/**
 * `isPartOf` on `BlogPosting` (1.1.0), across BOTH JSON-LD paths.
 *
 * `src/lib/seo.ts` (`generateStructuredData`) and `src/components/BlogPostPage.tsx`
 * each emit their own `BlogPosting`. Neither linked the post to its parent
 * `Blog`, which is the property that tells search engines and AI crawlers the
 * post belongs to a publication. This file asserts both paths emit it and — the
 * part that rots — that they emit *the same node*.
 *
 * Runs under jsdom so the component can be rendered, and sets the server env
 * vars `generateStructuredData` needs before either module is touched;
 * neither path reads the database.
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';

process.env.BLOGPANEL_MONGODB_URI = 'mongodb://127.0.0.1:27017/unused';
process.env.BLOGPANEL_API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

import { BlogPostPage } from '../../src/components/BlogPostPage';
import { generateStructuredData } from '../../src/lib/seo';
import { organizationNode, personNode } from '../../src/lib/jsonld';
import { resetEnvCache } from '../../src/lib/config';
import type { BlogPost } from '../../src/lib/types';

const SITE_URL = 'https://example.com';
const SITE_NAME = 'Example';

function withEnv(siteUrl: string) {
  process.env.BLOGPANEL_SITE_URL = siteUrl;
  process.env.BLOGPANEL_SITE_NAME = SITE_NAME;
  resetEnvCache();
}

const post = {
  title: 'A post',
  slug: 'a-post',
  excerpt: 'An excerpt',
  contentHTML: '<p>Body</p>',
  categories: ['engineering'],
  tags: [],
  author: { name: 'Author' },
  wordCount: 400,
  readingTime: 2,
  publishedAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-02T00:00:00Z'),
  createdAt: new Date('2026-01-01T00:00:00Z'),
} as unknown as BlogPost;

function renderedLdScripts(props: Record<string, unknown> = {}) {
  const { container } = render(
    <BlogPostPage post={post} basePath="/blog" siteUrl={SITE_URL} {...props} />
  );
  return Array.from(container.querySelectorAll('script[type="application/ld+json"]')).map((s) =>
    JSON.parse(s.textContent || '{}')
  );
}

function renderedBlogPostingLd(props: Record<string, unknown> = {}) {
  return renderedLdScripts(props).find((s) => s['@type'] === 'BlogPosting');
}

function renderedEntityGraph(props: Record<string, unknown> = {}) {
  return renderedLdScripts(props).find((s) => Array.isArray(s['@graph']));
}

beforeEach(() => withEnv(SITE_URL));
afterEach(cleanup);

describe('generateStructuredData — isPartOf', () => {
  it('links the BlogPosting to its parent Blog', () => {
    const ld = generateStructuredData(post);
    expect(ld.isPartOf).toEqual({
      '@type': 'Blog',
      '@id': 'https://example.com/blog',
      name: SITE_NAME,
    });
  });

  it('omits isPartOf rather than emitting a relative @id when SITE_URL is unset', () => {
    withEnv('');
    expect(generateStructuredData(post).isPartOf).toBeUndefined();
  });

  it('leaves mainEntityOfPage alone', () => {
    expect(generateStructuredData(post).mainEntityOfPage).toEqual({
      '@type': 'WebPage',
      '@id': 'https://example.com/blog/a-post',
    });
  });
});

describe('BlogPostPage — isPartOf', () => {
  it('links the BlogPosting to its parent Blog', () => {
    expect(renderedBlogPostingLd()!.isPartOf).toEqual({
      '@type': 'Blog',
      '@id': 'https://example.com/blog',
      name: 'Blog',
    });
  });

  it('uses the siteName prop as the Blog name when given', () => {
    expect(renderedBlogPostingLd({ siteName: SITE_NAME })!.isPartOf).toEqual({
      '@type': 'Blog',
      '@id': 'https://example.com/blog',
      name: SITE_NAME,
    });
  });

  it('follows basePath', () => {
    expect(renderedBlogPostingLd({ basePath: '/articles' })!.isPartOf['@id']).toBe(
      'https://example.com/articles'
    );
  });

  it('omits isPartOf rather than emitting a relative @id when no siteUrl is passed', () => {
    expect(renderedBlogPostingLd({ siteUrl: '' })!.isPartOf).toBeUndefined();
  });
});

describe('the two JSON-LD paths must not drift', () => {
  it('emits an identical isPartOf node for the same post and site', () => {
    const fromLib = generateStructuredData(post).isPartOf;
    const fromComponent = renderedBlogPostingLd({ siteName: SITE_NAME })!.isPartOf;
    expect(fromComponent).toEqual(fromLib);
  });

  it('agrees on the name when nothing configures one', () => {
    // The case a real install actually hits: BLOGPANEL_SITE_NAME unset and no
    // siteName prop. Asserting equality only *after* siteName is passed hid a
    // drift — the component fell back to a label derived from basePath while
    // the library used the env default, so both paths emitted a Blog node with
    // the same @id and different names.
    delete process.env.BLOGPANEL_SITE_NAME;
    resetEnvCache();

    const fromLib = generateStructuredData(post).isPartOf;
    const fromComponent = renderedBlogPostingLd()!.isPartOf;

    expect(fromComponent).toEqual(fromLib);
    expect(fromComponent.name).toBe('Blog');
  });

  it('agrees on the name for a non-default basePath with nothing configured', () => {
    delete process.env.BLOGPANEL_SITE_NAME;
    resetEnvCache();

    const fromComponent = renderedBlogPostingLd({ basePath: '/articles' })!.isPartOf;
    expect(fromComponent.name).toBe(generateStructuredData(post).isPartOf!.name);
  });
});

describe('BlogPostPage — entity graph (Organization + Person)', () => {
  it('emits an Organization node whose @id the rendered output contains', () => {
    const graph = renderedEntityGraph({ siteName: SITE_NAME });
    expect(graph).toBeDefined();
    expect(JSON.stringify(graph)).toContain('#organization');
    expect(graph!['@graph']).toContainEqual(organizationNode(SITE_NAME, SITE_URL));
  });

  it('emits a Person node for the post author whose @id the rendered output contains', () => {
    const graph = renderedEntityGraph({ siteName: SITE_NAME });
    expect(JSON.stringify(graph)).toContain('#person-author');
    expect(graph!['@graph']).toContainEqual(personNode(post.author, SITE_URL));
  });

  it('omits the entity graph script when no siteUrl is passed', () => {
    expect(renderedEntityGraph({ siteUrl: '' })).toBeUndefined();
  });

  it('references the same Organization/Person @ids that generateStructuredData() emits', () => {
    const graph = renderedEntityGraph({ siteName: SITE_NAME })!['@graph'];
    const ld = generateStructuredData(post);
    expect(ld.publisher['@id']).toBe(graph.find((n: { '@type': string }) => n['@type'] === 'Organization')['@id']);
    expect(ld.author['@id']).toBe(graph.find((n: { '@type': string }) => n['@type'] === 'Person')['@id']);
  });

  it('BlogPosting.author is an @id reference into the Person node, not a second embedded copy, when siteUrl is present', () => {
    // Fix round 1: JSON-LD consumers (including Google) merge nodes by @id
    // equality only — a matching `name` string is not a graph link. Shipping
    // an embedded {'@type':'Person', name} here *and* a separate Person node
    // with an @id in the sibling script would be two disconnected
    // representations of the same author on one page.
    const ld = renderedBlogPostingLd({ siteName: SITE_NAME })!;
    const person = personNode(post.author, SITE_URL);
    expect(ld.author).toEqual({ '@id': person['@id'] });
    expect(ld.author).not.toHaveProperty('name');
    expect(ld.author).not.toHaveProperty('@type');
  });

  it('BlogPosting.author stays the embedded copy when siteUrl is absent — no Person node exists on the page to reference', () => {
    const ld = renderedBlogPostingLd({ siteUrl: '' })!;
    expect(ld.author).toEqual({ '@type': 'Person', name: post.author.name });
  });
});
