import { describe, it, expect } from 'vitest';
import { randomBytes } from 'crypto';
import { GET } from '../../src/api/media-file';
import { GridFSStorageProvider } from '../../src/lib/storage';

function paramsFor(key: string) {
  return { params: Promise.resolve({ key: key.split('/') }) };
}

describe('GET /api/blog/media/file/[...key]', () => {
  it('streams back the exact bytes that were uploaded', async () => {
    const provider = new GridFSStorageProvider();
    // Deliberately not "real" image bytes and not text — random binary,
    // including bytes across the full 0-255 range, so a byte-for-byte
    // comparison actually exercises binary-transparency of the stream
    // conversion (a naive text/UTF-8 round trip could hide corruption that
    // a random binary buffer would not).
    const original = randomBytes(64 * 1024); // 64KB, larger than a single chunk
    const uploaded = await provider.upload(original, 'photo.webp', 'image/webp');

    const request = new Request(`http://localhost${uploaded.url}`);
    const response = await GET(request, paramsFor(uploaded.key));

    expect(response.status).toBe(200);

    const bodyBuffer = Buffer.from(await response.arrayBuffer());
    expect(bodyBuffer.length).toBe(original.length);
    expect(bodyBuffer.equals(original)).toBe(true);
  });

  it('sets the correct content type and security headers', async () => {
    const provider = new GridFSStorageProvider();
    const original = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const uploaded = await provider.upload(original, 'evil.svg', 'image/svg+xml');

    const request = new Request(`http://localhost${uploaded.url}`);
    const response = await GET(request, paramsFor(uploaded.key));

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(response.headers.get('Content-Length')).toBe(String(original.length));
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(response.headers.get('Content-Disposition')).toBe('inline');

    // Prove the SVG bytes (and any embedded <script>) are delivered verbatim
    // as opaque bytes under a locked-down CSP/nosniff, rather than being
    // parsed, executed, or otherwise altered by the route.
    const bodyBuffer = Buffer.from(await response.arrayBuffer());
    expect(bodyBuffer.equals(original)).toBe(true);
  });

  it('returns 404 for a key that does not exist, carrying the same security headers as a 200', async () => {
    const request = new Request('http://localhost/api/blog/media/file/media/2020/01/does-not-exist.png');
    const response = await GET(request, paramsFor('media/2020/01/does-not-exist.png'));

    expect(response.status).toBe(404);
    // The 404 body is a fixed literal today, but the security headers must be
    // present regardless — the moment that body becomes attacker-influenced
    // (e.g. echoing the requested key), nosniff/CSP are what keep it inert.
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
  });
});
