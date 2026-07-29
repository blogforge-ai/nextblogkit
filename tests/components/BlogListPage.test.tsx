// @vitest-environment jsdom
/**
 * The entity graph on the listing page (Task 9): `WebSite` (carrying the
 * sitelinks `SearchAction`) and `Organization`, emitted the same way
 * `BlogPostPage` emits its `Organization`/`Person` nodes — see
 * `tests/components/BlogPostPage.jsonld.test.tsx`.
 *
 * No test file previously existed for `BlogListPage`; this one follows the
 * same render/query pattern `BlogCard.test.tsx` and `CategoryList.test.tsx`
 * use.
 */
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { BlogListPage } from '../../src/components/BlogListPage';
import { organizationNode, webSiteNode } from '../../src/lib/jsonld';

const SITE_URL = 'https://example.com';
const SITE_NAME = 'Example';

const posts = [
  {
    slug: 'a-post',
    title: 'A post',
    excerpt: 'An excerpt',
    categories: [],
    readingTime: 2,
    author: { name: 'Author' },
  },
];

function renderedEntityGraph(props: Record<string, unknown> = {}) {
  const { container } = render(
    <BlogListPage posts={posts} total={posts.length} {...props} />
  );
  const scripts = Array.from(
    container.querySelectorAll('script[type="application/ld+json"]')
  ).map((s) => JSON.parse(s.textContent || '{}'));
  return scripts.find((s) => Array.isArray(s['@graph']));
}

afterEach(cleanup);

describe('BlogListPage — entity graph (WebSite + Organization)', () => {
  it('emits a WebSite node whose @id the rendered output contains', () => {
    const graph = renderedEntityGraph({ siteUrl: SITE_URL, siteName: SITE_NAME });
    expect(graph).toBeDefined();
    expect(JSON.stringify(graph)).toContain('#website');
    expect(graph!['@graph']).toContainEqual(webSiteNode(SITE_NAME, SITE_URL, '/blog'));
  });

  it('emits an Organization node whose @id the rendered output contains', () => {
    const graph = renderedEntityGraph({ siteUrl: SITE_URL, siteName: SITE_NAME });
    expect(JSON.stringify(graph)).toContain('#organization');
    expect(graph!['@graph']).toContainEqual(organizationNode(SITE_NAME, SITE_URL));
  });

  it("uses the blog's basePath as the SearchAction target, not the site root", () => {
    const graph = renderedEntityGraph({ siteUrl: SITE_URL, siteName: SITE_NAME, basePath: '/articles' })![
      '@graph'
    ];
    const site = graph.find((n: { '@type': string }) => n['@type'] === 'WebSite');
    expect(site.potentialAction.target.urlTemplate).toBe(
      `${SITE_URL}/articles?q={search_term_string}`
    );
  });

  it('omits the entity graph script when no siteUrl is passed', () => {
    expect(renderedEntityGraph()).toBeUndefined();
  });
});
