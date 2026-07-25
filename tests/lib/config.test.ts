import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getConfig, setConfig, resetConfig, isConfigInstalled, requireApiPath } from '../../src/lib/config';

const SCAFFOLDED = { basePath: '/blog', adminPath: '/admin/blog', apiPath: '/api/blog' };

// Every test in this file starts from "nothing installed" and puts the shared
// default back afterwards, so it cannot leak into other files that assume a
// scaffolded runtime (tests/setup.ts installs one for everyone else).
beforeEach(resetConfig);
afterEach(() => {
  resetConfig();
  setConfig(SCAFFOLDED);
});

describe('setConfig / getConfig', () => {
  it('makes the user config the answer getConfig() gives from then on', () => {
    expect(getConfig().apiPath).toBe('/api/blog');

    setConfig({ apiPath: '/api/articles', basePath: '/writing', postsPerPage: 25 });

    expect(getConfig().apiPath).toBe('/api/articles');
    expect(getConfig().basePath).toBe('/writing');
    expect(getConfig().postsPerPage).toBe(25);
  });

  it('fills unspecified keys from the defaults, including nested ones', () => {
    setConfig({ apiPath: '/api/articles', editor: { maxImageSize: 1024 } });

    const config = getConfig();
    expect(config.adminPath).toBe('/admin/blog');
    expect(config.editor.maxImageSize).toBe(1024);
    // maxUploadSize is a sibling of the key that was overridden — the merge
    // must not drop it. Swapping these two limits is the documented hazard.
    expect(config.editor.maxUploadSize).toBe(10 * 1024 * 1024);
    expect(config.features.search).toBe(true);
    expect(config.theme.variables['--nbp-primary']).toBe('#2563eb');
  });

  it('merges each call over the defaults, never over the previous call', () => {
    setConfig({ apiPath: '/api/articles', postsPerPage: 25 });
    setConfig({ apiPath: '/api/articles' });

    // The generated setup module is imported by many routes and may be
    // evaluated more than once; the result must not depend on how often.
    expect(getConfig().postsPerPage).toBe(10);
    expect(getConfig().apiPath).toBe('/api/articles');
  });

  it('leaves the installed config alone when getConfig() is called with overrides', () => {
    setConfig({ apiPath: '/api/articles' });

    expect(getConfig({ apiPath: '/api/one-off' }).apiPath).toBe('/api/one-off');
    expect(getConfig().apiPath).toBe('/api/articles');
  });

  it('reports whether anything has been installed', () => {
    expect(isConfigInstalled()).toBe(false);
    setConfig({});
    expect(isConfigInstalled()).toBe(true);
  });
});

describe('config reaches every module instance in the process', () => {
  // This is the regression that made the release-blocking bug possible.
  //
  // Next.js instantiates server modules per route entry: the copy of
  // src/lib/config that runs inside /api/blog/media is frequently NOT the copy
  // that runs inside /blog/[slug]. Module-level state in config.ts would
  // therefore be invisible across routes, and whether the user's config
  // applied would depend on which route happened to be hit.
  //
  // vi.resetModules() gives us exactly that situation: a second, independent
  // instantiation of the module graph, with its own module-scope variables.
  // The config installed through the first instance must still be visible
  // through the second one. If someone reverts the globalThis slot to a
  // module-level `let`, this test fails.
  it('a config installed by one module instance is visible to a second, freshly instantiated one', async () => {
    const first = await import('../../src/lib/config');
    first.resetConfig();
    first.setConfig({ apiPath: '/api/articles' });

    vi.resetModules();
    const second = await import('../../src/lib/config');

    expect(second).not.toBe(first);
    expect(second.getConfig().apiPath).toBe('/api/articles');
    expect(second.isConfigInstalled()).toBe(true);

    vi.resetModules();
  });
});

describe('requireApiPath', () => {
  it('returns the configured path once a config is installed', () => {
    setConfig({ apiPath: '/api/articles' });
    expect(requireApiPath('a test value')).toBe('/api/articles');
  });

  it('refuses to guess when no config was ever installed', () => {
    expect(() => requireApiPath('the URL for this GridFS upload')).toThrowError(
      /no configuration has been installed/i
    );
  });

  it('names the value it could not resolve and how to fix it', () => {
    let message = '';
    try {
      requireApiPath('the URL for this GridFS upload');
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('the URL for this GridFS upload');
    expect(message).toContain('next-blogpanel.setup');
    expect(message).toContain('setConfig');
  });
});
