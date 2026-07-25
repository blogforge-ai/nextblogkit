# Storage

Uploaded images have to live somewhere. Next BlogPanel puts them in the MongoDB you already configured, and lets you move them to Cloudflare R2 when that stops being the right answer.

## MongoDB GridFS — the default

Nothing to set up. If `BLOGPANEL_MONGODB_URI` works, image uploads work. Files are written to a GridFS bucket named `media` in the same database as your posts, and served back from `${apiPath}/media/file/[...key]` — `/api/blog/media/file/...` with the default paths.

The honest trade-offs:

- **No CDN.** Bytes are served by your Next.js server, from your origin, on every request that misses a cache. Responses carry `Cache-Control: public, max-age=31536000, immutable`, so browsers and any CDN you put in front of your app will hold onto them, but the package does not provide one.
- **It shares your database quota.** On an Atlas free cluster that is 512MB total, images and posts together.
- **It works out of the box.** No bucket, no keys, no second dashboard, no second bill.

### How much fits in 512MB

Less than the 2MB cap on the original suggests, because the original is not the only thing stored.

Every upload writes **up to seven objects**: the compressed WebP original, one responsive width for each of 640, 768, 1024, 1280 and 1920 that is narrower than the source, and a 200x200 thumbnail. A 2560px-wide source gets all seven; a 1600px source gets six (640, 768, 1024 and 1280 are all narrower than 1600 — 1920 is not — plus the thumbnail and the original); a 500px source gets two. The responsive widths together cover roughly as many pixels as the original does, so in bytes they add about as much again — sometimes more, because small images cost more bytes per pixel.

A worked example, for a typical 2000px blog photo:

| Object | Rough size |
|---|---|
| WebP original | 200KB |
| 1280w, 1024w, 768w, 640w | 140 + 95 + 60 + 45KB |
| 200x200 thumbnail | 10KB |
| **Total per image** | **~550KB** |

So budget **500-800KB per uploaded image**, not 150-250KB. On the Atlas free tier that is **several hundred images** in 512MB — the earlier "roughly two thousand" figure in this file counted the original only and was wrong by a factor of three. Upload images that sit near the 2MB cap and the number falls further, to something closer to a hundred.

**And derivatives are never reclaimed.** `createMedia` records only the original's storage key, and `DELETE` removes only that key. The six derivative objects are written under their own independently generated UUID keys that nothing persists, so after the media row is deleted there is no record anywhere of what they were called: they cannot be listed against a post, cannot be deleted through the API, and cannot be found by hand except by scanning the bucket for keys with a `-640w`/`-thumb` suffix. Deleting a media item therefore frees roughly a third of what that image actually occupies, and the rest stays until you drop the GridFS bucket or clean it out yourself. Fixing this needs the media schema to record every derivative key and is tracked as a follow-up, not shipped in 1.0.

Because GridFS objects are served from your own origin rather than a separate host, an uploaded SVG carrying a `<script>` would otherwise be same-origin stored XSS. The streaming route sends `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox` on every response, including 404s. That route is deliberately unauthenticated — images are public assets referenced from published posts. Every other media operation stays behind the API key.

## Cloudflare R2 — the scale-up

Set all five variables and R2 becomes the backend on the next upload:

```env
BLOGPANEL_R2_ACCOUNT_ID=your-account-id
BLOGPANEL_R2_ACCESS_KEY=your-access-key
BLOGPANEL_R2_SECRET_KEY=your-secret-key
BLOGPANEL_R2_BUCKET=blog-media
BLOGPANEL_R2_PUBLIC_URL=https://media.yourdomain.com
```

All five, or none. The check is for non-empty values, not valid ones — which means the placeholder lines in the generated `.env.local.example` are enough to select R2 and send every upload at credentials that do not exist. **Delete or comment those five lines out unless you have a real bucket.**

Objects are stored under `media/YYYY/MM/<uuid>-<filename>` and served from `BLOGPANEL_R2_PUBLIC_URL`, so they leave your origin entirely and get Cloudflare's CDN for free.

## Forcing a backend

`BLOGPANEL_STORAGE` overrides the automatic choice:

```env
BLOGPANEL_STORAGE=gridfs   # stay on MongoDB even with R2 configured
BLOGPANEL_STORAGE=r2       # use R2; fails loudly if it is not fully configured
```

Useful for keeping a staging deployment off the production bucket, or for testing a migration before committing to it.

## Switching backends later

Changing the backend affects new uploads only. Existing files stay where they are, and stay reachable — each media document records the `provider` it was written under, and deletes are dispatched to that provider rather than to whatever is configured today. A GridFS-era image is still deleted from GridFS after you move to R2.

Moving the old files across is a separate job that the package does not do for you.

## Free tiers, if you are comparing

| Option | Free tier | Setup | Trade-off |
|---|---|---|---|
| **MongoDB GridFS** (default) | Shares your Atlas 512MB | None | No CDN; served by your server |
| **Cloudflare R2** | 10GB, 10M reads/mo, no egress fees | 5 env vars + bucket | Best at scale; recommended upgrade |
| Vercel Blob | ~1GB | Zero on Vercel | Ties the free path to one host |
| Supabase Storage | 1GB | Project + keys | Another dashboard |
| Backblaze B2 | 10GB | Bucket + keys | Needs a CDN in front to be cheap |
| ImageKit | 20GB bandwidth/mo | Account | Transforms included; another vendor |
| UploadThing | 2GB | Account | Simplest API of the third parties |

