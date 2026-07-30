import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { generateStructuredData, articleEntityNodes } from '../../src/lib/seo';
import { organizationNode, personNode } from '../../src/lib/jsonld';
import { resetEnvCache } from '../../src/lib/config';
import type { BlogPost } from '../../src/lib/types';

const SITE_URL = 'https://example.com';
const SITE_NAME = 'Example';

function post(overrides: Partial<BlogPost> = {}): BlogPost {
  return {
    title: 'A post',
    slug: 'a-post',
    excerpt: 'An excerpt',
    status: 'published',
    author: { name: 'Priya Sharma' },
    categories: ['news'],
    tags: [],
    wordCount: 400,
    readingTime: 2,
    publishedAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  } as unknown as BlogPost;
}

function withEnv() {
  process.env.BLOGPANEL_SITE_URL = SITE_URL;
  process.env.BLOGPANEL_SITE_NAME = SITE_NAME;
  resetEnvCache();
}

beforeEach(withEnv);
afterEach(() => {
  delete process.env.BLOGPANEL_SITE_URL;
  delete process.env.BLOGPANEL_SITE_NAME;
  resetEnvCache();
});

describe('generateStructuredData — author/publisher are entity-graph references', () => {
  it('author is a reference to the Person @id, not an embedded Person copy', () => {
    const ld = generateStructuredData(post());
    expect(ld.author).toEqual({ '@id': `${SITE_URL}#person-priya-sharma` });
    // Not the old embedded shape: no name/url alongside the @id.
    expect(ld.author).not.toHaveProperty('name');
    expect(ld.author).not.toHaveProperty('@type');
  });

  it('publisher is a reference to the Organization @id, not an embedded Organization copy', () => {
    const ld = generateStructuredData(post());
    expect(ld.publisher).toEqual({ '@id': `${SITE_URL}#organization` });
    expect(ld.publisher).not.toHaveProperty('name');
    expect(ld.publisher).not.toHaveProperty('@type');
  });

  it('the author reference matches the id personNode() builds for the same author', () => {
    const p = post();
    const ld = generateStructuredData(p);
    expect(ld.author).toEqual({ '@id': personNode(p.author, SITE_URL)['@id'] });
  });

  it('the publisher reference matches the id organizationNode() builds for the same site', () => {
    const ld = generateStructuredData(post());
    expect(ld.publisher).toEqual({ '@id': organizationNode(SITE_NAME, SITE_URL)['@id'] });
  });
});

describe('generateStructuredData — without BLOGPANEL_SITE_URL', () => {
  beforeEach(() => {
    delete process.env.BLOGPANEL_SITE_URL;
    process.env.BLOGPANEL_SITE_NAME = SITE_NAME;
    resetEnvCache();
  });

  it('embeds the Person instead of referencing an @id nothing can resolve', () => {
    const ld = generateStructuredData(post());

    // `#person-priya-sharma` with no origin is not a smaller version of the
    // right answer: it resolves against whatever document reads it, and the
    // Person node it points at is not on the page. The author's name would be
    // dropped entirely — the one property consumers actually read.
    expect(ld.author).toEqual({ '@type': 'Person', name: 'Priya Sharma' });
  });

  it('carries the author url in the embedded Person when the author has one', () => {
    const ld = generateStructuredData(post({ author: { name: 'Priya Sharma', url: 'https://priya.example' } } as never));

    expect(ld.author).toEqual({
      '@type': 'Person',
      name: 'Priya Sharma',
      url: 'https://priya.example',
    });
  });

  it('embeds the Organization instead of referencing a bare #organization fragment', () => {
    const ld = generateStructuredData(post());

    expect(ld.publisher).toEqual({ '@type': 'Organization', name: SITE_NAME });
  });

  it('goes back to @id references as soon as a site URL is configured', () => {
    withEnv();
    const ld = generateStructuredData(post());

    expect(ld.author).toEqual({ '@id': `${SITE_URL}#person-priya-sharma` });
    expect(ld.publisher).toEqual({ '@id': `${SITE_URL}#organization` });
  });
});

describe('articleEntityNodes', () => {
  it('returns the Organization and Person nodes for the post, matching the graph references', () => {
    const p = post();
    const [org, person] = articleEntityNodes(p, SITE_NAME, SITE_URL);

    expect(org).toEqual(organizationNode(SITE_NAME, SITE_URL));
    expect(person).toEqual(personNode(p.author, SITE_URL));

    const ld = generateStructuredData(p);
    expect(ld.publisher['@id']).toBe(org['@id']);
    expect(ld.author['@id']).toBe(person['@id']);
  });
});
