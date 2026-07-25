import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { compressToLimit, ImageTooLargeError, processImage } from '../../src/lib/image';
import { getConfig } from '../../src/lib/config';
import { DEFAULT_MAX_IMAGE_SIZE, DEFAULT_MAX_UPLOAD_SIZE } from '../../src/lib/limits';
import { ImageUpload } from '../../src/editor/extensions/image-upload';
import type { StorageProvider, MediaUploadResult } from '../../src/lib/storage';

/** Noise compresses poorly, so this reliably exceeds a small byte ceiling. */
async function noisyJpeg(width: number, height: number): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 2654435761) % 256;
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 100 })
    .toBuffer();
}

describe('compressToLimit', () => {
  it('returns the first encode when the image already fits', async () => {
    const small = await sharp({
      create: { width: 100, height: 100, channels: 3, background: '#4477aa' },
    }).jpeg().toBuffer();

    const out = await compressToLimit(small, 2 * 1024 * 1024);
    expect(out.length).toBeLessThanOrEqual(2 * 1024 * 1024);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(100); // no resize applied on the first pass
  });

  it('compresses a large photo under the 2MB ceiling', async () => {
    const big = await noisyJpeg(4000, 3000);
    expect(big.length).toBeGreaterThan(2 * 1024 * 1024);

    const out = await compressToLimit(big, 2 * 1024 * 1024);
    expect(out.length).toBeLessThanOrEqual(2 * 1024 * 1024);
  }, 60000);

  it('throws ImageTooLargeError when even the floor cannot fit', async () => {
    const big = await noisyJpeg(4000, 3000);
    await expect(compressToLimit(big, 1024)).rejects.toBeInstanceOf(ImageTooLargeError);
  }, 60000);

  it('reports the best achieved size on failure', async () => {
    const big = await noisyJpeg(4000, 3000);
    try {
      await compressToLimit(big, 1024);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ImageTooLargeError);
      expect((err as ImageTooLargeError).achievedBytes).toBeGreaterThan(1024);
      expect((err as ImageTooLargeError).limitBytes).toBe(1024);
    }
  }, 60000);
});

describe('size limit configuration', () => {
  it('separates the stored ceiling from the ingest ceiling', () => {
    const { maxImageSize, maxUploadSize } = getConfig().editor;
    expect(maxImageSize).toBe(DEFAULT_MAX_IMAGE_SIZE);
    expect(maxUploadSize).toBe(DEFAULT_MAX_UPLOAD_SIZE);
    expect(maxUploadSize).toBeGreaterThan(maxImageSize);
  });

  it('gates client-side uploads on the ingest ceiling, not the stored ceiling', () => {
    // Reads the extension's actual resolved default option — not a copy of the
    // number, not the config module. If image-upload.ts is ever repointed at
    // maxImageSize (2MB) instead of maxUploadSize (10MB), this must go red:
    // a 5MB camera photo would then be refused in the browser before it ever
    // reaches the compression ladder built to shrink it.
    const options = (ImageUpload as unknown as { options: { maxSize: number } }).options;
    expect(options.maxSize).toBe(DEFAULT_MAX_UPLOAD_SIZE);
    expect(options.maxSize).not.toBe(DEFAULT_MAX_IMAGE_SIZE);

    const fiveMB = 5 * 1024 * 1024;
    expect(fiveMB).toBeLessThanOrEqual(options.maxSize);
  });
});

describe('processImage — orphaned upload cleanup', () => {
  /**
   * A minimal in-memory StorageProvider whose upload() can be told to fail
   * for specific filenames, so a derivative-generation failure can be
   * simulated deterministically without touching real storage. Tracks every
   * successful upload and every delete call so tests can assert nothing was
   * left behind.
   */
  function fakeStorage(failOn: (filename: string) => boolean) {
    const uploaded = new Map<string, MediaUploadResult>();
    const deleted: string[] = [];
    let counter = 0;

    const provider: StorageProvider = {
      name: 'gridfs',
      async upload(file, filename, contentType) {
        if (failOn(filename)) {
          throw new Error(`simulated upload failure for ${filename}`);
        }
        const key = `mock/${++counter}-${filename}`;
        const result: MediaUploadResult = {
          key,
          url: `http://mock/${key}`,
          size: file.length,
          contentType,
        };
        uploaded.set(key, result);
        return result;
      },
      async delete(key) {
        deleted.push(key);
        uploaded.delete(key);
      },
      async list() {
        return [];
      },
    };

    return { provider, uploaded, deleted };
  }

  // processImage awaits generateResponsiveSizes (Task 8's fix for serverless
  // runtimes freezing post-response work). That means a derivative failure
  // now surfaces *after* the compressed original has already been uploaded
  // but *before* the caller (src/api/media.ts) has recorded anything in
  // MongoDB. Left alone, that upload is an orphan: no DB row references it,
  // it never appears in the media library, and there is no way to reclaim it
  // through the UI even though it counts against the user's storage quota.
  //
  // The chosen fix (see src/lib/image.ts) is atomicity: undo every upload
  // that happened during a failed processImage() call, original included, so
  // a thrown error means storage is exactly as it was before the call.

  it('deletes the already-uploaded original when a derivative fails afterward', async () => {
    // 1200px wide so 640/768/1024 all qualify as responsive sizes (they are
    // each < originalWidth), giving generateResponsiveSizes real work to do.
    const photo = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: '#4477aa' },
    })
      .jpeg()
      .toBuffer();

    const { provider, uploaded, deleted } = fakeStorage((filename) =>
      filename.includes('-640w.webp')
    );

    await expect(processImage(photo, 'photo.jpg', provider)).rejects.toThrow(
      /simulated upload failure for photo-640w\.webp/
    );

    // Nothing survives: original + thumb + the two derivatives that did
    // succeed (768w, 1024w) before the batch was judged a failure.
    expect(uploaded.size).toBe(0);
    expect(deleted.length).toBe(4);
  });

  it('also removes sibling derivatives that succeeded before a later one failed', async () => {
    const photo = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: '#4477aa' },
    })
      .jpeg()
      .toBuffer();

    // Fail only the last-qualifying derivative (1024w) so 640w, 768w and the
    // thumbnail land first and must be cleaned up too, not just the original.
    const { provider, uploaded, deleted } = fakeStorage((filename) =>
      filename.includes('-1024w.webp')
    );

    await expect(processImage(photo, 'photo.jpg', provider)).rejects.toThrow(
      /simulated upload failure for photo-1024w\.webp/
    );

    expect(uploaded.size).toBe(0);
    // original + 640w + 768w + thumb = 4 successful uploads, all rolled back.
    expect(deleted.length).toBe(4);
  });

  it('leaves nothing behind when the original upload itself fails', async () => {
    const photo = await sharp({
      create: { width: 400, height: 300, channels: 3, background: '#4477aa' },
    })
      .jpeg()
      .toBuffer();

    // Fail the original (base .webp) upload before any derivative work starts.
    const { provider, uploaded, deleted } = fakeStorage(
      (filename) => filename === 'photo.webp'
    );

    await expect(processImage(photo, 'photo.jpg', provider)).rejects.toThrow(
      /simulated upload failure for photo\.webp/
    );

    // Nothing was ever uploaded, so there is nothing to clean up.
    expect(uploaded.size).toBe(0);
    expect(deleted.length).toBe(0);
  });
});
