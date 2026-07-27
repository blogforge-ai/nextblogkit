import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getConfig,
  setConfig,
  resetConfig,
  isConfigInstalled,
  requireApiPath,
  ConfigNotInstalledError,
  resolveAuditRetentionDays,
  DEFAULT_AUDIT_RETENTION_DAYS,
} from '../../src/lib/config';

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

  it('merges a redundant, identical call over the currently-installed config — idempotent, not a reset', () => {
    setConfig({ apiPath: '/api/articles', postsPerPage: 25 });
    setConfig({ apiPath: '/api/articles' });

    // The generated setup module is imported by many routes and may be
    // evaluated more than once; the result must not depend on how often —
    // and, critically, a later call that omits a key must not erase a value
    // only an earlier call set (that used to reset postsPerPage to the
    // default here, which is exactly finding 2: a second, unrelated
    // setConfig() call silently discarding earlier values).
    expect(getConfig().postsPerPage).toBe(25);
    expect(getConfig().apiPath).toBe('/api/articles');
  });

  it('a later, unrelated partial call does not discard values only an earlier call set — regression guard for finding 2', () => {
    // This is the exact scenario the finding describes: the generated setup
    // module installs the full config once, and application code later calls
    // setConfig() again with something unrelated (docs/configuration.md
    // shows this pattern). Under the old "always merge over the defaults"
    // semantics, this second call would silently reset apiPath back to
    // '/api/blog' while leaving `installed` true — so requireApiPath() would
    // wave the reset value through and persist it into a GridFS media URL.
    setConfig({ apiPath: '/api/articles', basePath: '/writing', postsPerPage: 25 });

    setConfig({ theme: { darkMode: false } });

    expect(getConfig().apiPath).toBe('/api/articles');
    expect(getConfig().basePath).toBe('/writing');
    expect(getConfig().postsPerPage).toBe(25);
    expect(getConfig().theme.darkMode).toBe(false);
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

  it('throws a ConfigNotInstalledError instance, not just an Error with a matching message', () => {
    // finding 6: src/api/media.ts used to detect this case by
    // `error.message.startsWith('Next BlogPanel:')`, which breaks silently
    // the moment the message wording changes. A dedicated class is matched
    // by `instanceof` instead, which cannot drift like that.
    expect(() => requireApiPath('a test value')).toThrowError(ConfigNotInstalledError);
  });
});

describe('a later setConfig() call that changes apiPath', () => {
  // finding 2: apiPath is baked into GridFS media URLs already written to
  // the database and into the body of every post that embeds one of those
  // images, so silently changing it out from under an already-installed
  // config is worth surfacing — it is still honoured (this is not a lock),
  // just not silent.
  it('warns once, naming the previous and new value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    setConfig({ apiPath: '/api/articles' });
    setConfig({ apiPath: '/api/writing' });

    expect(warn).toHaveBeenCalledTimes(1);
    const [message] = warn.mock.calls[0];
    expect(message).toContain('/api/articles');
    expect(message).toContain('/api/writing');
    expect(getConfig().apiPath).toBe('/api/writing');

    warn.mockRestore();
  });

  it('does not warn on the very first install — nothing to conflict with yet', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    setConfig({ apiPath: '/api/articles' });

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not warn on a redundant call with the identical apiPath', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    setConfig({ apiPath: '/api/articles', postsPerPage: 25 });
    setConfig({ apiPath: '/api/articles' });

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not warn when a later call omits apiPath entirely', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    setConfig({ apiPath: '/api/articles' });
    setConfig({ theme: { darkMode: false } });

    expect(warn).not.toHaveBeenCalled();
    expect(getConfig().apiPath).toBe('/api/articles');
    warn.mockRestore();
  });
});

/**
 * Audit retention is deliberately NOT a key in `next-blogpanel.config.ts`.
 *
 * `migrate` — the only thing that acts on it — runs as its own process and
 * cannot read a TypeScript config file, so a key there could only ever be
 * decorative. It lives in the environment instead, next to every other
 * setting the CLI needs, and it is validated rather than coerced: a TTL index
 * deletes rows permanently, so guessing at a value the operator did not write
 * is the one outcome that must not happen.
 */
describe('resolveAuditRetentionDays', () => {
  const VAR = 'BLOGPANEL_AUDIT_RETENTION_DAYS';

  it('defaults to 90 days when unset', () => {
    expect(resolveAuditRetentionDays({})).toEqual({ days: 90, source: 'default' });
    expect(DEFAULT_AUDIT_RETENTION_DAYS).toBe(90);
  });

  it('treats a blank assignment as unset', () => {
    expect(resolveAuditRetentionDays({ [VAR]: '' }).source).toBe('default');
    expect(resolveAuditRetentionDays({ [VAR]: '   ' }).source).toBe('default');
  });

  it('reads a whole number of days from the environment', () => {
    expect(resolveAuditRetentionDays({ [VAR]: '365' })).toEqual({ days: 365, source: 'env' });
    expect(resolveAuditRetentionDays({ [VAR]: ' 30 ' })).toEqual({ days: 30, source: 'env' });
  });

  it('accepts 0 as "keep everything forever"', () => {
    expect(resolveAuditRetentionDays({ [VAR]: '0' })).toEqual({ days: 0, source: 'env' });
  });

  it('throws on anything it cannot read as a whole number, naming the variable and the value', () => {
    for (const bad of ['ninety', '90d', '1.5', '-1', '1e3', '٩٠']) {
      expect(() => resolveAuditRetentionDays({ [VAR]: bad })).toThrow(VAR);
      expect(() => resolveAuditRetentionDays({ [VAR]: bad })).toThrow(bad);
    }
  });

  it('reads process.env when given no environment', () => {
    const original = process.env[VAR];
    process.env[VAR] = '7';
    try {
      expect(resolveAuditRetentionDays()).toEqual({ days: 7, source: 'env' });
    } finally {
      if (original === undefined) delete process.env[VAR];
      else process.env[VAR] = original;
    }
  });
});
