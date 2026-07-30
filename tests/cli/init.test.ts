import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { init } from '../../src/cli/init';
import { SETUP_MODULE } from '../../src/cli/templates';

function makeProject(existingFiles: string[] = []): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'next-blogpanel-init-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'scratch', dependencies: { next: '^14.0.0' } })
  );
  const appDir = path.join(dir, 'app');
  fs.mkdirSync(appDir, { recursive: true });
  for (const rel of existingFiles) {
    const filePath = path.join(appDir, rel);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, '// pre-existing 0.7.x file, untouched by init\n');
  }
  return dir;
}

async function runInit(dir: string): Promise<string> {
  const logs: string[] = [];
  const logSpy = vi.spyOn(console, 'log').mockImplementation((msg?: unknown) => {
    logs.push(String(msg ?? ''));
  });
  try {
    // cwd is passed explicitly rather than via process.chdir(), which
    // vitest's default worker-thread pool does not support.
    await init({ blogPath: '/blog', adminPath: '/admin/blog', apiPath: '/api/blog', cwd: dir });
  } finally {
    logSpy.mockRestore();
  }
  return logs.join('\n');
}

describe('init — warns when the setup module cannot reach any file (Finding 1)', () => {
  let dir: string;

  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('warns when the setup module is freshly created but every file that would import it already existed', async () => {
    // Reproduces the broken 0.7.x -> 1.0 upgrade path: a user re-runs `init`
    // after upgrading, and every route/layout/page it would scaffold already
    // exists in their tree (renamed, not regenerated). init writes only the
    // new next-blogpanel.setup.ts and skips everything else — so nothing
    // ever imports it, and every GridFS upload will throw CONFIG_NOT_INSTALLED.
    dir = makeProject(['blog/page.tsx', 'blog/[slug]/page.tsx', 'api/blog/media/route.ts']);

    const output = await runInit(dir);

    // The setup module really was written this run...
    expect(output).toContain(`✓ ${SETUP_MODULE}.ts`);
    // ...and the warning names it, explains the consequence, and points at
    // the migration doc rather than leaving the developer to guess.
    expect(output).toContain('IMPORTANT');
    expect(output).toContain(`${SETUP_MODULE}.ts`);
    expect(output).toContain('CONFIG_NOT_INSTALLED');
    expect(output).toContain('docs/migrating-from-nextblogkit.md');
    // It names every file it skipped, not just a generic notice.
    expect(output).toContain('blog/page.tsx');
    expect(output).toContain('blog/[slug]/page.tsx');
    expect(output).toContain('api/blog/media/route.ts');

    // The setup module itself was written, not skipped, so it must not be
    // listed among the "left untouched" files in the warning.
    const warningSection = output.slice(output.indexOf('IMPORTANT'));
    expect(warningSection).not.toContain(`- ${SETUP_MODULE}.ts`);
  });

  it('prints the warning last, after the "Next steps" block, not interleaved with the per-file scaffold lines', async () => {
    dir = makeProject(['blog/page.tsx']);

    const output = await runInit(dir);

    const nextStepsIndex = output.indexOf('Next steps');
    const warningIndex = output.indexOf('IMPORTANT');
    expect(nextStepsIndex).toBeGreaterThan(-1);
    expect(warningIndex).toBeGreaterThan(nextStepsIndex);
  });

  it('does not warn on a fresh install — nothing was skipped, so there is nothing to warn about', async () => {
    dir = makeProject([]);

    const output = await runInit(dir);

    expect(output).toContain(`✓ ${SETUP_MODULE}.ts`);
    expect(output).not.toContain('IMPORTANT');
    expect(output).not.toContain('CONFIG_NOT_INSTALLED');
  });

  it('does not warn when the setup module itself already existed — nothing new happened this run', async () => {
    // A second re-run after the first already surfaced (and, presumably,
    // was acted on or intentionally ignored). The setup module was not
    // freshly written this time, so re-printing the warning would be noise.
    dir = makeProject(['blog/page.tsx', `${SETUP_MODULE}.ts`]);

    const output = await runInit(dir);

    expect(output).not.toContain('IMPORTANT');
  });
});

