import { describe, it, expect } from 'vitest';
import { getTemplates } from '../../src/cli/templates';

const CUSTOM = { blogPath: '/blogs', adminPath: '/team-admin', apiPath: '/api/blogs' };
const DEFAULT = { blogPath: '/blog', adminPath: '/admin/blog', apiPath: '/api/blog' };

describe('getTemplates', () => {
  it('derives scaffold file paths from options', () => {
    const paths = getTemplates(CUSTOM).map((t) => t.path);
    expect(paths).toContain('blogs/page.tsx');
    expect(paths).toContain('blogs/[slug]/page.tsx');
    expect(paths).toContain('team-admin/settings/page.tsx');
    expect(paths).toContain('api/blogs/posts/route.ts');
  });

  it('leaves no default path behind when options are custom', () => {
    for (const t of getTemplates(CUSTOM)) {
      expect(t.path.startsWith('blog/')).toBe(false);
      expect(t.path.startsWith('admin/blog/')).toBe(false);
      expect(t.path.startsWith('api/blog/')).toBe(false);
    }
  });

  it('derives link and fetch paths inside template contents', () => {
    for (const t of getTemplates(CUSTOM)) {
      expect(t.content).not.toContain('"/blog"');
      expect(t.content).not.toContain('"/api/blog"');
      expect(t.content).not.toContain('/admin/blog');
    }
    const listPage = getTemplates(CUSTOM).find((t) => t.path === 'blogs/page.tsx')!;
    expect(listPage.content).toContain('basePath="/blogs"');
    expect(listPage.content).toContain('apiPath="/api/blogs"');
  });

  it('still produces the documented defaults', () => {
    const paths = getTemplates(DEFAULT).map((t) => t.path);
    expect(paths).toContain('blog/page.tsx');
    expect(paths).toContain('admin/blog/page.tsx');
    expect(paths).toContain('api/blog/posts/route.ts');
  });

  it('tolerates paths with or without leading and trailing slashes', () => {
    const paths = getTemplates({ blogPath: 'writing/', adminPath: '/admin/writing', apiPath: 'api/writing' })
      .map((t) => t.path);
    expect(paths).toContain('writing/page.tsx');
    expect(paths).toContain('admin/writing/page.tsx');
    expect(paths).toContain('api/writing/posts/route.ts');
  });

  it('scaffolds the public media file route under the configured api path', () => {
    const paths = getTemplates(CUSTOM).map((t) => t.path);
    expect(paths).toContain('api/blogs/media/file/[...key]/route.ts');
  });

  it('collapses the blog and admin trees onto each other when both paths normalise to the site root', () => {
    // Pinning the underlying invariant: getTemplates itself has no guard against
    // this, so it silently produces duplicate paths. init.ts is responsible for
    // rejecting this combination before any file is written — this test just
    // documents why that guard is necessary.
    const paths = getTemplates({ blogPath: '/', adminPath: '/', apiPath: '/api/blog' }).map((t) => t.path);
    const layoutCount = paths.filter((p) => p === '/layout.tsx').length;
    expect(layoutCount).toBeGreaterThan(1);
    const pageCount = paths.filter((p) => p === '/page.tsx').length;
    expect(pageCount).toBeGreaterThan(1);
  });
});
