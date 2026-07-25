import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getStorageProvider,
  getStorageProviderByName,
  registerStorageProvider,
  unregisterStorageProvider,
  listStorageProviderNames,
  isStorageProviderRegistered,
  resetStorageProviders,
  StorageProviderNotRegisteredError,
  GridFSStorageProvider,
  R2StorageProvider,
  generateKey,
} from '../../src/lib/storage';
import type { StorageProvider, MediaUploadResult, StorageObject } from '../../src/lib/storage';
import { resetEnvCache, setConfig, resetConfig, ConfigNotInstalledError } from '../../src/lib/config';

/**
 * Stands in for a third-party backend (Vercel Blob, Supabase, B2, ...): the
 * whole thing a reader is told they can write, in the shape docs/storage.md
 * documents. Returns absolute URLs, as an off-origin backend would, to prove
 * nothing in the pipeline assumes the root-relative form GridFS produces.
 */
class MemoryStorageProvider implements StorageProvider {
  readonly name: string;
  readonly objects = new Map<string, { body: Buffer; contentType: string; at: Date }>();

  constructor(name: string) {
    this.name = name;
  }

  async upload(file: Buffer, filename: string, contentType: string): Promise<MediaUploadResult> {
    const key = generateKey(filename);
    this.objects.set(key, { body: file, contentType, at: new Date() });
    return {
      key,
      url: `https://cdn.example.test/${key}`,
      size: file.length,
      contentType,
    };
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async list(prefix = 'media/'): Promise<StorageObject[]> {
    return [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, o]) => ({ key, size: o.body.length, lastModified: o.at }));
  }
}

const SCAFFOLDED = { basePath: '/blog', adminPath: '/admin/blog', apiPath: '/api/blog' };

const R2_VARS = {
  BLOGPANEL_R2_ACCOUNT_ID: 'acct',
  BLOGPANEL_R2_ACCESS_KEY: 'key',
  BLOGPANEL_R2_SECRET_KEY: 'secret',
  BLOGPANEL_R2_BUCKET: 'bucket',
  BLOGPANEL_R2_PUBLIC_URL: 'https://media.example.com',
};

function clearR2() {
  for (const k of Object.keys(R2_VARS)) delete process.env[k];
  delete process.env.BLOGPANEL_STORAGE;
  resetEnvCache();
}

describe('getStorageProvider', () => {
  beforeEach(clearR2);
  afterEach(clearR2);

  it('falls back to GridFS when R2 is not configured', () => {
    expect(getStorageProvider()).toBeInstanceOf(GridFSStorageProvider);
  });

  it('selects R2 when every R2 variable is present', () => {
    Object.assign(process.env, R2_VARS);
    expect(getStorageProvider()).toBeInstanceOf(R2StorageProvider);
  });

  it('selects GridFS when R2 is only partially configured', () => {
    process.env.BLOGPANEL_R2_ACCOUNT_ID = 'acct';
    expect(getStorageProvider()).toBeInstanceOf(GridFSStorageProvider);
  });

  it('honours the BLOGPANEL_STORAGE override', () => {
    Object.assign(process.env, R2_VARS);
    process.env.BLOGPANEL_STORAGE = 'gridfs';
    expect(getStorageProvider()).toBeInstanceOf(GridFSStorageProvider);
  });

  it('each provider reports its own name', () => {
    expect(new GridFSStorageProvider().name).toBe('gridfs');
    expect(new R2StorageProvider().name).toBe('r2');
  });
});