describe('init — scaffolds middleware.ts at the project root', () => {
  let dir: string;

  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes middleware.ts wiring createBlogRedirectMiddleware at the configured api path', async () => {
    dir = makeProject([]);

    const output = await runInit(dir);

    const middlewarePath = path.join(dir, 'middleware.ts');
    expect(fs.existsSync(middlewarePath)).toBe(true);
    const content = fs.readFileSync(middlewarePath, 'utf-8');
    expect(content).toContain("import { createBlogRedirectMiddleware } from 'next-blogpanel/middleware';");
    expect(content).toContain("createBlogRedirectMiddleware({ apiPath: '/api/blog' });");
    expect(output).toContain('✓ middleware.ts');

    // The matcher must survive the source file's string escaping into a
    // regex path-to-regexp actually accepts at runtime — not just look
    // plausible in the template literal.
    const matcherMatch = content.match(/matcher: \['(.+)'\]/);
    expect(matcherMatch).not.toBeNull();
    expect(() => new RegExp(matcherMatch![1])).not.toThrow();
  });

  it('skips an existing middleware.ts rather than overwriting it', async () => {
    dir = makeProject([]);
    fs.writeFileSync(path.join(dir, 'middleware.ts'), '// hand-written middleware, do not touch\n');

    const output = await runInit(dir);

    const content = fs.readFileSync(path.join(dir, 'middleware.ts'), 'utf-8');
    expect(content).toBe('// hand-written middleware, do not touch\n');
    expect(output).toContain('⚠ Skipping middleware.ts (already exists)');
    expect(output).not.toContain('✓ middleware.ts');
  });

  it('scaffolds the [slug] page with the resolveRedirect fallback for slug-change redirects', async () => {
    dir = makeProject([]);

    await runInit(dir);

    const slugPagePath = path.join(dir, 'app', 'blog', '[slug]', 'page.tsx');
    expect(fs.existsSync(slugPagePath)).toBe(true);
    const content = fs.readFileSync(slugPagePath, 'utf-8');
    expect(content).toContain('resolveRedirect');
    expect(content).toContain("import { redirect, permanentRedirect } from 'next/navigation';");
  });

  it('honours the stored status code instead of 307ing every redirect', async () => {
    // `redirect()` is a 307 in Next.js. A slug-change redirect is stored as a
    // 301 and read by search engines as a permanent move; serving it as a
    // temporary one throws away the whole point of recording it.
    dir = makeProject([]);

    await runInit(dir);

    const content = fs.readFileSync(path.join(dir, 'app', 'blog', '[slug]', 'page.tsx'), 'utf-8');
    expect(content).toContain('permanentRedirect(hit.to)');
    expect(content).toContain('hit.statusCode === 302');
  });
});

