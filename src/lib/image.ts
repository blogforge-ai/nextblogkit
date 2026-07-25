import type { StorageProvider, MediaUploadResult } from './storage';
import { getConfig } from './config';

export interface ProcessedImage {
  original: MediaUploadResult;
  width: number;
  height: number;
  format: string;
}

const RESPONSIVE_SIZES = [640, 768, 1024, 1280, 1920];

const QUALITY_STEPS = [85, 75, 65, 55];
const DIMENSION_CAPS: (number | null)[] = [null, 2560, 1920];

export class ImageTooLargeError extends Error {
  constructor(
    public readonly achievedBytes: number,
    public readonly limitBytes: number
  ) {
    super(
      `Could not compress image below ${limitBytes} bytes (best achieved: ${achievedBytes})`
    );
    this.name = 'ImageTooLargeError';
  }
}

/**
 * Encodes to WebP, degrading quality then dimensions until the result fits
 * limitBytes. Returns on the first success, so a normal image costs one encode.
 * Worst case is 12 encodes before ImageTooLargeError.
 */
export async function compressToLimit(file: Buffer, limitBytes: number): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  let best = Number.POSITIVE_INFINITY;

  for (const cap of DIMENSION_CAPS) {
    for (const quality of QUALITY_STEPS) {
      let pipe = sharp(file);
      if (cap !== null) {
        pipe = pipe.resize(cap, null, { withoutEnlargement: true });
      }
      const out = await pipe.webp({ quality }).toBuffer();
      if (out.length <= limitBytes) return out;
      best = Math.min(best, out.length);
    }
  }

  throw new ImageTooLargeError(best, limitBytes);
}

export async function processImage(
  file: Buffer,
  filename: string,
  storage: StorageProvider
): Promise<ProcessedImage> {
  let sharp: typeof import('sharp');
  try {
    sharp = (await import('sharp')).default;
  } catch {
    // sharp not available — upload raw file
    const result = await storage.upload(file, filename, getMimeType(filename));
    return { original: result, width: 0, height: 0, format: getExtension(filename) };
  }

  const image = sharp(file);
  const metadata = await image.metadata();

  const { maxImageSize } = getConfig().editor;
  const webpBuffer = await compressToLimit(file, maxImageSize);
  const webpFilename = filename.replace(/\.[^.]+$/, '.webp');

  const original = await storage.upload(webpBuffer, webpFilename, 'image/webp');

  // Awaited, not fire-and-forget: serverless runtimes may freeze the process
  // once the response is returned, which would silently drop these writes and
  // leave the media library showing broken thumbnails.
  await generateResponsiveSizes(file, webpFilename, storage, metadata.width || 0);

  return {
    original,
    width: metadata.width || 0,
    height: metadata.height || 0,
    format: 'webp',
  };
}

async function generateResponsiveSizes(
  file: Buffer,
  filename: string,
  storage: StorageProvider,
  originalWidth: number
): Promise<void> {
  const sharp = (await import('sharp')).default;

  const sizes = RESPONSIVE_SIZES.filter((s) => s < originalWidth);

  await Promise.all(
    sizes.map(async (width) => {
      const resized = await sharp(file)
        .resize(width)
        .webp({ quality: 80 })
        .toBuffer();

      const sizedFilename = filename.replace('.webp', `-${width}w.webp`);
      await storage.upload(resized, sizedFilename, 'image/webp');
    })
  );

  // Generate thumbnail
  const thumb = await sharp(file)
    .resize(200, 200, { fit: 'cover' })
    .webp({ quality: 70 })
    .toBuffer();

  const thumbFilename = filename.replace('.webp', '-thumb.webp');
  await storage.upload(thumb, thumbFilename, 'image/webp');
}

function getMimeType(filename: string): string {
  const ext = getExtension(filename);
  const mimeTypes: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    avif: 'image/avif',
  };
  return mimeTypes[ext] || 'application/octet-stream';
}

function getExtension(filename: string): string {
  return filename.split('.').pop()?.toLowerCase() || '';
}
