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

/**
 * The contract every storage backend satisfies — public API, implementable
 * from outside the package.
 *
 * `name` is deliberately a free-form string rather than a union of the two
 * built-ins: it is written verbatim to `Media.provider` on every upload and
 * read back to route the delete, so a third backend that cannot state its own
 * name cannot have its objects deleted. See `registerStorageProvider()` for
 * how a name is made resolvable, and docs/storage.md for what an
 * implementation must guarantee.
 */
export interface StorageProvider {
  /**
   * Stable identifier for this backend, persisted to `Media.provider`.
   *
   * Must be stable across deploys — changing it strands every object already
   * recorded under the old name, because `getStorageProviderByName()` will no
   * longer resolve it. `'gridfs'` and `'r2'` are reserved for the built-ins.
   */
  readonly name: string;
  upload(file: Buffer, filename: string, contentType: string): Promise<MediaUploadResult>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<StorageObject[]>;
}

/**
 * Names owned by the built-in providers. Reserved: registering over them
 * would silently redirect deletes for every object already recorded under
 * that name to a different backend.
 */
export const BUILT_IN_PROVIDER_NAMES = ['gridfs', 'r2'] as const;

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

// ============================================================
// Custom provider registry
// ============================================================

/**
 * Where registered third-party providers live.
 *
 * Same `globalThis`-keyed-by-`Symbol.for()` treatment as `setConfig()` in
 * config.ts, and for the same reason rather than by imitation. Next.js
 * instantiates server modules per route entry: a `Map` held in module scope
 * and populated while the bundle for `/api/blog/media` was being evaluated is
 * not guaranteed to be the same `Map` the bundle serving some other route
 * reads, and in a production build with per-route bundling it usually is not.
 *
 * The consequence of getting that wrong is worse here than it is for config.
 * A config that fails to propagate produces a wrong-but-uniform apiPath; a
 * registry that fails to propagate means `getStorageProviderByName('my-cdn')`
 * resolves on the route that happened to register and throws on every other
 * one — a backend that works during upload and fails during delete, depending
 * on which route entry the request landed in. Registration must therefore be
 * process-wide, exactly like the standard Next.js MongoClient singleton, and
 * the symbol is registry-keyed so two bundled copies of this module (or two
 * versions of the package in one tree) still address the same slot.
 */
const REGISTRY_SLOT = Symbol.for('next-blogpanel.storage.registry.v1');

function registry(): Map<string, StorageProvider> {
  const store = globalThis as unknown as Record<symbol, Map<string, StorageProvider> | undefined>;
  let current = store[REGISTRY_SLOT];
  if (!current) {
    current = new Map<string, StorageProvider>();
    store[REGISTRY_SLOT] = current;
  }
  return current;
}

/**
 * Thrown when a provider name cannot be resolved to a backend.
 *
 * A dedicated class rather than a string-matched `Error`, for the same reason
 * as `ConfigNotInstalledError`: `POST`/`DELETE /media` need to tell "this
 * install never registered that provider" apart from any other failure so
 * they can pass the actionable message through instead of flattening it to a
 * generic 500, and an `error.message.startsWith(...)` check silently stops
 * working the moment the wording changes.
 *
 * There is deliberately no fallback to the configured default in its place.
 * `generateKey()` produces identically-shaped keys on every backend, so a
 * default asked to delete a key it does not hold finds nothing and returns
 * cleanly — the object is stranded and nothing reports it. Writing to the
 * wrong backend is the same failure with the bytes going somewhere the stored
 * URL does not point.
 */
export class StorageProviderNotRegisteredError extends Error {
  /** The unresolvable name, for callers that want to report it structurally. */
  readonly providerName: string;
  /** Every name that *is* resolvable in this process, built-ins included. */
  readonly available: string[];

  constructor(providerName: string, available: string[]) {
    super(
      `Next BlogPanel: no storage provider named '${providerName}' is registered in this server runtime.\n` +
        `  Resolvable here: ${available.map((n) => `'${n}'`).join(', ')}.\n` +
        `  This is refused rather than quietly falling back to the configured default, because every backend generates identically-shaped keys: a default asked to delete a key it does not hold finds nothing and returns cleanly, silently stranding the real object.\n` +
        `  Fix: call registerStorageProvider(new MyProvider()) before any request is served — the generated setup module (app/next-blogpanel.setup.ts) is the place, since every scaffolded route imports it. If '${providerName}' is a typo in BLOGPANEL_STORAGE or in a stored Media.provider value, correct that instead.\n` +
        `  See docs/storage.md — "Custom storage providers".`
    );
    this.name = 'StorageProviderNotRegisteredError';
    this.providerName = providerName;
    this.available = available;
  }
}