describe('init — scaffolded pages are static with path-based pagination', () => {
  let dir: string;

  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  const read = (...parts: string[]) => fs.readFileSync(path.join(dir, 'app', ...parts), 'utf-8');

  it('the listing page is ISR and reads no query strings', async () => {
    dir = makeProject([]);
    await runInit(dir);
    const content = read('blog', 'page.tsx');
    expect(content).toContain('export const revalidate = 300');
    expect(content).not.toContain('searchParams');
  });

  it('scaffolds the paginated listing route with build-time params and a page-1 redirect guard', async () => {
    dir = makeProject([]);
    await runInit(dir);
    const content = read('blog', 'page', '[n]', 'page.tsx');
    expect(content).toContain('export const revalidate = 300');
    expect(content).toContain('export const dynamicParams = true');
    expect(content).toContain('generateStaticParams');
    expect(content).toContain("redirect('/blog')");
    expect(content).toContain('pageHref');
  });

  it('both pagination routes redirect any non-canonical spelling of the page number', async () => {
    // parseInt('2abc', 10) is 2 and parseInt('02', 10) is 2, so without this
    // guard /blog/page/2abc, /blog/page/02 and /blog/page/2 would each render
    // page 2 at a URL of its own — duplicate content with no canonical, in an
    // SEO product. Only the round-tripping spelling renders.
    dir = makeProject([]);
    await runInit(dir);

    const listing = read('blog', 'page', '[n]', 'page.tsx');
    expect(listing).toContain('String(page) !== n');
    expect(listing).toContain('redirect(`/blog/page/${page}`)');

    const category = read('blog', 'category', '[slug]', 'page', '[n]', 'page.tsx');
    expect(category).toContain('String(page) !== n');
    expect(category).toContain('redirect(`/blog/category/${slug}/page/${page}`)');
  });

  it('the category page is ISR with build-time params and no query strings', async () => {
    dir = makeProject([]);
    await runInit(dir);
    const content = read('blog', 'category', '[slug]', 'page.tsx');
    expect(content).toContain('export const revalidate = 300');
    expect(content).toContain('generateStaticParams');
    expect(content).not.toContain('searchParams');
  });

  it('scaffolds the category pagination route rendering on demand', async () => {
    dir = makeProject([]);
    await runInit(dir);
    const content = read('blog', 'category', '[slug]', 'page', '[n]', 'page.tsx');
    expect(content).toContain('export const dynamicParams = true');
    expect(content).toContain('notFound()');
    expect(content).toContain('pageHref');
  });

  it('the post page pre-builds published slugs', async () => {
    dir = makeProject([]);
    await runInit(dir);
    const content = read('blog', '[slug]', 'page.tsx');
    expect(content).toContain('export const revalidate = 300');
    expect(content).toContain('export const dynamicParams = true');
    expect(content).toContain('generateStaticParams');
  });

  it('reads settings at regeneration time and applies the admin-chosen variant in every scaffolded template', async () => {
    // These pages regenerate on revalidate/settings-changed, not per view (see
    // the tests above), so getSettings() here is a regeneration-time read —
    // an admin's variant choice goes live on the next regeneration.
    dir = makeProject([]);
    await runInit(dir);

    for (const parts of [
      ['blog', 'page.tsx'],
      ['blog', 'page', '[n]', 'page.tsx'],
      ['blog', 'category', '[slug]', 'page.tsx'],
      ['blog', 'category', '[slug]', 'page', '[n]', 'page.tsx'],
    ]) {
      const content = read(...parts);
      expect(content).toContain('getSettings');
      expect(content).toContain('coerceListingVariant');
    }

    const postContent = read('blog', '[slug]', 'page.tsx');
    expect(postContent).toContain('getSettings');
    expect(postContent).toContain('coercePostVariant');
  });
});

describe('init — scaffolded pages emit the JSON-LD entity graph', () => {
  let dir: string;

  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  const read = (...parts: string[]) => fs.readFileSync(path.join(dir, 'app', ...parts), 'utf-8');

  it('gives the listing page a WebSite + Organization graph', async () => {
    dir = makeProject([]);

    await runInit(dir);

    const content = read('blog', 'page.tsx');
    expect(content).toContain('application/ld+json');
    expect(content).toContain('webSiteNode(');
    expect(content).toContain('organizationNode(');
    // Guarded: an @id with no origin resolves against whoever reads it, so the
    // whole script is dropped when BLOGPANEL_SITE_URL is unset.
    expect(content).toContain('getEnvConfig');
    expect(content).toContain('siteUrl');
  });

  it('gives the post page the BlogPosting plus the Person and Organization nodes it references', async () => {
    dir = makeProject([]);

    await runInit(dir);

    const content = read('blog', '[slug]', 'page.tsx');
    expect(content).toContain('application/ld+json');
    expect(content).toContain('generateStructuredData(post)');
    expect(content).toContain('articleEntityNodes(post,');
    expect(content).toContain('getEnvConfig');
  });
});
