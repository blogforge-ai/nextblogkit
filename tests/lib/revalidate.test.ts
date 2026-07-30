import { describe, it, expect, vi, beforeEach } from 'vitest';

const revalidatePath = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: (...args: unknown[]) => revalidatePath(...args) }));

import { revalidateBlogPaths } from '../../src/lib/revalidate';

const calls = () => revalidatePath.mock.calls.map((c) => c.join('|'));

beforeEach(() => revalidatePath.mockClear());

describe('revalidateBlogPaths', () => {
  it('post-created hits listing, the post, the pagination pattern, and each category surface', async () => {
    await revalidateBlogPaths({ type: 'post-created', slug: 'hello', categories: ['news'] });
    expect(calls()).toEqual(
      expect.arrayContaining([
        '/blog',
        '/blog/hello',
        '/blog/page/[n]|page',
        '/blog/category/news',
        '/blog/category/[slug]/page/[n]|page',
      ])
    );
  });

  it('post-updated revalidates BOTH the old and new slug', async () => {
    await revalidateBlogPaths({ type: 'post-updated', oldSlug: 'before', newSlug: 'after', categories: [] });
    expect(calls()).toEqual(expect.arrayContaining(['/blog/before', '/blog/after']));
  });

  it('post-deleted mirrors post-created for its slug', async () => {
    await revalidateBlogPaths({ type: 'post-deleted', slug: 'gone', categories: ['news'] });
    expect(calls()).toEqual(expect.arrayContaining(['/blog', '/blog/gone', '/blog/category/news']));
  });

  it('category-changed hits the listing, that category, and both pagination patterns', async () => {
    await revalidateBlogPaths({ type: 'category-changed', slug: 'news' });
    expect(calls()).toEqual(
      expect.arrayContaining([
        '/blog',
        '/blog/category/news',
        '/blog/page/[n]|page',
        '/blog/category/[slug]/page/[n]|page',
      ])
    );
  });

  it('category-changed also invalidates the post pages, which render category names', async () => {
    // A post page renders its categories in the badge row and the breadcrumb
    // trail, so renaming a category leaves every post filed under it showing
    // the old name until something else happens to regenerate it.
    await revalidateBlogPaths({ type: 'category-changed', slug: 'news' });
    expect(calls()).toContain('/blog/[slug]|page');
  });

  it('category-changed after a slug rename revalidates the old category path too', async () => {
    // `UpdateCategorySchema` allows changing `slug`; the page cached at the
    // old one is a page at a URL that no longer exists.
    await revalidateBlogPaths({ type: 'category-changed', slug: 'newsroom', oldSlug: 'news' });
    expect(calls()).toEqual(
      expect.arrayContaining(['/blog/category/newsroom', '/blog/category/news'])
    );
  });

  it('category-changed with an unchanged oldSlug revalidates that path once, not twice', async () => {
    await revalidateBlogPaths({ type: 'category-changed', slug: 'news', oldSlug: 'news' });
    expect(calls().filter((c) => c === '/blog/category/news')).toHaveLength(1);
  });

  it('settings-changed invalidates every blog surface via patterns', async () => {
    await revalidateBlogPaths({ type: 'settings-changed' });
    expect(calls()).toEqual(
      expect.arrayContaining([
        '/blog',
        '/blog/[slug]|page',
        '/blog/page/[n]|page',
        '/blog/category/[slug]|page',
        '/blog/category/[slug]/page/[n]|page',
      ])
    );
  });

  it('never throws when revalidatePath explodes — a save must not fail on cache plumbing', async () => {
    revalidatePath.mockImplementationOnce(() => {
      throw new Error('static generation store missing');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(revalidateBlogPaths({ type: 'settings-changed' })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[blogpanel]'), expect.anything());
    warn.mockRestore();
  });

  it('deduplicates categories so a post in the same category twice revalidates it once', async () => {
    await revalidateBlogPaths({ type: 'post-created', slug: 'x', categories: ['a', 'a'] });
    expect(calls().filter((c) => c === '/blog/category/a')).toHaveLength(1);
  });
});

describe('barrel isolation', () => {
  it('revalidate.ts is not reachable from the lib or root barrels', async () => {
    const { readFileSync } = await import('node:fs');
    for (const barrel of ['src/lib/index.ts', 'src/index.ts']) {
      expect(readFileSync(barrel, 'utf-8')).not.toMatch(/revalidate['"]|from '\.\/revalidate'/);
    }
  });
});
