import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import sharp from 'sharp';
import { DELETE, POST } from '../../src/api/media';
import * as db from '../../src/lib/db';
import { GridFSStorageProvider } from '../../src/lib/storage';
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