Only the first two are implemented. The rest are listed because "which of these should I use?" is a fair question, and the answer for most blogs is that the default is fine until it isn't, and then it's R2.

## The two size limits

They are not the same knob, and they work in opposite directions.

**`editor.maxUploadSize` — 10MB — is a gate.** It is the largest file the upload endpoint will accept. Bigger files get `413 FILE_TOO_LARGE` before the bytes are buffered.

**`editor.maxImageSize` — 2MB — is a target.** It is the largest file that will ever be stored. Images above it are compressed down to fit, not refused.

### The compression ladder

Every accepted raster image is re-encoded to WebP and stepped through quality levels, then width caps, stopping at the first result that fits under `maxImageSize`:

| Step | Width cap | WebP quality |
|---|---|---|
| 1-4 | none | 85, 75, 65, 55 |
| 5-8 | 2560px | 85, 75, 65, 55 |
| 9-12 | 1920px | 85, 75, 65, 55 |

A normal image costs one encode, because step 1 usually already fits. Worst case is twelve.

```
upload 5.2MB JPEG
  → webp q85     2.9MB  ✗
  → webp q75     1.8MB  ✓  stored

upload 12MB JPEG
  → rejected: over 10MB ingest limit
```

If all twelve steps overshoot, the upload fails with `422 IMAGE_TOO_LARGE` and a message naming the best size achieved. In practice that takes a pathological image — enormous dimensions with high-entropy detail everywhere.

### Exceptions

- **SVG bypasses the ladder.** sharp cannot meaningfully shrink vector markup, so an SVG over `maxImageSize` is rejected with `413` rather than compressed. Under the limit it is stored as-is.
- **If sharp is unavailable**, the file is uploaded raw with no conversion, no ladder, and no derivatives.
- **Accepted MIME types**: `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/svg+xml`, `image/avif`. Anything else gets `400 INVALID_TYPE`.

### Derivatives

Alongside the compressed original, each upload produces responsive WebP widths (640, 768, 1024, 1280, 1920 — only those narrower than the source) and a 200x200 thumbnail. These are generated before the database row is written, and every one of them is awaited rather than left to finish in the background, because serverless runtimes can freeze the process the moment a response is returned.

Uploads are atomic. If a derivative fails, the original is deleted again and the whole upload errors. If the database write fails after every object landed, all of them are deleted. A failed upload never leaves objects in storage that nothing references.

A *successful* upload does, though — permanently. Each derivative gets its own `generateKey()` UUID, and only the original's key is written to the media document, so from the moment the upload completes nothing in the database knows the derivative keys. They are unreachable and unreclaimable; see [How much fits in 512MB](#how-much-fits-in-512mb) for what that costs you.

## Deleting media

`DELETE ${apiPath}/media?id=<id>` removes the database row first, then asks the provider that actually holds the object to delete it. The response reports both halves:

```json
{
  "success": true,
  "data": {
    "deleted": true,
    "storageDeleted": true,
    "storageKey": "media/2026/07/a1b2c3d4-photo.webp",
    "provider": "gridfs"
  }
}
```

| Field | Meaning |
|---|---|
| `deleted` | The database record is gone. Always `true` on a 200. |
| `storageDeleted` | Whether the stored file was also removed. |
| `storageKey` | The key that was targeted. |
| `provider` | `gridfs` or `r2` — the provider that was actually asked. |
| `warning` | Present only when `storageDeleted` is `false`. |

**`storageDeleted: false` means the file is stranded.** The row is gone, so the item will never appear in the media library again and nothing in the UI can reach it — but the bytes are still in storage, still counting against your quota. The response stays HTTP 200 because the database half genuinely succeeded, and carries a `warning` string plus the `storageKey` so you can clean it up by hand. The server logs the provider, the key and the underlying error at the same time.

Only the original is deleted. The responsive derivatives and the thumbnail are not tracked individually, so nothing can find them to delete them — they are left behind for good, still counting against your quota. This is a known 1.0 limitation, not a transient failure like `storageDeleted: false` above.

## The provider interface

Both backends implement one interface, defined in `src/lib/storage.ts`:

```typescript
interface StorageProvider {
  readonly name: 'gridfs' | 'r2';
  upload(file: Buffer, filename: string, contentType: string): Promise<MediaUploadResult>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<StorageObject[]>;
}

interface MediaUploadResult {
  key: string;
  url: string;
  size: number;
  contentType: string;
}
```

`name` is what makes provider-aware deletes possible. Both providers generate identically-shaped keys, so asking the wrong one to delete a key does not error — it finds nothing and returns cleanly, silently orphaning the object. Recording `name` on every media document is what stops that from happening after a backend switch.

**In 1.0 you cannot register a third provider.** The backend is chosen from environment variables, `Media.provider` is a `'gridfs' | 'r2'` enum, and the `StorageProvider` interface itself is not re-exported from `next-blogpanel` or `next-blogpanel/lib`. The interface is documented here because it is the contract the two built-in providers satisfy and the shape a future extension point would take — not because you can plug into it today.

Both concrete providers *are* exported from both entry points, along with `getStorageProvider()` (which resolves the one your environment selects) and the `MediaUploadResult` and `StorageObject` types, so you can drive the built-in backends directly. Note that `R2StorageProvider` builds its own endpoint from `BLOGPANEL_R2_ACCOUNT_ID` as `https://<account>.r2.cloudflarestorage.com`, so it is a Cloudflare R2 client rather than a general S3 one. If you need a different backend today, the practical route is to put a proxy in front of the upload route rather than to swap the provider.
