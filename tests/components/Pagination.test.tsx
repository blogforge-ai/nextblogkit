// @vitest-environment jsdom
/**
 * The `pageHref` prop (ISR restructure): when present it replaces the
 * query-string href builder for every link, letting scaffolded templates emit
 * path-based pagination (/blog/page/2). When absent, behavior is
 * byte-identical to the pre-1.4.0 query-string URLs — existing installs see
 * no change.
 */
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { Pagination } from '../../src/components/Pagination';

afterEach(cleanup);

const hrefs = () => [...document.querySelectorAll('a')].map((a) => a.getAttribute('href'));

describe('Pagination pageHref', () => {
  it('pageHref replaces query-string links entirely', () => {
    render(
      <Pagination
        currentPage={2}
        totalPages={3}
        pageHref={(p) => (p === 1 ? '/blog' : `/blog/page/${p}`)}
      />
    );
    expect(hrefs()).toContain('/blog'); // the page-1 link
    expect(hrefs()).toContain('/blog/page/3'); // the next link
    expect(hrefs().some((h) => h?.includes('?page='))).toBe(false);
  });

  it('without pageHref the query-string behavior is unchanged', () => {
    render(<Pagination currentPage={2} totalPages={3} basePath="/blog" />);
    expect(hrefs()).toContain('/blog?page=3');
    expect(hrefs()).toContain('/blog'); // page 1 keeps the bare path
  });
});
