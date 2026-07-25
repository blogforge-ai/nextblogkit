import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import sharp from 'sharp';
import { DELETE, POST } from '../../src/api/media';
import * as db from '../../src/lib/db';
import {
  GridFSStorageProvider,
  registerStorageProvider,
  resetStorageProviders,
  generateKey,
} from '../../src/lib/storage';
import type { StorageProvider, MediaUploadResult, StorageObject } from '../../src/lib/storage';
import { resetEnvCache, resetConfig, setConfig } from '../../src/lib/config';

const SCAFFOLDED = { basePath: '/blog', adminPath: '/admin/blog', apiPath: '/api/blog' };

// Wraps the real createMedia so every test gets normal behaviour by default;
// individual tests can override a single call with mockRejectedValueOnce /
// mockImplementationOnce without disturbing any other call in the suite.
vi.mock('../../src/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/db')>();
  return { ...actual, createMedia: vi.fn(actual.createMedia) };
});

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

function authedRequest(url: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${API_KEY}`);
  return new Request(url, { ...init, headers });
}

async function jpegFile(name = 'photo.jpg', size = 50): Promise<File> {
  const buffer = await sharp({
    create: { width: size, height: size, channels: 3, background: '#4477aa' },
  })
    .jpeg()
    .toBuffer();
  return new File([buffer], name, { type: 'image/jpeg' });
}

function clearStorageEnv() {
  delete process.env.BLOGPANEL_STORAGE;
  delete process.env.BLOGPANEL_R2_ACCOUNT_ID;
  delete process.env.BLOGPANEL_R2_ACCESS_KEY;
  delete process.env.BLOGPANEL_R2_SECRET_KEY;
  delete process.env.BLOGPANEL_R2_BUCKET;
  delete process.env.BLOGPANEL_R2_PUBLIC_URL;
  resetEnvCache();
}

beforeEach(clearStorageEnv);
afterEach(clearStorageEnv);

describe('DELETE /api/blog/media — targets the provider recorded on the document', () => {
  // Regression coverage for: DELETE used to call getStorageProvider(), which
  // resolves whatever backend is *currently configured* rather than whatever
  // backend actually stored the object. generateKey() produces identically
  // shaped keys on every provider, so asking the wrong one to delete a key
  // does not error — it just finds nothing and returns cleanly, silently
  // orphaning the real object. This is exactly the state a GridFS -> R2
  // storage migration leaves behind for any object uploaded before the
  // switch.
  it('deletes from the provider that actually holds it, not whichever is currently configured', async () => {
    const gridfs = new GridFSStorageProvider();
    const uploaded = await gridfs.upload(Buffer.from('hello gridfs'), 'photo.webp', 'image/webp');

    const media = await db.createMedia({
      filename: 'photo.webp',
      originalName: 'photo.jpg',
      mimeType: 'image/webp',
      size: uploaded.size,
      storageKey: uploaded.key,
      provider: 'gridfs',
      url: uploaded.url,
      alt: '',
      caption: '',
      createdAt: new Date(),
    });

    // Simulate a completed migration: the app is now configured for R2, even
    // though this particular object was written under GridFS.
    process.env.BLOGPANEL_STORAGE = 'r2';
    resetEnvCache();

    const request = authedRequest(
      `http://localhost/api/blog/media?id=${media._id.toString()}`,
      { method: 'DELETE' }
    );
    const response = await DELETE(request);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      success: true,
      data: {
        deleted: true,
        storageDeleted: true,
        storageKey: uploaded.key,
        provider: 'gridfs',
      },
    });

    // The proof that matters: the object is actually gone from the backend
    // that really held it, not just that the DB row disappeared.
    const remaining = await gridfs.list();
    expect(remaining.map((o) => o.key)).not.toContain(uploaded.key);
  });

  it('reports a partial-outcome payload — not a flat success — when storage deletion fails after the DB row is already gone', async () => {
    // A document that claims R2, on an install with no R2 credentials
    // configured at all (the exact "fresh install" scenario this task's
    // other fix targets). Instantiating R2StorageProvider does not throw;
    // the throw happens lazily inside delete(), once it tries to build an S3
    // client and finds no credentials.
    const media = await db.createMedia({
      filename: 'ghost.webp',
      originalName: 'ghost.jpg',
      mimeType: 'image/webp',
      size: 123,
      storageKey: 'media/2020/01/deadbeef-ghost.webp',
      provider: 'r2',
      url: 'https://cdn.example.com/media/2020/01/deadbeef-ghost.webp',
      alt: '',
      caption: '',
      createdAt: new Date(),
    });

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const request = authedRequest(
      `http://localhost/api/blog/media?id=${media._id.toString()}`,
      { method: 'DELETE' }
    );
    const response = await DELETE(request);

    // The DB row genuinely was deleted — that half of the operation did
    // succeed — so this stays HTTP 200 rather than turning a completed DB
    // delete into a false 500. But the object is still sitting in R2,
    // unreferenced by any row and invisible to every UI path that could
    // otherwise clean it up — a flat `{ deleted: true }` would tell the
    // caller the opposite of what actually happened. The payload must say so
    // itself, not just the server log.
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toEqual({
      deleted: true,
      storageDeleted: false,
      storageKey: media.storageKey,
      provider: 'r2',
      warning: expect.stringContaining('could not be deleted'),
    });

    const loggedCall = errorSpy.mock.calls.find(([message]) =>
      typeof message === 'string' && message.includes('Failed to delete stored object')
    );
    expect(loggedCall).toBeDefined();
    expect(loggedCall![0]).toContain('provider=r2');
    expect(loggedCall![0]).toContain(media.storageKey);

    errorSpy.mockRestore();
  });

  it('names the provider actually attempted — not "unknown" — when a fallback-resolved provider fails', async () => {
    // No `provider` recorded (a document that predates the field), so DELETE
    // falls back to getStorageProvider(). Force that fallback to resolve to
    // R2 with no credentials configured, so the delete call itself fails —
    // proving the log/payload name the provider that was actually resolved
    // and attempted, not a literal "unknown" derived from the missing field.
    const media = await db.createMedia({
      filename: 'legacy-ghost.webp',
      originalName: 'legacy-ghost.jpg',
      mimeType: 'image/webp',
      size: 77,
      storageKey: 'media/2020/01/deadbeef-legacy-ghost.webp',
      // @ts-expect-error simulating a document that predates the `provider` field
      provider: undefined,
      url: 'https://cdn.example.com/media/2020/01/deadbeef-legacy-ghost.webp',
      alt: '',
      caption: '',
      createdAt: new Date(),
    });

    process.env.BLOGPANEL_STORAGE = 'r2';
    resetEnvCache();

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const request = authedRequest(
      `http://localhost/api/blog/media?id=${media._id.toString()}`,
      { method: 'DELETE' }
    );
    const response = await DELETE(request);
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.data.storageDeleted).toBe(false);
    expect(body.data.provider).toBe('r2');

    const loggedCall = errorSpy.mock.calls.find(([message]) =>
      typeof message === 'string' && message.includes('Failed to delete stored object')
    );
    expect(loggedCall).toBeDefined();
    expect(loggedCall![0]).toContain('provider=r2');
    expect(loggedCall![0]).not.toContain('provider=unknown');

    errorSpy.mockRestore();
  });

  it('falls back to the currently configured provider when the document predates the provider field', async () => {
    const gridfs = new GridFSStorageProvider();
    const uploaded = await gridfs.upload(Buffer.from('legacy doc'), 'legacy.webp', 'image/webp');

    // Simulate a pre-migration document that somehow still lacks `provider`.
    const media = await db.createMedia({
      filename: 'legacy.webp',
      originalName: 'legacy.jpg',
      mimeType: 'image/webp',
      size: uploaded.size,
      storageKey: uploaded.key,
      // @ts-expect-error simulating a document that predates the `provider` field
      provider: undefined,
      url: uploaded.url,
      alt: '',
      caption: '',
      createdAt: new Date(),
    });

    const request = authedRequest(
      `http://localhost/api/blog/media?id=${media._id.toString()}`,
      { method: 'DELETE' }
    );
    const response = await DELETE(request);
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.data).toEqual({
      deleted: true,
      storageDeleted: true,
      storageKey: uploaded.key,
      provider: 'gridfs',
    });

    const remaining = await gridfs.list();
    expect(remaining.map((o) => o.key)).not.toContain(uploaded.key);
  });
});

