import { createMedia, deleteMedia, listMedia } from '../lib/db';
import { getStorageProvider, getStorageProviderByName, rollbackUploads } from '../lib/storage';
import { processImage, ImageTooLargeError } from '../lib/image';
import { getConfig } from '../lib/config';
import {
  jsonSuccess,
  jsonError,
  requireAuth,
  getSearchParams,
  parseIntParam,
} from './middleware';

export async function GET(request: Request) {
  try {
    const authError = await requireAuth(request);
    if (authError) return authError;

    const params = getSearchParams(request);
    const result = await listMedia({
      page: parseIntParam(params.page, 1),
      limit: parseIntParam(params.limit, 20),
      mimeType: params.mimeType,
    });

    const page = parseIntParam(params.page, 1);
    const limit = parseIntParam(params.limit, 20);

    return jsonSuccess(result.media, {
      page,
      limit,
      total: result.total,
      totalPages: Math.ceil(result.total / limit),
    });
  } catch (error) {
    console.error('[blogpanel] GET /media error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to fetch media', 500);
  }
}

export async function POST(request: Request) {
  try {
    const authError = await requireAuth(request);
    if (authError) return authError;

    const formData = await request.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return jsonError('MISSING_FILE', 'File is required');
    }

    const config = getConfig();
    const { maxUploadSize, maxImageSize } = config.editor;

    if (file.size > maxUploadSize) {
      return jsonError(
        'FILE_TOO_LARGE',
        `File must be under ${Math.round(maxUploadSize / 1024 / 1024)}MB`,
        413
      );
    }

    const allowedTypes = [
      'image/jpeg',
      'image/png',
      'image/gif',
      'image/webp',
      'image/svg+xml',
      'image/avif',
    ];
    if (!allowedTypes.includes(file.type)) {
      return jsonError('INVALID_TYPE', `Allowed types: ${allowedTypes.join(', ')}`);
    }

    // SVG bypasses the compression ladder — sharp cannot usefully shrink it.
    if (file.type === 'image/svg+xml' && file.size > maxImageSize) {
      return jsonError(
        'FILE_TOO_LARGE',
        `SVG must be under ${Math.round(maxImageSize / 1024 / 1024)}MB`,
        413
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const storage = getStorageProvider();

    const isImage = file.type.startsWith('image/') && file.type !== 'image/svg+xml';
    let uploadResult;
    let width: number | undefined;
    let height: number | undefined;
    let uploadedKeys: string[];

    if (isImage) {
      try {
        const processed = await processImage(buffer, file.name, storage);
        uploadResult = processed.original;
        width = processed.width;
        height = processed.height;
        uploadedKeys = processed.uploadedKeys;
      } catch (error) {
        if (error instanceof ImageTooLargeError) {
          return jsonError(
            'IMAGE_TOO_LARGE',
            `Could not compress this image below ${Math.round(error.limitBytes / 1024 / 1024)}MB ` +
              `(best achieved ${Math.round(error.achievedBytes / 1024)}KB). Try a smaller image.`,
            422
          );
        }
        throw error;
      }
    } else {
      uploadResult = await storage.upload(buffer, file.name, file.type);
      uploadedKeys = [uploadResult.key];
    }

    let media;
    try {
      media = await createMedia({
        filename: uploadResult.key.split('/').pop() || file.name,
        originalName: file.name,
        mimeType: uploadResult.contentType,
        size: uploadResult.size,
        width,
        height,
        storageKey: uploadResult.key,
        provider: storage.name,
        url: uploadResult.url,
        alt: (formData.get('alt') as string) || '',
        caption: (formData.get('caption') as string) || '',
        createdAt: new Date(),
      });
    } catch (error) {
      // Every object above already landed in storage; without this, a failed
      // DB write leaves them orphaned exactly like an unhandled derivative
      // failure would — nothing will ever reference them again.
      await rollbackUploads(storage, uploadedKeys, 'createMedia failed after upload');
      throw error;
    }

    return jsonSuccess(media, undefined, 201);
  } catch (error) {
    console.error('[blogpanel] POST /media error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to upload media', 500);
  }
}

export async function DELETE(request: Request) {
  try {
    const authError = await requireAuth(request);
    if (authError) return authError;

    const params = getSearchParams(request);
    const id = params.id;
    if (!id) return jsonError('MISSING_ID', 'Media ID is required');

    const media = await deleteMedia(id);
    if (!media) return jsonError('NOT_FOUND', 'Media not found', 404);

    // Delete from whichever backend actually holds it — not whichever backend
    // is currently configured. Those can diverge after a storage migration
    // (e.g. GridFS -> R2), and generateKey() produces identically-shaped keys
    // on every provider, so asking the wrong one to delete a key "succeeds"
    // by silently finding nothing. `provider` is absent only on documents
    // that predate the field and somehow escaped migration.
    const storage = media.provider
      ? getStorageProviderByName(media.provider)
      : getStorageProvider();

    await storage.delete(media.storageKey).catch((err) => {
      // The DB row is already gone by this point, so a failure here leaves
      // the object permanently unreachable through the UI — log enough detail
      // (which provider, which key) for an operator to clean it up by hand
      // rather than letting this disappear into a generic message.
      console.error(
        `[blogpanel] Failed to delete stored object (provider=${media.provider ?? 'unknown'}, ` +
          `key=${media.storageKey}):`,
        err
      );
    });

    return jsonSuccess({ deleted: true });
  } catch (error) {
    console.error('[blogpanel] DELETE /media error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to delete media', 500);
  }
}