describe('custom storage providers', () => {
  beforeEach(() => {
    clearR2();
    resetStorageProviders();
  });
  afterEach(() => {
    clearR2();
    resetStorageProviders();
  });

  it('round-trips upload, list and delete through a registered third-party backend', async () => {
    const provider = registerStorageProvider(new MemoryStorageProvider('memory-cdn'));

    const uploaded = await provider.upload(Buffer.from('hello memory'), 'photo.webp', 'image/webp');
    expect(uploaded.key).toMatch(/^media\/\d{4}\/\d{2}\/[0-9a-f]+-photo\.webp$/);
    expect(uploaded.url).toBe(`https://cdn.example.test/${uploaded.key}`);

    // Resolution by name is the whole point: this is the call DELETE makes
    // from a stored Media.provider, and it must reach the same live instance
    // that holds the bytes — not a fresh, empty one.
    const resolved = getStorageProviderByName('memory-cdn');
    expect(resolved).toBe(provider);
    expect((await resolved.list()).map((o) => o.key)).toContain(uploaded.key);

    await resolved.delete(uploaded.key);
    expect((await provider.list()).map((o) => o.key)).not.toContain(uploaded.key);
  });

  it('throws StorageProviderNotRegisteredError for an unknown name — never a silent default', () => {
    // The failure being guarded: falling back to GridFS here would return a
    // provider that resolves cleanly, deletes nothing (generateKey() shapes
    // are identical across backends, so the key simply isn't found), and
    // reports success — stranding the object with nothing logged.
    let thrown: unknown;
    try {
      getStorageProviderByName('not-registered-anywhere');
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(StorageProviderNotRegisteredError);
    expect(thrown).not.toBeInstanceOf(GridFSStorageProvider);
    const error = thrown as StorageProviderNotRegisteredError;
    expect(error.providerName).toBe('not-registered-anywhere');
    // Actionable, not just loud: names what *is* resolvable and what to do.
    expect(error.available).toEqual(['gridfs', 'r2']);
    expect(error.message).toContain('registerStorageProvider');
    expect(error.message).toContain("'gridfs'");
  });

  it('still resolves both built-ins after custom providers are registered', () => {
    registerStorageProvider(new MemoryStorageProvider('memory-extra'));

    expect(getStorageProviderByName('gridfs')).toBeInstanceOf(GridFSStorageProvider);
    expect(getStorageProviderByName('r2')).toBeInstanceOf(R2StorageProvider);
    expect(listStorageProviderNames()).toEqual(['gridfs', 'r2', 'memory-extra']);
  });

  it('refuses to register over a built-in name', () => {
    for (const reserved of ['gridfs', 'r2']) {
      expect(() => registerStorageProvider(new MemoryStorageProvider(reserved))).toThrow(
        /reserved/i
      );
    }
    // And the built-ins are untouched by the attempt.
    expect(getStorageProviderByName('gridfs')).toBeInstanceOf(GridFSStorageProvider);
    expect(getStorageProviderByName('r2')).toBeInstanceOf(R2StorageProvider);
  });

  it('rejects a provider that could not have its objects deleted later', () => {
    expect(() => registerStorageProvider(new MemoryStorageProvider(''))).toThrow(/non-empty/i);
    expect(() =>
      registerStorageProvider({ name: 'half-baked', upload: async () => ({}) } as never)
    ).toThrow(/delete\(\)/);
  });

  it('treats re-registration of the same name as last-write-wins, not an error', () => {
    // Every per-route copy of the generated setup module evaluates its own
    // `new MyProvider()`, so duplicate registration is the normal case under
    // Next.js bundling — exactly as repeated setConfig() calls are.
    const first = registerStorageProvider(new MemoryStorageProvider('memory-dupe'));
    const second = registerStorageProvider(new MemoryStorageProvider('memory-dupe'));

    expect(second).not.toBe(first);
    expect(getStorageProviderByName('memory-dupe')).toBe(second);
    expect(listStorageProviderNames().filter((n) => n === 'memory-dupe')).toHaveLength(1);
  });

  it('registers into a globalThis slot, so a second module copy sees the same registry', () => {
    // The per-route module duplication guard. A module-scoped Map would make
    // resolution depend on which route entry happened to run registration —
    // an upload that works and a delete that throws, in the same deployment.
    registerStorageProvider(new MemoryStorageProvider('memory-global'));

    const slot = (globalThis as Record<symbol, unknown>)[
      Symbol.for('next-blogpanel.storage.registry.v1')
    ] as Map<string, StorageProvider>;

    expect(slot).toBeInstanceOf(Map);
    expect(slot.get('memory-global')!.name).toBe('memory-global');
  });

  it('unregisters, and the name stops resolving', () => {
    registerStorageProvider(new MemoryStorageProvider('memory-temp'));
    expect(isStorageProviderRegistered('memory-temp')).toBe(true);

    expect(unregisterStorageProvider('memory-temp')).toBe(true);
    expect(isStorageProviderRegistered('memory-temp')).toBe(false);
    expect(() => getStorageProviderByName('memory-temp')).toThrow(
      StorageProviderNotRegisteredError
    );
  });

  it('BLOGPANEL_STORAGE selects a registered custom provider by name', () => {
    const provider = registerStorageProvider(new MemoryStorageProvider('memory-forced'));
    process.env.BLOGPANEL_STORAGE = 'memory-forced';
    resetEnvCache();

    expect(getStorageProvider()).toBe(provider);
  });

  it('BLOGPANEL_STORAGE naming an unregistered provider throws instead of auto-selecting', () => {
    // Covers the typo case the old z.enum(['gridfs','r2']) used to catch.
    // Falling through to the automatic GridFS/R2 choice would silently write
    // uploads to a backend the operator explicitly said not to use.
    process.env.BLOGPANEL_STORAGE = 'memroy-cdn';
    resetEnvCache();

    expect(() => getStorageProvider()).toThrow(StorageProviderNotRegisteredError);
    expect(() => getStorageProvider()).toThrow(/memroy-cdn/);
  });

  it('treats a blank BLOGPANEL_STORAGE as unset rather than as a provider name', () => {
    process.env.BLOGPANEL_STORAGE = '';
    resetEnvCache();
    expect(getStorageProvider()).toBeInstanceOf(GridFSStorageProvider);

    process.env.BLOGPANEL_STORAGE = '   ';
    resetEnvCache();
    expect(getStorageProvider()).toBeInstanceOf(GridFSStorageProvider);
  });

  it('leaves the GridFS default and R2 auto-selection intact', () => {
    registerStorageProvider(new MemoryStorageProvider('memory-bystander'));

    expect(getStorageProvider()).toBeInstanceOf(GridFSStorageProvider);

    Object.assign(process.env, R2_VARS);
    resetEnvCache();
    expect(getStorageProvider()).toBeInstanceOf(R2StorageProvider);
  });
});

describe('GridFSStorageProvider', () => {
  it('round-trips upload, list and delete', async () => {
    const provider = new GridFSStorageProvider();
    const body = Buffer.from('hello gridfs');

    const uploaded = await provider.upload(body, 'photo.webp', 'image/webp');
    expect(uploaded.key).toMatch(/^media\/\d{4}\/\d{2}\/[0-9a-f]+-photo\.webp$/);
    expect(uploaded.size).toBe(body.length);
    expect(uploaded.contentType).toBe('image/webp');

    const listed = await provider.list();
    expect(listed.map((o) => o.key)).toContain(uploaded.key);

    await provider.delete(uploaded.key);
    const after = await provider.list();
    expect(after.map((o) => o.key)).not.toContain(uploaded.key);
  });

  it('deleting a missing key resolves without throwing', async () => {
    const provider = new GridFSStorageProvider();
    await expect(provider.delete('media/2020/01/deadbeef-gone.webp')).resolves.toBeUndefined();
  });
});

describe('GridFS media URLs come from the installed config', () => {
  // The release-blocking bug: the config file was generated but never loaded,
  // so an install scaffolded with `--api-path /api/articles` wrote
  // `/api/blog/media/file/...` into the media document AND into the body of
  // every post embedding the image — a route that does not exist, and one that
  // correcting the config afterwards cannot repair. These two tests fail if
  // the user's config stops reaching the server.
  afterEach(() => {
    resetConfig();
    setConfig(SCAFFOLDED);
  });

  it('uses the configured apiPath, not the default', async () => {
    setConfig({ ...SCAFFOLDED, apiPath: '/api/articles' });

    const uploaded = await new GridFSStorageProvider().upload(
      Buffer.from('hello gridfs'),
      'photo.webp',
      'image/webp'
    );

    expect(uploaded.url).toBe(`/api/articles/media/file/${uploaded.key}`);
    expect(uploaded.url).not.toContain('/api/blog');

    await new GridFSStorageProvider().delete(uploaded.key);
  });

  it('refuses to invent a URL when no config reached the server, and stores nothing', async () => {
    resetConfig();
    const provider = new GridFSStorageProvider();

    await expect(
      provider.upload(Buffer.from('hello gridfs'), 'orphan.webp', 'image/webp')
    ).rejects.toThrow(/no configuration has been installed/i);
    await expect(
      provider.upload(Buffer.from('hello gridfs'), 'orphan.webp', 'image/webp')
    ).rejects.toBeInstanceOf(ConfigNotInstalledError);

    // The refusal has to come before the bytes are written, or every rejected
    // upload would leave an unreferenced object behind in the bucket.
    setConfig(SCAFFOLDED);
    const listed = await provider.list();
    expect(listed.some((o) => o.key.endsWith('-orphan.webp'))).toBe(false);
  });
});