/**
 * Makes a custom backend resolvable by name for the lifetime of this process.
 *
 * Call it before any request is served. The generated `next-blogpanel.setup`
 * module is the intended home: every scaffolded route imports it, so whichever
 * route entry a request lands on first has already run registration.
 *
 * Calling it more than once with the same name is expected and is a silent
 * last-write-wins overwrite, not an error — each per-route copy of the setup
 * module evaluates its own `new MyProvider()`, so the duplicate registrations
 * are a normal consequence of the bundling, exactly as repeated `setConfig()`
 * calls are.
 *
 * The registered value is an instance, not a factory, and is shared by every
 * concurrent request in the process — it must be safe to use that way.
 */
export function registerStorageProvider(provider: StorageProvider): StorageProvider {
  if (!provider || typeof provider !== 'object') {
    throw new Error(
      'Next BlogPanel: registerStorageProvider() expects a StorageProvider instance.'
    );
  }

  const name = provider.name;
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error(
      'Next BlogPanel: a storage provider must expose a non-empty `name`. That value is written to ' +
        'Media.provider on every upload and read back to route the delete, so a provider without one ' +
        'cannot have its objects deleted.'
    );
  }

  if ((BUILT_IN_PROVIDER_NAMES as readonly string[]).includes(name)) {
    throw new Error(
      `Next BlogPanel: '${name}' is reserved by a built-in storage provider and cannot be registered over. ` +
        `Media documents already record '${name}', so replacing it would redirect their deletes to a backend ` +
        `that does not hold them — which strands the objects silently. Give your provider a distinct name.`
    );
  }

  for (const method of ['upload', 'delete', 'list'] as const) {
    if (typeof provider[method] !== 'function') {
      throw new Error(
        `Next BlogPanel: storage provider '${name}' is missing a \`${method}()\` method. ` +
          `upload(), delete() and list() are all required — see docs/storage.md.`
      );
    }
  }

  registry().set(name, provider);
  return provider;
}

/** Removes a previously registered custom provider. Built-in names are not removable. */
export function unregisterStorageProvider(name: string): boolean {
  return registry().delete(name);
}

/** Every provider name resolvable in this process, built-ins first. */
export function listStorageProviderNames(): string[] {
  return [...BUILT_IN_PROVIDER_NAMES, ...registry().keys()];
}

/** True when `name` resolves to a backend without throwing. */
export function isStorageProviderRegistered(name: string): boolean {
  return (BUILT_IN_PROVIDER_NAMES as readonly string[]).includes(name) || registry().has(name);
}

/** Test-only: drops every registered custom provider. */
export function resetStorageProviders(): void {
  const store = globalThis as unknown as Record<symbol, unknown>;
  delete store[REGISTRY_SLOT];
}

// ============================================================
// Resolution
// ============================================================

/**
 * Resolves the backend new uploads should go to.
 *
 * `BLOGPANEL_STORAGE` forces a specific one by name — including a registered
 * custom provider — and an unresolvable value throws rather than quietly
 * reverting to the automatic choice. Otherwise R2 is selected when all five
 * of its variables are present, and GridFS is the zero-setup default.
 */
export function getStorageProvider(): StorageProvider {
  const env = getEnvConfig();

  const forced = env.BLOGPANEL_STORAGE?.trim();
  if (forced) return getStorageProviderByName(forced);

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
 *
 * The two built-in names always resolve; anything else must have been handed
 * to `registerStorageProvider()` in this process. An unknown name throws
 * `StorageProviderNotRegisteredError` — it never degrades to a default,
 * because that is the exact shape of the silent-stranding bug above.
 */
export function getStorageProviderByName(name: string): StorageProvider {
  if (name === 'gridfs') return new GridFSStorageProvider();
  if (name === 'r2') return new R2StorageProvider();

  const registered = registry().get(name);
  if (registered) return registered;

  throw new StorageProviderNotRegisteredError(name, listStorageProviderNames());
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
