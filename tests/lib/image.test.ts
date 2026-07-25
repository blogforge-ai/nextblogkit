import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { compressToLimit, ImageTooLargeError } from '../../src/lib/image';
import { getConfig } from '../../src/lib/config';
import { DEFAULT_MAX_IMAGE_SIZE, DEFAULT_MAX_UPLOAD_SIZE } from '../../src/lib/limits';
import { ImageUpload } from '../../src/editor/extensions/image-upload';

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
