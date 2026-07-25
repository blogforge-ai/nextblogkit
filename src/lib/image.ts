import type { StorageProvider, MediaUploadResult } from './storage';
import { rollbackUploads } from './storage';
import { getConfig } from './config';

export interface ProcessedImage {
  original: MediaUploadResult;
  width: number;
  height: number;
  format: string;
  /**
   * Every storage key this call wrote — the original plus every responsive
   * derivative and the thumbnail. A caller that persists a reference
   * afterward (e.g. createMedia) and then fails must roll all of these back,
   * since none of them would otherwise be reachable through the UI.
   */
  uploadedKeys: string[];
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
    return {
      original: result,
      width: 0,
      height: 0,
      format: getExtension(filename),
      uploadedKeys: [result.key],
    };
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
  //
  // A consequence of awaiting: a derivative failure now surfaces here, after
  // `original` has already landed in storage but before the caller has had a
  // chance to record it anywhere. Left alone, that upload becomes an orphan —
  // it counts against quota, and nothing (not even this module) has a
  // reference to it once the exception unwinds past this function.
  //
  // We choose atomicity over partial success: on any derivative failure, undo
  // the original upload (best-effort) and rethrow, so a failed processImage()
  // call never leaves storage holding an object nothing points to. The
  // alternative — record the DB row before generating derivatives — was
  // rejected because it trades an invisible-but-harmless storage orphan for a
  // *visible*, permanently broken media row (missing responsive sizes/
  // thumbnail), which is worse: it ships silently to the media library and to
  // any post that references it, whereas atomic failure just asks the user to
  // retry the upload.
  let derivativeKeys: string[];
  try {
    derivativeKeys = await generateResponsiveSizes(file, webpFilename, storage, metadata.width || 0);
  } catch (error) {
    await rollbackUploads(storage, [original.key], 'derivative generation failed');
    throw error;
  }

  return {
    original,
    width: metadata.width || 0,
    height: metadata.height || 0,
    format: 'webp',
    uploadedKeys: [original.key, ...derivativeKeys],
  };
}

async function generateResponsiveSizes(
  file: Buffer,
  filename: string,
  storage: StorageProvider,
  originalWidth: number
): Promise<string[]> {
  const sharp = (await import('sharp')).default;

  const sizes = RESPONSIVE_SIZES.filter((s) => s < originalWidth);

  const uploadSize = async (width: number): Promise<MediaUploadResult> => {
    const resized = await sharp(file).resize(width).webp({ quality: 80 }).toBuffer();
    const sizedFilename = filename.replace('.webp', `-${width}w.webp`);
    return storage.upload(resized, sizedFilename, 'image/webp');
  };

  const uploadThumbnail = async (): Promise<MediaUploadResult> => {
    const thumb = await sharp(file)
      .resize(200, 200, { fit: 'cover' })
      .webp({ quality: 70 })
      .toBuffer();
    const thumbFilename = filename.replace('.webp', '-thumb.webp');
    return storage.upload(thumb, thumbFilename, 'image/webp');
  };

  // allSettled (not all) so every derivative attempt runs to completion before
  // we decide pass/fail — otherwise a fast rejection could resolve this
  // function's promise while sibling uploads are still in flight, and any
  // that land afterward would themselves become untracked orphans.
  const results = await Promise.allSettled([...sizes.map(uploadSize), uploadThumbnail()]);

  const failures = results.filter(
    (r): r is PromiseRejectedResult => r.status === 'rejected'
  );

  if (failures.length > 0) {
    const succeeded = results.filter(
      (r): r is PromiseFulfilledResult<MediaUploadResult> => r.status === 'fulfilled'
    );
    // Best-effort: undo whichever derivatives did land before the failure.
    await rollbackUploads(
      storage,
      succeeded.map((r) => r.value.key),
      'derivative generation failed'
    );
    throw failures[0].reason;
  }

  return (results as PromiseFulfilledResult<MediaUploadResult>[]).map((r) => r.value.key);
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
