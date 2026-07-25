# API

Every endpoint below is shown at the default `apiPath` of `/api/blog`. If you scaffolded with `--api-path /api/articles`, substitute that prefix throughout.

## Authentication

Send the key as a Bearer token:

```bash
curl -X POST http://localhost:3000/api/blog/posts \
  -H "Authorization: Bearer $BLOGPANEL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"title":"My Post","status":"published"}'
```

Two kinds of credential are accepted:

- **The master key**, `BLOGPANEL_API_KEY`. Works everywhere.
- **Generated tokens**, created from the admin Settings page. Work everywhere except `/tokens`, which requires the master key. Useful for CI, n8n, and other external integrations, and revocable without rotating the master key.

Generated tokens are issued with an `nbk_` prefix — legacy naming from the package's previous identity, kept so that tokens issued before 1.0 keep validating. Only the SHA-256 hash is stored; the plaintext is shown once at creation and never again.

Missing header returns `401 UNAUTHORIZED`. Wrong credential returns `403 FORBIDDEN`.

### What is public

| Endpoint | Auth |
|---|---|
| `GET /posts` | Public |
| `GET /categories` | Public |
| `GET /sitemap.xml` | Public |
| `GET /rss.xml` | Public |
| `GET /media/file/[...key]` | Public — images referenced from published posts |
| Everything else | Bearer token |

Note that `GET /media` — the media *listing* — requires authentication, unlike the file streaming route.

## Response envelope

Success:

```json
{ "success": true, "data": { }, "meta": { "page": 1, "limit": 10, "total": 42, "totalPages": 5 } }
```

Error:

```json
{ "success": false, "error": { "code": "NOT_FOUND", "message": "Post not found" } }
```

`meta` is present only on list endpoints.

