import { describe, it, expect } from 'vitest';
import { renderBlocksToMarkdown } from '../../src/editor/markdown';

const doc = (content: unknown[]) => ({ type: 'doc', content: content as never });
const text = (t: string, marks?: unknown[]) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const para = (t: string) => ({ type: 'paragraph', content: [text(t)] });

describe('renderBlocksToMarkdown', () => {
  it('renders paragraphs, headings and inline marks', () => {
    const md = renderBlocksToMarkdown(doc([
      { type: 'heading', attrs: { level: 2 }, content: [text('Why it matters')] },
      { type: 'paragraph', content: [text('Bold', [{ type: 'bold' }]), text(' and '), text('code', [{ type: 'code' }])] },
    ]));
    expect(md).toContain('## Why it matters');
    expect(md).toContain('**Bold** and `code`');
  });

  it('renders lists, quotes and code blocks with language', () => {
    const md = renderBlocksToMarkdown(doc([
      { type: 'bulletList', content: [{ type: 'listItem', content: [para('one')] }, { type: 'listItem', content: [para('two')] }] },
      { type: 'orderedList', content: [{ type: 'listItem', content: [para('first')] }] },
      { type: 'blockquote', content: [para('quoted')] },
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [text('const x = 1;')] },
    ]));
    expect(md).toContain('- one\n- two');
    expect(md).toContain('1. first');
    expect(md).toContain('> quoted');
    expect(md).toContain('```ts\nconst x = 1;\n```');
  });

  it('renders links, images and tables', () => {
    const md = renderBlocksToMarkdown(doc([
      { type: 'paragraph', content: [text('see docs', [{ type: 'link', attrs: { href: 'https://example.com' } }])] },
      { type: 'image', attrs: { src: '/img.png', alt: 'diagram' } },
      { type: 'table', content: [
        { type: 'tableRow', content: [{ type: 'tableHeader', content: [text('A')] }, { type: 'tableHeader', content: [text('B')] }] },
        { type: 'tableRow', content: [{ type: 'tableCell', content: [text('1')] }, { type: 'tableCell', content: [text('2')] }] },
      ] },
    ]));
    expect(md).toContain('[see docs](https://example.com)');
    expect(md).toContain('![diagram](/img.png)');
    expect(md).toContain('| A | B |');
    expect(md).toContain('| --- | --- |');
    expect(md).toContain('| 1 | 2 |');
  });

  it('renders FAQ blocks as Q/A pairs — structure survives for quoting', () => {
    const md = renderBlocksToMarkdown(doc([{
      type: 'faq', content: [{
        type: 'faqItem', content: [
          { type: 'faqQuestion', content: [text('Is it fast?')] },
          { type: 'faqAnswer', content: [para('Yes, very.')] },
        ],
      }],
    }]));
    expect(md).toContain('**Q: Is it fast?**');
    expect(md).toContain('A: Yes, very.');
  });

  it('renders howTo blocks as a titled ordered list', () => {
    const md = renderBlocksToMarkdown(doc([{
      type: 'howTo', content: [
        { type: 'howToTitle', content: [text('How to boil an egg')] },
        { type: 'howToStep', content: [para('Boil water.')] },
        { type: 'howToStep', content: [para('Add the egg.')] },
      ],
    }]));
    expect(md).toContain('### How to boil an egg');
    expect(md).toContain('1. Boil water.');
    expect(md).toContain('2. Add the egg.');
  });

  it('never throws on unknown blocks — falls back to their text content', () => {
    const md = renderBlocksToMarkdown(doc([
      { type: 'someFutureBlock', content: [para('still readable')] },
    ]));
    expect(md).toContain('still readable');
  });

  it('skips purely presentational blocks (toc, embed, html)', () => {
    const md = renderBlocksToMarkdown(doc([
      { type: 'tableOfContents' },
      { type: 'embed', attrs: { src: 'https://youtube.com/embed/x' } },
      para('real content'),
    ]));
    expect(md.trim()).toBe('real content');
  });
});
