import { describe, it, expect, vi, afterEach } from 'vitest';
import { generateLlmsTxt, generateLlmsFullTxt, eligibleForLlms } from '../../src/lib/llms';

const OPTS = { siteName: 'Butter Blogs', siteUrl: 'https://butterblogs.com', basePath: '/blog', summary: 'A blog about butter.' };

const post = (over: Record<string, unknown> = {}) => ({
  title: 'Churning 101', slug: 'churning-101', excerpt: 'How butter gets made.',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Churn slowly.' }] }],
  contentText: 'Churn slowly.', status: 'published',
  author: { name: 'Priya' }, seo: {}, categories: [], tags: [],
  publishedAt: new Date('2026-07-01'), updatedAt: new Date('2026-07-02'),
  ...over,
}) as never;

describe('eligibleForLlms', () => {
  it('admits only published, non-noIndex posts', () => {
    expect(eligibleForLlms(post())).toBe(true);
    expect(eligibleForLlms(post({ status: 'draft' }))).toBe(false);
    expect(eligibleForLlms(post({ status: 'scheduled' }))).toBe(false);
    expect(eligibleForLlms(post({ status: 'archived' }))).toBe(false);
    expect(eligibleForLlms(post({ seo: { noIndex: true } }))).toBe(false);
  });
});

describe('generateLlmsTxt', () => {
  it('follows the llmstxt.org shape: H1, blockquote summary, linked post list', () => {
    const txt = generateLlmsTxt([post()], OPTS);
    expect(txt).toContain('# Butter Blogs');
    expect(txt).toContain('> A blog about butter.');
    expect(txt).toContain('## Posts');
    expect(txt).toContain('- [Churning 101](https://butterblogs.com/blog/churning-101): How butter gets made.');
  });

  it('prefers the meta description over the excerpt for the annotation', () => {
    const txt = generateLlmsTxt([post({ seo: { metaDescription: 'The definitive churning guide.' } })], OPTS);
    expect(txt).toContain(': The definitive churning guide.');
  });

  it('falls back to a generated summary when none is configured', () => {
    const txt = generateLlmsTxt([post()], { ...OPTS, summary: undefined });
    expect(txt).toContain('> Blog posts from Butter Blogs.');
  });
});

describe('generateLlmsFullTxt', () => {
  it('renders each post with title, metadata line and markdown body', () => {
    const txt = generateLlmsFullTxt([post()], OPTS);
    expect(txt).toContain('# Churning 101');
    expect(txt).toContain('URL: https://butterblogs.com/blog/churning-101');
    expect(txt).toContain('Published: 2026-07-01');
    expect(txt).toContain('Author: Priya');
    expect(txt).toContain('Churn slowly.');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a post whose markdown renders empty degrades to plain text, with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // `content: null` hits renderBlocksToMarkdown's own `if (!doc.content)`
    // guard and returns '' — the empty-render path, not the throwing one.
    const bad = post({ slug: 'broken', title: 'Broken', content: null, contentText: 'fallback text' });
    const txt = generateLlmsFullTxt([bad, post()], OPTS);
    expect(txt).toContain('fallback text'); // degraded to contentText
    expect(txt).toContain('Churning 101');  // the healthy post still rendered
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[blogpanel]'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('broken'));
  });

  it('a post whose markdown rendering throws degrades to plain text, with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A null element inside the content array makes renderBlock read
    // `.type` of null and throw — the genuine catch-branch path.
    const bad = post({ slug: 'explodes', title: 'Explodes', content: [null], contentText: 'saved by plain text' });
    const txt = generateLlmsFullTxt([bad, post()], OPTS);
    expect(txt).toContain('saved by plain text'); // degraded to contentText
    expect(txt).toContain('Churning 101');        // the healthy post still rendered
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[blogpanel]'),
      expect.anything()
    );
    expect(warn.mock.calls.some((args) => String(args[0]).includes('explodes'))).toBe(true);
  });
});

describe('postUrl without a site URL', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('still emits a relative link (never a malformed one) but warns once, matching sitemap/rss', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const txt = generateLlmsTxt([post()], { ...OPTS, siteUrl: '' });
    expect(txt).toContain('- [Churning 101](/blog/churning-101): How butter gets made.');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[blogpanel]'));
  });
});
