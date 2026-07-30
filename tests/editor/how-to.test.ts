import { describe, it, expect } from 'vitest';
import { renderBlocksToHTML } from '../../src/editor/renderer';
import { renderBlocksToMarkdown } from '../../src/editor/markdown';
import { generateHowToStructuredData } from '../../src/lib/seo';

const howToDoc = {
  type: 'doc',
  content: [{
    type: 'howTo',
    content: [
      { type: 'howToTitle', content: [{ type: 'text', text: 'How to churn butter' }] },
      { type: 'howToStep', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Chill the cream.' }] }] },
      { type: 'howToStep', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Churn until it splits.' }] }] },
    ],
  }],
};

describe('howTo rendering', () => {
  it('renders schema.org HowTo microdata', () => {
    const html = renderBlocksToHTML(howToDoc as never);
    expect(html).toContain('itemtype="https://schema.org/HowTo"');
    expect(html).toContain('itemprop="step"');
    expect(html).toContain('How to churn butter');
  });

  it('renders markdown as a titled ordered list', () => {
    const md = renderBlocksToMarkdown(howToDoc as never);
    expect(md).toContain('### How to churn butter');
    expect(md).toContain('1. Chill the cream.');
    expect(md).toContain('2. Churn until it splits.');
  });
});

describe('generateHowToStructuredData', () => {
  it('extracts name and ordered HowToSteps', () => {
    const data = generateHowToStructuredData({ content: howToDoc.content } as never);
    expect(data?.['@type']).toBe('HowTo');
    expect(data?.name).toBe('How to churn butter');
    expect(data?.step).toHaveLength(2);
    expect(data?.step[0]['@type']).toBe('HowToStep');
    expect(data?.step[0].text).toBe('Chill the cream.');
  });

  it('returns null when no howTo block exists', () => {
    expect(generateHowToStructuredData({ content: [{ type: 'paragraph', content: [] }] } as never)).toBeNull();
  });

  it('joins a step\'s multiple paragraphs with a space, not run together', () => {
    const twoParagraphStepDoc = {
      type: 'doc',
      content: [{
        type: 'howTo',
        content: [
          { type: 'howToTitle', content: [{ type: 'text', text: 'How to make tea' }] },
          {
            type: 'howToStep',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'Boil water.' }] },
              { type: 'paragraph', content: [{ type: 'text', text: 'Let it cool.' }] },
            ],
          },
        ],
      }],
    };
    const data = generateHowToStructuredData({ content: twoParagraphStepDoc.content } as never);
    expect(data?.step[0].text).toBe('Boil water. Let it cool.');
  });
});
