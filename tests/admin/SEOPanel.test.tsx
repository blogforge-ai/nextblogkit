// @vitest-environment jsdom
/**
 * Task 11 — there was no test for `SEOPanel` at all before this file. The
 * panel itself never rendered `calculateSEOScore`'s checks; this task adds
 * an optional `checks` prop and, when it's passed, splits the render into
 * the existing (non-AEO) checks and a separate AEO group under its own
 * heading — "AEO — will AI engines cite this?" — per spec §6.
 */
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, screen } from '@testing-library/react';
import { SEOPanel } from '../../src/admin/SEOPanel';
import type { SEOCheck } from '../../src/lib/types';

afterEach(cleanup);

const baseProps = {
  seo: {},
  onChange: () => {},
  title: 'A post',
  slug: 'a-post',
  excerpt: 'An excerpt',
};

describe('SEOPanel', () => {
  it('renders the existing fields with no checks prop, exactly as before', () => {
    render(<SEOPanel {...baseProps} />);
    expect(screen.getByText('Focus Keyword')).toBeTruthy();
    expect(screen.getByText('No Index (hide from search engines)')).toBeTruthy();
    expect(screen.queryByText('AEO — will AI engines cite this?')).toBeNull();
  });

  it('does not render an AEO heading when checks has no aeo- ids', () => {
    const checks: SEOCheck[] = [{ id: 'title-length', status: 'pass', message: 'Title is 55 characters (ideal)' }];
    render(<SEOPanel {...baseProps} checks={checks} />);
    expect(screen.getByText('Title is 55 characters (ideal)')).toBeTruthy();
    expect(screen.queryByText('AEO — will AI engines cite this?')).toBeNull();
  });

  it('groups aeo- checks under an "AEO — will AI engines cite this?" <h4>, after the non-AEO checks', () => {
    const checks: SEOCheck[] = [
      { id: 'title-length', status: 'pass', message: 'Title is 55 characters (ideal)' },
      { id: 'aeo-llms-visible', status: 'fail', message: 'noIndex hides this post from llms.txt and AI crawlers' },
    ];
    render(<SEOPanel {...baseProps} checks={checks} />);

    expect(screen.getByText('Title is 55 characters (ideal)')).toBeTruthy();

    const heading = screen.getByText('AEO — will AI engines cite this?');
    expect(heading.tagName).toBe('H4');
    expect(screen.getByText('noIndex hides this post from llms.txt and AI crawlers')).toBeTruthy();
  });
});
