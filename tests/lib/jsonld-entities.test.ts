import { describe, it, expect } from 'vitest';
import { organizationNode, personNode, webSiteNode } from '../../src/lib/jsonld';

const SITE = 'https://butterblogs.com';

describe('entity graph nodes', () => {
  it('Organization carries a stable @id', () => {
    const org = organizationNode('Butter Blogs', SITE, `${SITE}/logo.png`);
    expect(org['@id']).toBe(`${SITE}#organization`);
    expect(org['@type']).toBe('Organization');
    expect(org.logo).toBe(`${SITE}/logo.png`);
    expect(org.url).toBe(SITE);
  });

  it('Person @id is derived from the slugified name — same author, same node', () => {
    const p1 = personNode({ name: 'Priya Sharma' }, SITE);
    const p2 = personNode({ name: 'Priya Sharma', avatar: '/a.png' }, SITE);
    expect(p1['@id']).toBe(`${SITE}#person-priya-sharma`);
    expect(p1['@id']).toBe(p2['@id']);
  });

  it('WebSite embeds the sitelinks SearchAction', () => {
    const site = webSiteNode('Butter Blogs', SITE, '/blog');
    expect(site['@id']).toBe(`${SITE}#website`);
    expect(site.potentialAction['@type']).toBe('SearchAction');
    expect(site.potentialAction.target.urlTemplate).toBe(`${SITE}/blog?q={search_term_string}`);
    expect(site.potentialAction['query-input']).toBe('required name=search_term_string');
  });
});
