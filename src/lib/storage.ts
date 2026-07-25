import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { GridFSBucket } from 'mongodb';
import { getEnvConfig, isR2Configured, requireApiPath } from './config';
import { getDb } from './db';
import { randomUUID } from 'crypto';

export interface MediaUploadResult {
  key: string;
  url: string;
  size: number;
  contentType: string;
}

export interface StorageObject {
  key: string;
  size: number;
  lastModified: Date;
}

export interface StorageProvider {
  readonly name: 'gridfs' | 'r2';
  upload(file: Buffer, filename: string, contentType: string): Promise<MediaUploadResult>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<StorageObject[]>;
}

let clientInstance: S3Client | null = null;

function getS3Client(): S3Client {
  if (clientInstance) return clientInstance;

  if (!isR2Configured()) {
    throw new Error(
      'Cloudflare R2 is not configured. Set BLOGPANEL_R2_ACCOUNT_ID, BLOGPANEL_R2_ACCESS_KEY, BLOGPANEL_R2_SECRET_KEY, BLOGPANEL_R2_BUCKET, and BLOGPANEL_R2_PUBLIC_URL environment variables to enable image uploads.'
    );
  }

  const env = getEnvConfig();
  clientInstance = new S3Client({
    region: 'auto',
    endpoint: `https://${env.BLOGPANEL_R2_ACCOUNT_ID!}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env.BLOGPANEL_R2_ACCESS_KEY!,
      secretAccessKey: env.BLOGPANEL_R2_SECRET_KEY!,
    },
  });

  return clientInstance;
}

export function generateKey(filename: string): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const uuid = randomUUID().split('-')[0];
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase();
  return `media/${year}/${month}/${uuid}-${safeName}`;
}

export class R2StorageProvider implements StorageProvider {
  readonly name = 'r2' as const;

  async upload(
    file: Buffer,
    filename: string,
    contentType: string
  ): Promise<MediaUploadResult> {
    const env = getEnvConfig();
    const client = getS3Client();
    const key = generateKey(filename);

    await client.send(
      new PutObjectCommand({
        Bucket: env.BLOGPANEL_R2_BUCKET,
        Key: key,
        Body: file,
        ContentType: contentType,
      })
    );

    return {
      key,
      url: `${env.BLOGPANEL_R2_PUBLIC_URL}/${key}`,
      size: file.length,
      contentType,
    };
  }

  async delete(key: string): Promise<void> {
    const env = getEnvConfig();
    const client = getS3Client();

    await client.send(
      new DeleteObjectCommand({
        Bucket: env.BLOGPANEL_R2_BUCKET,
        Key: key,
      })
    );
  }

  async list(prefix?: string): Promise<StorageObject[]> {
    const env = getEnvConfig();
    const client = getS3Client();

    const response = await client.send(
      new ListObjectsV2Command({
        Bucket: env.BLOGPANEL_R2_BUCKET,
        Prefix: prefix || 'media/',
      })
    );

    return (response.Contents || []).map((obj) => ({
      key: obj.Key || '',
      size: obj.Size || 0,
      lastModified: obj.LastModified || new Date(),
    }));
  }
}

export const GRIDFS_BUCKET = 'media';

export class GridFSStorageProvider implements StorageProvider {
  readonly name = 'gridfs' as const;

  private async bucket(): Promise<GridFSBucket> {
    const db = await getDb();
    return new GridFSBucket(db, { bucketName: GRIDFS_BUCKET });
  }

  async upload(
    file: Buffer,
    filename: string,
    contentType: string
  ): Promise<MediaUploadResult> {
    // requireApiPath, not getConfig().apiPath: this URL is persisted into the
    // media document and into the body of every post that embeds the image,
    // so a default guessed in place of a config that never reached the server
    // would bake in a route that does not exist — and correcting the config
    // afterwards would not repair a single already-written reference. Fail
    // loudly instead, and fail *before* the bytes are written so a refused
    // upload leaves nothing behind in the bucket.
    const apiPath = requireApiPath('the URL for this GridFS upload');

    const bucket = await this.bucket();
    const key = generateKey(filename);

    await new Promise<void>((resolve, reject) => {
      const stream = bucket.openUploadStream(key, { contentType });
      stream.on('error', reject);
      stream.on('finish', () => resolve());
      stream.end(file);
    });

    return {
      key,
      url: `${apiPath}/media/file/${key}`,
      size: file.length,
      contentType,
    };
  }

  async delete(key: string): Promise<void> {
    const bucket = await this.bucket();
    const files = await bucket.find({ filename: key }).toArray();
    for (const file of files) {
      await bucket.delete(file._id);
    }
  }

  async list(prefix?: string): Promise<StorageObject[]> {
    const bucket = await this.bucket();
    const pattern = new RegExp('^' + (prefix || 'media/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const files = await bucket.find({ filename: { $regex: pattern } }).toArray();

    return files.map((f) => ({
      key: f.filename,
      size: f.length,
      lastModified: f.uploadDate,
    }));
  }
}

export function getStorageProvider(): StorageProvider {
  const env = getEnvConfig();

  if (env.BLOGPANEL_STORAGE === 'gridfs') return new GridFSStorageProvider();
  if (env.BLOGPANEL_STORAGE === 'r2') return new R2StorageProvider();

  return isR2Configured() ? new R2StorageProvider() : new GridFSStorageProvider();
}

/**
 * Resolves the provider a specific object was stored under, by name — not by
 * whatever backend happens to be configured right now.
 *
 * `getStorageProvider()` answers "what should new uploads use today?", which
 * can diverge from "what actually holds this particular object?" once a
 * deployment switches backends (e.g. GridFS -> R2). `generateKey()` produces
 * identically-shaped keys on every provider, so asking the wrong one to
 * delete a key doesn't error — it just finds nothing and returns cleanly,
 * silently orphaning the real object. Callers that know which backend a
 * document was written under (`Media.provider`) must use this instead.
 */
export function getStorageProviderByName(name: 'gridfs' | 'r2'): StorageProvider {
  return name === 'r2' ? new R2StorageProvider() : new GridFSStorageProvider();
}

/**
 * Best-effort cleanup of storage objects after a failure elsewhere in the
 * upload pipeline (a derivative failed after the original landed, or a DB
 * write failed after every object uploaded successfully). Never throws — a
 * failed cleanup is logged with enough detail for manual recovery, never
 * allowed to mask the error that triggered the rollback.
 */
export async function rollbackUploads(
  storage: StorageProvider,
  keys: string[],
  context: string
): Promise<void> {
  await Promise.allSettled(
    keys.map((key) =>
      storage.delete(key).catch((cleanupError) => {
        console.error(
          `[blogpanel] Failed to clean up orphaned upload after ${context} ` +
            `(provider=${storage.name}, key=${key}):`,
          cleanupError
        );
      })
    )
  );
}
