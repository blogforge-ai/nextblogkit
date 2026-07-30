import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Cross-layer pin: the revalidation helper (`src/lib/revalidate.ts`) and the
 * scaffolded route shapes (`src/cli/templates.ts`) are written in two files
 * that know nothing about each other, and the headline feature of the ISR
 * work — "a settings change is live before the save response returns" — is
 * exactly the claim that quietly half-breaks if they drift apart. Rename
 * `page/[n]` to `p/[n]` in the templates, or add a sixth blog route, and
 * every existing test still passes while one surface silently goes stale
 * until the 5-minute timer catches it.
 *
 * So the routes here are not written down: they are read back off a real
 * `init` run (the scratch-project pattern from tests/cli/init.test.ts) and
 * compared against the paths `settings-changed` actually asks Next.js to
 * regenerate.
 *
 * Placed in tests/lib rather than tests/cli because the property under test
 * belongs to the helper — its path set has to be complete — and because this
 * is where the `next/cache` mock and the rest of the helper's coverage live.
 * The `init` run is the fixture, not the subject.
 */
const revalidatePath = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: (...args: unknown[]) => revalidatePath(...args) }));

import { revalidateBlogPaths } from '../../src/lib/revalidate';
import { getConfig } from '../../src/lib/config';
import { init } from '../../src/cli/init';

/** `/blog` today — read, not hardcoded, so the scaffold and the helper share one base. */
const basePath = getConfig().basePath;

let dir: string;

afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  revalidatePath.mockClear();
});

/** Scaffolds a real project and returns every blog route `init` wrote, as a route shape. */
async function scaffoldBlogRoutes(): Promise<string[]> {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'next-blogpanel-routes-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'scratch', dependencies: { next: '^14.0.0' } })
  );
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });

  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await init({ blogPath: basePath, adminPath: '/admin/blog', apiPath: '/api/blog', cwd: dir });
  } finally {
    logSpy.mockRestore();
  }

  // A directory holding a page.tsx is a route; its path under app/ is the URL,
  // dynamic segments and all. layout.tsx and everything under the admin/api
  // trees are not blog routes and are not walked.
  const walk = (fsDir: string, route: string): string[] => {
    const found: string[] = [];
    for (const entry of fs.readdirSync(fsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) found.push(...walk(path.join(fsDir, entry.name), `${route}/${entry.name}`));
      else if (entry.name === 'page.tsx') found.push(route);
    }
    return found.sort();
  };

  return walk(path.join(dir, 'app', ...basePath.split('/').filter(Boolean)), basePath);
}

/** The route shape behind each revalidation call: a literal path, or the dynamic route a 'page' call names. */
const revalidatedRoutes = () => new Set(revalidatePath.mock.calls.map((c) => String(c[0])));

describe('settings-changed covers every scaffolded blog route', () => {
  it('scaffolds the route set this test is about (guard: an empty walk would pass vacuously)', async () => {
    const routes = await scaffoldBlogRoutes();
    expect(routes).toEqual([
      '/blog',
      '/blog/[slug]',
      '/blog/category/[slug]',
      '/blog/category/[slug]/page/[n]',
      '/blog/page/[n]',
    ]);
  });

  it('leaves no scaffolded blog route un-revalidated', async () => {
    const routes = await scaffoldBlogRoutes();
    await revalidateBlogPaths({ type: 'settings-changed' });

    const revalidated = revalidatedRoutes();
    expect(routes.filter((route) => !revalidated.has(route))).toEqual([]);
  });

  it('revalidates no route the scaffold does not produce', async () => {
    // The other drift direction: a template renamed or dropped leaves the
    // helper regenerating a route that no longer exists, and the surface that
    // replaced it is the one going stale.
    const routes = await scaffoldBlogRoutes();
    await revalidateBlogPaths({ type: 'settings-changed' });

    expect([...revalidatedRoutes()].filter((route) => !routes.includes(route))).toEqual([]);
  });
});
