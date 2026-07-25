import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getStorageProvider, GridFSStorageProvider, R2StorageProvider } from '../../src/lib/storage';
import { resetEnvCache, setConfig, resetConfig, ConfigNotInstalledError } from '../../src/lib/config';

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
