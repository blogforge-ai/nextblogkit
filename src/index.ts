// Next BlogPanel — Main Entry Point

// Config
export {
  defineConfig,
  setConfig,
  isConfigInstalled,
  getConfig,
  getEnvConfig,
  getBlogConfig,
  ConfigNotInstalledError,
} from './lib/config';

// Database
export {
  getDb,
  getCollection,
  ensureIndexes,
  createPost,
  updatePost,
  deletePost,
  getPostBySlug,
  getPostById,
  listPosts,
  createCategory,
  updateCategory,
  deleteCategory,
  listCategories,
  getCategoryBySlug,
  resolvePostCategories,
  createMedia,
  deleteMedia,
  listMedia,
  getSettings,
  updateSettings,
} from './lib/db';

// Storage
//
// The full extension point, not just the built-ins: implement
// `StorageProvider`, hand the instance to `registerStorageProvider()` before
// any request is served, and the name it reports is recorded on every upload
// and read back to route the delete. `getStorageProviderByName()` is exported
// alongside because that resolution is the whole reason registration exists —
// a name that is not resolvable throws `StorageProviderNotRegisteredError`
// rather than silently deleting from, or writing to, the wrong backend.
export {
  R2StorageProvider,
  GridFSStorageProvider,
  getStorageProvider,
  getStorageProviderByName,
  registerStorageProvider,
  unregisterStorageProvider,
  listStorageProviderNames,
  isStorageProviderRegistered,
  StorageProviderNotRegisteredError,
  BUILT_IN_PROVIDER_NAMES,
  generateKey,
} from './lib/storage';
export type { StorageProvider, MediaUploadResult, StorageObject } from './lib/storage';

// Utilities
export { generateSlug, ensureUniqueSlug } from './lib/slug';
export { calculateReadingTime, countWords, extractTextFromHTML, extractTextFromBlocks } from './lib/reading-time';
export { searchPosts } from './lib/search';

// SEO
export {
  generateMetaTags,
  generateStructuredData,
  generateFAQStructuredData,
  generateHowToStructuredData,
  generateBreadcrumbs,
  articleEntityNodes,
} from './lib/seo';
export { calculateSEOScore } from './lib/seo-scorer';
export { generateSitemap } from './lib/sitemap';
export { generateRSSFeed } from './lib/rss';

// Image Processing
export { processImage, ImageTooLargeError } from './lib/image';
export type { ProcessedImage } from './lib/image';

// Audit trail — best-effort, append-only. `recordAudit` never throws;
// `listAudit` reads it back, newest first, filterable by principal and
// resource type.
export { recordAudit, listAudit, toAuditPrincipal } from './lib/audit';

// Permissions — `Role` is `'admin' | 'editor' | 'author'`; `Principal` is what
// `requireAuth` resolves a request to; `can`/`canEditPost` are the same
// predicates every route is gated on. See docs/api.md#roles-and-permissions.
export { can, canEditPost } from './lib/permissions';
export type { Role, Principal, Action } from './lib/permissions';

// URLs
export { absoluteUrl, isAbsoluteUrl } from './lib/url';

// Categories — the `post.categories` slug contract, both directions:
// `resolveCategorySlugs` for writing, `categoryLabel` for display.
export {
  resolveCategorySlugs,
  readCategoryField,
  categoryLabel,
  humanizeSlug,
  normalizeCategoryKey,
  unmatchedCategoryWarning,
  invalidCategoryValuesWarning,
} from './lib/categories';
export type { CategoryRef, ResolvedCategories, CategoryFieldValues } from './lib/categories';

// JSON-LD node builders shared by lib/seo.ts and BlogPostPage/BlogListPage
export { blogNode, organizationNode, personNode, webSiteNode } from './lib/jsonld';
export type { BlogNode, OrganizationNode, PersonNode, WebSiteNode } from './lib/jsonld';

// Editor
export { renderBlocksToHTML, extractHeadings, extractFAQItems } from './editor/renderer';

// Types
export type {
  BlogPost,
  Category,
  Media,
  BlogSettings,
  Author,
  PostSEO,
  PostStatus,
  BlockContent,
  BlockType,
  MediaReference,
  Revision,
  CreatePostInput,
  UpdatePostInput,
  CreateCategoryInput,
  UpdateCategoryInput,
  PostListQuery,
  MediaListQuery,
  BlogPanelConfig,
  BlogPanelUserConfig,
  ApiResponse,
  ApiSuccessResponse,
  ApiErrorResponse,
  SEOScore,
  SEOCheck,
  SEOCheckStatus,
  SEOOverallScore,
  AuditEntry,
  AuditAction,
  AuditListQuery,
} from './lib/types';