describe('POST /api/blog/media — rolls back uploads when createMedia fails', () => {
  // Symmetric with the derivative-failure rollback covered in
  // tests/lib/image.test.ts: if every object uploads successfully but the
  // subsequent DB write throws, the uploaded object(s) are just as orphaned
  // as an unhandled derivative failure would leave them — nothing will ever
  // reference them again once the request returns its 500.
  it('deletes every uploaded object when createMedia throws after a fully successful upload', async () => {
    const gridfs = new GridFSStorageProvider();
    const before = await gridfs.list();

    vi.mocked(db.createMedia).mockRejectedValueOnce(new Error('simulated db failure'));

    const formData = new FormData();
    formData.append('file', await jpegFile());

    const request = authedRequest('http://localhost/api/blog/media', {
      method: 'POST',
      body: formData,
    });
    const response = await POST(request);

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.success).toBe(false);

    // Storage must be left exactly as it was before this request — original
    // plus every derivative rolled back, not just left behind because the DB
    // write (not the upload) is what failed.
    const after = await gridfs.list();
    expect(after.length).toBe(before.length);
  });

  it('still succeeds normally when createMedia does not fail (no false-positive rollback)', async () => {
    const gridfs = new GridFSStorageProvider();
    const before = await gridfs.list();

    const formData = new FormData();
    formData.append('file', await jpegFile());

    const request = authedRequest('http://localhost/api/blog/media', {
      method: 'POST',
      body: formData,
    });
    const response = await POST(request);

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.data.provider).toBe('gridfs');

    // At least the original was uploaded and kept (no rollback fired).
    const after = await gridfs.list();
    expect(after.length).toBeGreaterThan(before.length);
  });
});

