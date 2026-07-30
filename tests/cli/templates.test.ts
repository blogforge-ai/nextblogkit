import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { getTemplates, setupSpecifier } from '../../src/cli/templates';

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

  it('every scaffolded file imports the setup module that installs the config', () => {
    // Without this the user's next-blogpanel.config.ts is generated and never
    // read, and every path in it — apiPath above all — is silently ignored at
    // runtime. Next.js instantiates server modules per route entry, so no
    // single route can install the config on behalf of the others: the import
    // has to be in all of them.
    const templates = getTemplates(CUSTOM);
    const setup = templates.find((t) => t.path === 'next-blogpanel.setup.ts');

    expect(setup).toBeDefined();
    expect(setup!.content).toContain("import { setConfig } from 'next-blogpanel'");
    expect(setup!.content).toContain("import config from '../next-blogpanel.config'");
    expect(setup!.content).toContain('setConfig(config)');

    for (const t of templates) {
      if (t.path === 'next-blogpanel.setup.ts') continue;
      expect(t.content).toContain(`import '${setupSpecifier(t.path)}';`);
    }
  });

  it('points each setup import at the app directory, however deep the file is', () => {
    const templates = getTemplates(CUSTOM);
    const byPath = (p: string) => templates.find((t) => t.path === p)!;

    // app/blogs/page.tsx -> app/next-blogpanel.setup.ts
    expect(byPath('blogs/page.tsx').content).toContain("import '../next-blogpanel.setup';");
    expect(byPath('blogs/[slug]/page.tsx').content).toContain(
      "import '../../next-blogpanel.setup';"
    );
    expect(byPath('api/blogs/posts/route.ts').content).toContain(
      "import '../../../next-blogpanel.setup';"
    );
    expect(byPath('api/blogs/media/file/[...key]/route.ts').content).toContain(
      "import '../../../../../next-blogpanel.setup';"
    );
  });

  it('reaches the root config from src/app when told to', () => {
    const setup = getTemplates({ ...DEFAULT, configImport: '../../next-blogpanel.config' }).find(
      (t) => t.path === 'next-blogpanel.setup.ts'
    )!;
    expect(setup.content).toContain("import config from '../../next-blogpanel.config'");
  });

  it('gives every rendered category a way back to its human name', () => {
    // post.categories stores slugs (1.1.0 normalises names to slugs on write).
    // A scaffold that renders the raw value shows "ai-search-discovery" where
    // the reader used to see "AI Search & Discovery" — the regression the
    // display-resolution work exists to prevent. Every template that renders a
    // category must therefore hand the catalogue to whatever renders it.
    const templates = getTemplates(CUSTOM);
    const byPath = (p: string) => templates.find((t) => t.path === p)!;

    for (const path of ['blogs/page.tsx', 'blogs/category/[slug]/page.tsx']) {
      expect(byPath(path).content).toContain('categories={JSON.parse(JSON.stringify(categories))}');
    }

    const postPage = byPath('blogs/[slug]/page.tsx').content;
    expect(postPage).toContain('listCategories');
    expect(postPage).toContain('categoryLabel(post.categories[0], categories)');
    expect(postPage).toContain('categoryLabel(cat, categories)');
    expect(postPage).toContain('categories={categories}');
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

  // Every template is a string, so nothing typechecks or even parses it on the
  // way out — a stray brace in the JSX below ships as a scaffolded file that
  // will not compile in the user's project. Parsing is cheap and catches it here.
  it.each(getTemplates(DEFAULT).map((t) => [t.path, t.content] as const))(
    'scaffolds %s as parseable TypeScript',
    (filePath, content) => {
      const result = ts.transpileModule(content, {
        compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext },
        fileName: filePath.endsWith('.tsx') ? filePath : `${filePath}x`,
        reportDiagnostics: true,
      });
      const messages = (result.diagnostics ?? []).map((d) =>
        ts.flattenDiagnosticMessageText(d.messageText, ' ')
      );
      expect(messages).toEqual([]);
    }
  );
});
