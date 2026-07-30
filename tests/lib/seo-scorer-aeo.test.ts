import { describe, it, expect } from 'vitest';
import { calculateSEOScore } from '../../src/lib/seo-scorer';

const byId = (post: unknown, id: string) =>
  calculateSEOScore(post as never).checks.find((c) => c.id === id);

const base = (over: Record<string, unknown> = {}) => ({
  title: 'Churning', slug: 'churning', excerpt: 'x', wordCount: 500,
  status: 'published', seo: {}, author: { name: 'Priya' },
  updatedAt: new Date(),
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Butter is churned cream — here is exactly how the process works and why temperature matters.' }] },
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'How long does churning take?' }] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] }] },
    { type: 'faq', content: [] },
  ],
  ...over,
});

describe('AEO checks', () => {
  it('aeo-answer-intro passes a ≤60-word opening paragraph and warns on a rambling one', () => {
    expect(byId(base(), 'aeo-answer-intro')?.status).toBe('pass');
    const long = base({ content: [{ type: 'paragraph', content: [{ type: 'text', text: 'word '.repeat(90) }] }] });
    expect(byId(long, 'aeo-answer-intro')?.status).toBe('warn');
  });

  it('aeo-question-heading passes when an H2 ends with a question mark', () => {
    expect(byId(base(), 'aeo-question-heading')?.status).toBe('pass');
    const none = base({ content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Churning' }] }] });
    expect(byId(none, 'aeo-question-heading')?.status).toBe('warn');
  });

  it('aeo-structured-block passes on faq or howTo presence', () => {
    expect(byId(base(), 'aeo-structured-block')?.status).toBe('pass');
    expect(byId(base({ content: [] }), 'aeo-structured-block')?.status).toBe('warn');
  });

  it('aeo-extractable-content wants a list or table', () => {
    expect(byId(base(), 'aeo-extractable-content')?.status).toBe('pass');
  });

  it('aeo-author-identified reads the author name', () => {
    expect(byId(base(), 'aeo-author-identified')?.status).toBe('pass');
    expect(byId(base({ author: undefined }), 'aeo-author-identified')?.status).toBe('warn');
  });

  it('aeo-llms-visible FAILS on noIndex — it hides the post from AI crawlers entirely', () => {
    expect(byId(base(), 'aeo-llms-visible')?.status).toBe('pass');
    expect(byId(base({ seo: { noIndex: true } }), 'aeo-llms-visible')?.status).toBe('fail');
    expect(byId(base({ status: 'draft' }), 'aeo-llms-visible')?.status).toBe('warn');
  });

  it('aeo-freshness warns past 12 months', () => {
    expect(byId(base(), 'aeo-freshness')?.status).toBe('pass');
    const stale = base({ updatedAt: new Date(Date.now() - 400 * 86400_000) });
    expect(byId(stale, 'aeo-freshness')?.status).toBe('warn');
  });

  it('aeo-freshness handles a JSON-round-tripped post (updatedAt as an ISO string) rather than throwing', () => {
    const jsonPost = base({ updatedAt: new Date().toISOString() });
    expect(() => byId(jsonPost, 'aeo-freshness')).not.toThrow();
    expect(byId(jsonPost, 'aeo-freshness')?.status).toBe('pass');

    const staleJsonPost = base({ updatedAt: new Date(Date.now() - 400 * 86400_000).toISOString() });
    expect(byId(staleJsonPost, 'aeo-freshness')?.status).toBe('warn');
  });

  it('aeo-freshness warns rather than throws on an unparseable updatedAt', () => {
    const garbage = base({ updatedAt: 'not-a-date' });
    expect(() => byId(garbage, 'aeo-freshness')).not.toThrow();
    const result = byId(garbage, 'aeo-freshness');
    expect(result?.status).toBe('warn');
    expect(result?.message).toMatch(/unknown|no readable/i);
  });
});