/** A third-party backend, end to end through the real route handlers. */
class MemoryStorageProvider implements StorageProvider {
  readonly name: string;
  readonly objects = new Map<string, Buffer>();

  constructor(name: string) {
    this.name = name;
  }

  async upload(file: Buffer, filename: string, contentType: string): Promise<MediaUploadResult> {
    const key = generateKey(filename);
    this.objects.set(key, file);
    return { key, url: `https://cdn.example.test/${key}`, size: file.length, contentType };
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async list(prefix = 'media/'): Promise<StorageObject[]> {
    return [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, body]) => ({ key, size: body.length, lastModified: new Date() }));
  }
}

describe('a registered third-party provider, end to end', () => {
  // The claim the design spec made and 1.0 did not deliver: bring your own
  // backend, have it written to, and — the part that silently breaks if
  // Media.provider cannot record it — have it deleted from.
  afterEach(resetStorageProviders);

  it('uploads through a custom backend and records its name on the media document', async () => {
    const provider = registerStorageProvider(new MemoryStorageProvider('memory-cdn'));
    process.env.BLOGPANEL_STORAGE = 'memory-cdn';
    resetEnvCache();

    const formData = new FormData();
    formData.append('file', await jpegFile());

    const response = await POST(
      authedRequest('http://localhost/api/blog/media', { method: 'POST', body: formData })
    );

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.provider).toBe('memory-cdn');
    // Absolute URLs must survive the pipeline unaltered — url.ts only prefixes
    // root-relative ones, and an off-origin backend returns absolute.
    expect(body.data.url).toBe(`https://cdn.example.test/${body.data.storageKey}`);

    // The bytes are in the custom backend, and nowhere near GridFS.
    expect(provider.objects.has(body.data.storageKey)).toBe(true);
    const gridfs = await new GridFSStorageProvider().list();
    expect(gridfs.map((o) => o.key)).not.toContain(body.data.storageKey);

    // Listing goes through the same backend the upload used.
    expect((await provider.list()).map((o) => o.key)).toContain(body.data.storageKey);
  });

  it('deletes from the custom backend named on the document, even when another is configured', async () => {
    const provider = registerStorageProvider(new MemoryStorageProvider('memory-cdn'));
    const uploaded = await provider.upload(Buffer.from('custom bytes'), 'photo.webp', 'image/webp');

    const media = await db.createMedia({
      filename: 'photo.webp',
      originalName: 'photo.jpg',
      mimeType: 'image/webp',
      size: uploaded.size,
      storageKey: uploaded.key,
      provider: 'memory-cdn',
      url: uploaded.url,
      alt: '',
      caption: '',
      createdAt: new Date(),
    });

    // The install has since moved to GridFS for new uploads. This object did
    // not move with it.
    process.env.BLOGPANEL_STORAGE = 'gridfs';
    resetEnvCache();

    const response = await DELETE(
      authedRequest(`http://localhost/api/blog/media?id=${media._id.toString()}`, {
        method: 'DELETE',
      })
    );

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      deleted: true,
      storageDeleted: true,
      storageKey: uploaded.key,
      provider: 'memory-cdn',
    });

    // The proof: gone from the backend that actually held it.
    expect(provider.objects.has(uploaded.key)).toBe(false);
    expect((await provider.list()).map((o) => o.key)).not.toContain(uploaded.key);
  });

  it('refuses loudly — and keeps the row — when the recorded provider is not registered', async () => {
    // Without a registry, widening Media.provider to a string would resolve
    // this to the configured default, which finds no such key, reports
    // storageDeleted: true, and strands the object forever. That is the exact
    // GridFS -> R2 bug this release already fixed once.
    const gridfs = new GridFSStorageProvider();
    const decoy = await gridfs.upload(Buffer.from('decoy'), 'decoy.webp', 'image/webp');

    const media = await db.createMedia({
      filename: 'stranded.webp',
      originalName: 'stranded.jpg',
      mimeType: 'image/webp',
      size: 42,
      // Same shape as every other key, so a wrong provider would not error.
      storageKey: decoy.key,
      provider: 'provider-that-was-removed',
      url: 'https://cdn.example.test/media/2026/07/deadbeef-stranded.webp',
      alt: '',
      caption: '',
      createdAt: new Date(),
    });

    process.env.BLOGPANEL_STORAGE = 'gridfs';
    resetEnvCache();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await DELETE(
      authedRequest(`http://localhost/api/blog/media?id=${media._id.toString()}`, {
        method: 'DELETE',
      })
    );

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('STORAGE_PROVIDER_NOT_REGISTERED');
    expect(body.error.message).toContain('provider-that-was-removed');
    expect(body.error.message).toContain('registerStorageProvider');
    expect(errorSpy).toHaveBeenCalled();

    // Nothing was deleted from the default backend on the way past.
    expect((await gridfs.list()).map((o) => o.key)).toContain(decoy.key);

    // And the row survives, so this is recoverable: register the provider and
    // retry. Resolving after the delete would have destroyed the only record
    // of which backend held the object and under what key.
    const stillThere = await db.getMediaById(media._id.toString());
    expect(stillThere).not.toBeNull();
    expect(stillThere!.storageKey).toBe(decoy.key);

    errorSpy.mockRestore();
    await gridfs.delete(decoy.key);
  });

  it('blames BLOGPANEL_STORAGE, not the document, when a legacy row has no provider field', async () => {
    // On this path the document predates `provider`, so the throw originates
    // in getStorageProvider() reading BLOGPANEL_STORAGE. Logging "the document
    // records it" would send an operator looking for a field that is not there.
    const media = await db.createMedia({
      filename: 'legacy.webp',
      originalName: 'legacy.jpg',
      mimeType: 'image/webp',
      size: 55,
      storageKey: 'media/2020/01/deadbeef-legacy.webp',
      // @ts-expect-error simulating a document that predates the `provider` field
      provider: undefined,
      url: 'https://cdn.example.test/media/2020/01/deadbeef-legacy.webp',
      alt: '',
      caption: '',
      createdAt: new Date(),
    });

    process.env.BLOGPANEL_STORAGE = 'never-registered';
    resetEnvCache();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await DELETE(
      authedRequest(`http://localhost/api/blog/media?id=${media._id.toString()}`, {
        method: 'DELETE',
      })
    );

    expect(response.status).toBe(500);
    expect((await response.json()).error.code).toBe('STORAGE_PROVIDER_NOT_REGISTERED');

    const logged = errorSpy.mock.calls.find(
      ([message]) => typeof message === 'string' && message.includes('DELETE /media refused')
    );
    expect(logged).toBeDefined();
    expect(logged![0]).toContain('BLOGPANEL_STORAGE');
    expect(logged![0]).toContain('predates the provider field');
    expect(logged![0]).not.toContain('records provider=');

    errorSpy.mockRestore();
  });

  it('refuses the upload when BLOGPANEL_STORAGE names an unregistered provider', async () => {
    process.env.BLOGPANEL_STORAGE = 'never-registered';
    resetEnvCache();

    const formData = new FormData();
    formData.append('file', await jpegFile());

    const response = await POST(
      authedRequest('http://localhost/api/blog/media', { method: 'POST', body: formData })
    );

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error.code).toBe('STORAGE_PROVIDER_NOT_REGISTERED');
    expect(body.error.message).toContain('never-registered');
  });
});

describe('POST /api/blog/media — no config installed in this server runtime', () => {
  // finding 6: the route used to detect this case by
  // `error.message.startsWith('Next BlogPanel:')`. Matched on the
  // ConfigNotInstalledError class now, end to end through the route handler,
  // so this test would still pass even if the message wording changed.
  afterEach(() => {
    resetConfig();
    setConfig(SCAFFOLDED);
  });

  it('passes the CONFIG_NOT_INSTALLED error code and message through to the client', async () => {
    resetConfig();

    const formData = new FormData();
    formData.append('file', await jpegFile());

    const request = authedRequest('http://localhost/api/blog/media', {
      method: 'POST',
      body: formData,
    });
    const response = await POST(request);

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toEqual({
      success: false,
      error: {
        code: 'CONFIG_NOT_INSTALLED',
        message: expect.stringContaining('no configuration has been installed'),
      },
    });
  });
});
