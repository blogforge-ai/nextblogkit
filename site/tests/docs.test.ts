import { describe, it, expect } from 'vitest';
import { listDocs, renderDoc, rewriteDocLinks } from '../lib/docs';

describe('listDocs', () => {
  it('lists the six product docs and excludes the superpowers/ subdirectory', () => {
    const slugs = listDocs().map((d) => d.slug);
    for (const expected of ['api', 'components', 'configuration', 'storage', 'theming', 'migrating-from-nextblogkit']) {
      expect(slugs).toContain(expected);
    }
    expect(slugs.some((s) => s.includes('superpowers'))).toBe(false);
    expect(slugs.some((s) => s.endsWith('.md'))).toBe(false);
  });

  it('takes titles from each file H1', () => {
    const api = listDocs().find((d) => d.slug === 'api');
    expect(api?.title).toBe('API');
  });
});

describe('rewriteDocLinks', () => {
  const known = ['storage', 'configuration'];

  it('rewrites known .md links to site routes', () => {
    expect(rewriteDocLinks('see [Storage](storage.md)', known)).toBe('see [Storage](/docs/storage)');
    expect(rewriteDocLinks('see [Storage](./storage.md)', known)).toBe('see [Storage](/docs/storage)');
    expect(rewriteDocLinks('see [Storage](docs/storage.md)', known)).toBe('see [Storage](/docs/storage)');
  });

  it('preserves anchors and sends unknown .md files to GitHub', () => {
    expect(rewriteDocLinks('[R2](storage.md#r2)', known)).toBe('[R2](/docs/storage#r2)');
    expect(rewriteDocLinks('[X](internal-notes.md)', known)).toBe(
      '[X](https://github.com/butterblogs/next-blogpanel/blob/main/docs/internal-notes.md)'
    );
  });

  it('leaves absolute and non-md links alone', () => {
    const s = '[a](https://example.com/x.md) and [b](/blog) and ![img](shot.png)';
    expect(rewriteDocLinks(s, known)).toBe(s);
  });
});

describe('renderDoc', () => {
  it('renders a real doc to HTML with highlighted code', async () => {
    const { title, html } = await renderDoc('configuration');
    expect(title).toBe('Configuration');
    expect(html).toContain('<h2');
    expect(html).toContain('shiki');            // shiki marks its <pre> with a class
  });

  it('throws loudly for an unknown slug — the build must fail, not ship a blank page', async () => {
    await expect(renderDoc('nope')).rejects.toThrow(/nope/);
  });

  it('renders every doc in the docs directory, including unrecognised code-fence languages', async () => {
    const slugs = listDocs().map((d) => d.slug);
    expect(slugs.length).toBeGreaterThanOrEqual(6);
    for (const slug of slugs) {
      const { html } = await renderDoc(slug);
      expect(html.length).toBeGreaterThan(0);
    }
  });

  it('gives headings GitHub-style ids so same-page and cross-page #anchors resolve', async () => {
    const { html } = await renderDoc('configuration');
    expect(html).toContain('id="');
    // "## Environment variables" — a real heading in docs/configuration.md — must get the
    // exact id GitHub's slugger would assign, since docs/api.md links to configuration.md
    // headings by that same shape (e.g. configuration.md#getting-the-config-to-the-server).
    expect(html).toContain('<h2 id="environment-variables">Environment variables</h2>');
  });
});
