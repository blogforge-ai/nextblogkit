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
  createMedia,
  deleteMedia,
  listMedia,
  getSettings,
  updateSettings,
} from './lib/db';

// Storage
// Both concrete providers are exported, not just R2: GridFS is the default
// backend, so exporting only R2 left the one provider most installs actually
// use unconstructible from outside the package. `StorageProvider` itself is
// still deliberately unexported — registering a third backend needs
// `Media.provider` widened beyond 'gridfs' | 'r2' and is tracked separately.
export { R2StorageProvider, GridFSStorageProvider, getStorageProvider } from './lib/storage';
export type { MediaUploadResult, StorageObject } from './lib/storage';

// Utilities
export { generateSlug, ensureUniqueSlug } from './lib/slug';
export { calculateReadingTime, countWords, extractTextFromHTML, extractTextFromBlocks } from './lib/reading-time';
export { searchPosts } from './lib/search';

// SEO
export { generateMetaTags, generateStructuredData, generateFAQStructuredData, generateBreadcrumbs } from './lib/seo';
export { calculateSEOScore } from './lib/seo-scorer';
export { generateSitemap } from './lib/sitemap';
export { generateRSSFeed } from './lib/rss';

// Image Processing
export { processImage, ImageTooLargeError } from './lib/image';
export type { ProcessedImage } from './lib/image';

// URLs
export { absoluteUrl, isAbsoluteUrl } from './lib/url';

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
} from './lib/types';