## Posts

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/blog/posts` | List posts |
| GET | `/api/blog/posts?slug=my-post` | One post by slug |
| GET | `/api/blog/posts?id=<id>` | One post by ID |
| POST | `/api/blog/posts` | Create |
| PUT | `/api/blog/posts?id=<id>` | Update |
| DELETE | `/api/blog/posts?id=<id>` | Soft delete |

`DELETE` is a soft delete: it sets `status` to `archived` and returns `{ "deleted": true }`. The document stays in the database and stops appearing in published listings. There is no hard-delete endpoint.

List query parameters: `page` (1), `limit` (10), `category`, `tag`, `status`, `q` or `search`, `sortBy` (`publishedAt` \| `createdAt` \| `title`), `sortOrder` (`asc` \| `desc`, default `desc`).

### Creating a post

```json
{
  "title": "My Blog Post",
  "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "Hello world!" }] }],
  "contentHTML": "<p>Hello world!</p>",
  "excerpt": "A short summary of the post",
  "status": "published",
  "categories": ["tech"],
  "tags": ["nextjs", "blog"],
  "author": { "name": "John Doe", "bio": "Software engineer", "avatar": "https://example.com/avatar.jpg" },
  "seo": { "metaTitle": "My Blog Post | MySite", "metaDescription": "A short summary", "focusKeyword": "blog post" }
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `title` | string | Yes | |
| `slug` | string | No | Generated from the title, made unique |
| `content` | `BlockContent[]` | No | TipTap JSON |
| `contentHTML` | string | No | |
| `contentText` | string | No | Plain text, used for full-text search |
| `excerpt` | string | No | Generated from content if omitted |
| `status` | `draft` \| `published` \| `scheduled` \| `archived` | No | Defaults to `draft` |
| `categories` | string[] | No | Category slugs |
| `tags` | string[] | No | |
| `author` | `{ name, bio?, avatar?, url? }` | No | |
| `seo` | `{ metaTitle?, metaDescription?, canonicalUrl?, ogImage?, ogType?, noIndex?, focusKeyword?, structuredData? }` | No | |
| `coverImage` | `{ _id, url, alt?, caption?, width?, height? }` | No | |
| `publishedAt` | ISO date | No | Set automatically when status becomes `published` |
| `scheduledAt` | ISO date | No | |

`readingTime`, `wordCount`, `version` and `revisions` are maintained by the server.

## Media

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/blog/media` | List media — `page`, `limit` (20), `mimeType`. Requires auth. |
| POST | `/api/blog/media` | Upload, `multipart/form-data` |
| DELETE | `/api/blog/media?id=<id>` | Delete |
| GET | `/api/blog/media/file/<key>` | Stream a GridFS object. Public. |

Upload fields: `file` (required), `alt`, `caption`. Returns `201` with the created media document.

Upload error codes:

| Code | Status | Cause |
|---|---|---|
| `MISSING_FILE` | 400 | No `file` field |
| `INVALID_TYPE` | 400 | MIME type outside jpeg/png/gif/webp/svg+xml/avif |
| `FILE_TOO_LARGE` | 413 | Over `editor.maxUploadSize` (10MB), or an SVG over `editor.maxImageSize` (2MB) |
| `IMAGE_TOO_LARGE` | 422 | Compression could not reach `editor.maxImageSize` |
| `CONFIG_NOT_INSTALLED` | 500 | No config installed in this server runtime — see [configuration.md](configuration.md#getting-the-config-to-the-server) |
| `STORAGE_PROVIDER_NOT_REGISTERED` | 500 | `BLOGPANEL_STORAGE` names a provider this runtime never registered — see [storage.md](storage.md#when-a-name-cannot-be-resolved) |

See [storage.md](storage.md) for what happens between accepting a file and storing it.

### `DELETE /media` response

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

`provider` is the name of the backend that was actually asked — `gridfs`, `r2`, or a [custom one](storage.md#custom-storage-providers).

`storageDeleted: false` means the database row was removed but the file could not be — it is still in storage, unreachable through any UI, and still counted against your quota. A `warning` field is added in that case. The status stays 200 because the database half succeeded. Details in [storage.md](storage.md).

`DELETE` resolves the recorded provider before it removes the row, so a provider named on the document but not registered in this runtime returns `500 STORAGE_PROVIDER_NOT_REGISTERED` with the row left intact — recoverable by registering the provider and retrying.

## Categories

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/blog/categories` | List. Public. |
| GET | `/api/blog/categories?slug=<slug>` | One by slug. Public. |
| POST | `/api/blog/categories` | Create — `{ name, slug?, description?, seo?, order?, parentId? }` |
| PUT | `/api/blog/categories?id=<id>` | Update |
| DELETE | `/api/blog/categories?id=<id>` | Delete |

## Settings

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/blog/settings` | Read. Requires auth — this is also what the admin panel uses to validate a key at login. |
| PUT | `/api/blog/settings` | Update |

Fields: `postsPerPage`, `defaultAuthor`, `defaultOgImage`, `commentSystem` (`none` \| `giscus` \| `disqus`), `commentConfig`, `customCSS`, `analytics.gaId`, `analytics.plausibleDomain`.

## Tokens

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/blog/tokens` | List. Master key only. Hashes are never returned. |
| POST | `/api/blog/tokens` | Create — `{ name }`. Master key only. Returns the plaintext token once. |
| DELETE | `/api/blog/tokens?id=<id>` | Revoke. Master key only. |

## Sitemap and RSS

| Method | Endpoint |
|---|---|
| GET | `/api/blog/sitemap.xml` |
| GET | `/api/blog/rss.xml` |

Both are generated from published posts and categories, both are public, and both use `BLOGPANEL_SITE_URL` and `BLOGPANEL_SITE_NAME`.

## Package exports

```typescript
// Root — config, database helpers, SEO, types
import { defineConfig, setConfig, isConfigInstalled, getConfig, getEnvConfig, getBlogConfig, ConfigNotInstalledError } from 'next-blogpanel';
import { getDb, getCollection, ensureIndexes } from 'next-blogpanel';
import { createPost, updatePost, deletePost, getPostBySlug, getPostById, listPosts } from 'next-blogpanel';
import { createCategory, updateCategory, deleteCategory, listCategories, getCategoryBySlug } from 'next-blogpanel';
import { createMedia, deleteMedia, listMedia, getSettings, updateSettings } from 'next-blogpanel';
import { generateSlug, ensureUniqueSlug, searchPosts } from 'next-blogpanel';
import { processImage, ImageTooLargeError, absoluteUrl, isAbsoluteUrl } from 'next-blogpanel';
import { getStorageProvider, getStorageProviderByName, GridFSStorageProvider, R2StorageProvider } from 'next-blogpanel';
import { registerStorageProvider, unregisterStorageProvider, listStorageProviderNames, isStorageProviderRegistered } from 'next-blogpanel';
import { StorageProviderNotRegisteredError, BUILT_IN_PROVIDER_NAMES, generateKey } from 'next-blogpanel';
import type { StorageProvider, MediaUploadResult, StorageObject, ProcessedImage, BlogPanelUserConfig } from 'next-blogpanel';
import { calculateReadingTime, countWords, extractTextFromHTML, extractTextFromBlocks } from 'next-blogpanel';
import { generateMetaTags, generateStructuredData, generateFAQStructuredData, generateBreadcrumbs } from 'next-blogpanel';
import { calculateSEOScore, generateSitemap, generateRSSFeed } from 'next-blogpanel';
import { renderBlocksToHTML, extractHeadings, extractFAQItems } from 'next-blogpanel';
import type { BlogPost, Category, Media, BlogPanelConfig, ApiResponse, SEOScore } from 'next-blogpanel';

// Server-side subset, for use inside route files and server components
import { getConfig, setConfig, isR2Configured, getDb, listPosts, getPostBySlug, getPostById } from 'next-blogpanel/lib';
import { getStorageProvider, getStorageProviderByName, registerStorageProvider, processImage } from 'next-blogpanel/lib';
import type { StorageProvider } from 'next-blogpanel/lib';
import { listCategories, getCategoryBySlug, generateMetaTags, calculateSEOScore } from 'next-blogpanel/lib';

// Blog components (client)
import { BlogListPage, BlogPostPage, BlogCard, BlogSearch } from 'next-blogpanel/components';
import type { BlogListSlots, BlogPostSlots } from 'next-blogpanel/components';

// Admin panel (client)
import { AdminLayout, Dashboard, PostList, PostEditor } from 'next-blogpanel/admin';
import { MediaLibrary, CategoryManager, SettingsPage, SEOPanel } from 'next-blogpanel/admin';
import { useAdminApi, setApiBase, getApiBase, setBasePath, getBasePath, setAdminPath, getAdminPath } from 'next-blogpanel/admin';

// Editor (client)
import { BlogEditor, type BlogEditorProps } from 'next-blogpanel/editor';
import { SlashCommand, defaultSlashCommands, SUPPORTED_LANGUAGES } from 'next-blogpanel/editor';

// Route handlers — re-export from your route.ts files
export { GET, POST, PUT, DELETE } from 'next-blogpanel/api/posts';
export { GET, POST, DELETE } from 'next-blogpanel/api/media';
export { GET } from 'next-blogpanel/api/media-file';
export { GET, POST, PUT, DELETE } from 'next-blogpanel/api/categories';
export { GET, PUT } from 'next-blogpanel/api/settings';
export { GET, POST, DELETE } from 'next-blogpanel/api/tokens';
export { GET } from 'next-blogpanel/api/sitemap';
export { GET } from 'next-blogpanel/api/rss';

// Styles
import 'next-blogpanel/styles/blog.css';
import 'next-blogpanel/styles/admin.css';
import 'next-blogpanel/styles/editor.css';
import 'next-blogpanel/styles/prose.css';
import 'next-blogpanel/styles/globals.css';
```

## Editor slash commands

Type `/` in the editor to open the command menu.

| Command | Description |
|---|---|
| Heading 2 | Section heading |
| Heading 3 | Subsection heading |
| Heading 4 | Sub-subsection heading |
| Bullet List | Unordered list |
| Numbered List | Ordered list |
| Task List | Checklist with checkboxes |
| Blockquote | Quote block |
| Code Block | Syntax-highlighted code |
| Divider | Horizontal rule |
| Image | Upload from disk |
| Media Library | Pick from uploaded images — appears only when `onBrowseMedia` is passed to `BlogEditor` |
| Table | 3x3 table with a header row |
| Callout | Info callout box |
| FAQ | FAQ section with schema markup |
| Table of Contents | Auto-generated from headings |

`Media Library` is inserted in place of `Image` when available; the admin `PostEditor` wires it up for you.

## Custom image upload

`BlogEditor` takes an `uploadImage` handler. The admin `PostEditor` supplies one that posts to `${apiPath}/media`; supply your own if you use the editor directly:

```tsx
import { BlogEditor } from 'next-blogpanel/editor';

function MyEditor() {
  const handleUpload = async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);

    const res = await fetch('/api/blog/media', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: formData,
    });

    const { data } = await res.json();
    return { url: data.url, alt: file.name };
  };

  return <BlogEditor uploadImage={handleUpload} onChange={(c) => console.log(c)} />;
}
```

Without an `uploadImage` handler, `BlogEditor` falls back to a `blob:` URL and logs a warning. That is a placeholder for local experimentation only — the image never leaves the browser and disappears on reload. It is not what the admin panel does, and it has nothing to do with which storage backend you use.
