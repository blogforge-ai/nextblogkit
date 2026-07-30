import { z } from 'zod';
import type { ObjectId } from 'mongodb';
import type { Role, Action } from './permissions';
import { MIN_PASSWORD_LENGTH } from './passwords';

// ============================================================
// Page variants (1.4.0) — the closed sets the admin picker offers.
// ============================================================

export const LISTING_VARIANTS = [
  'grid', 'list', 'magazine', 'minimal', 'masonry',
  'split', 'newspaper', 'mosaic', 'timeline',
] as const;
export const POST_VARIANTS = ['classic', 'centered', 'split-header', 'minimal'] as const;
export type ListingVariant = (typeof LISTING_VARIANTS)[number];
export type PostVariant = (typeof POST_VARIANTS)[number];

/**
 * A stored variant the enum doesn't know (hand-edited DB, a future version's
 * value read by an old install) renders the default rather than crashing the
 * page. `undefined` is the normal "not configured" state and coerces silently;
 * anything else present-but-unknown is reported once per call.
 */
export function coerceListingVariant(value: unknown): ListingVariant {
  if ((LISTING_VARIANTS as readonly string[]).includes(value as string)) return value as ListingVariant;
  if (value !== undefined) {
    console.warn(`[blogpanel] Unknown listing variant ${JSON.stringify(value)} — rendering 'grid'.`);
  }
  return 'grid';
}

export function coercePostVariant(value: unknown): PostVariant {
  if ((POST_VARIANTS as readonly string[]).includes(value as string)) return value as PostVariant;
  if (value !== undefined) {
    console.warn(`[blogpanel] Unknown post variant ${JSON.stringify(value)} — rendering 'classic'.`);
  }
  return 'classic';
}

/**
 * A URL that points at an image this install stores.
 *
 * Not `z.string().url()`: GridFS is the default backend and it returns
 * root-relative URLs (`/api/blog/media/file/…`), which `.url()` rejects. With
 * the strict validator, an image uploaded through the media library could not
 * be attached as a cover image, an `ogImage`, or an avatar on a default
 * install — only R2 URLs got through. Both shapes are accepted here and the
 * consumers that require an absolute URL (Open Graph, JSON-LD, RSS) prefix
 * `BLOGPANEL_SITE_URL` at the point of use.
 *
 * Deliberately narrower than `isAbsoluteUrl()` from `./url`, which is right
 * for its own job (recognising a value that is *already* resolvable, whatever
 * its scheme, so it can be passed through untouched) but wrong for this one:
 * this schema validates a value a user is submitting to be *stored* as a
 * cover image, `ogImage`, or avatar and later rendered into `<img src>`,
 * `og:image`, and JSON-LD. `isAbsoluteUrl()` also treats protocol-relative
 * `//host/path` as already-absolute, and any `scheme:` — including
 * `javascript:` and `data:`, which `z.string().url()` accepted before this
 * release too, via `new URL()` — as acceptable. Accepting `//evil.example.com/x`
 * here would let an off-origin image be set as `og:image` or a post's cover
 * image with no scheme ever pinned down: the browser or crawler fills in
 * whichever scheme the current page happens to be on. So this schema
 * allowlists `http:`/`https:` plus a genuinely root-relative path — a single
 * leading `/`, not `//` — instead.
 */
const mediaUrlSchema = z
  .string()
  .min(1)
  .refine(
    (value) => /^https?:\/\//i.test(value) || (value.startsWith('/') && !value.startsWith('//')),
    {
      message: 'must be an http:// or https:// URL, or a root-relative path beginning with a single "/"',
    }
  );

// ============================================================
// Block Editor Types
// ============================================================

export const BlockTypeSchema = z.enum([
  'paragraph',
  'heading',
  'image',
  'codeBlock',
  'blockquote',
  'bulletList',
  'orderedList',
  'taskList',
  'table',
  'embed',
  'horizontalRule',
  'callout',
  'tableOfContents',
  'faq',
  'howTo',
  'html',
]);

export type BlockType = z.infer<typeof BlockTypeSchema>;

export interface BlockContent {
  type: string;
  attrs?: Record<string, unknown>;
  content?: BlockContent[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

// ============================================================
// Media
// ============================================================

export interface MediaReference {
  /**
   * Optional: `_id` links back to a `nbk_media` document uploaded through this
   * install's own media library. A `coverImage` set from any other content
   * pipeline — a CMS import, a script writing straight to the API — has a URL
   * but no such `_id`, and requiring one made those posts impossible to create
   * at all. Widened in 1.0.2; every consumer here already reads `url` and
   * treats `_id` as incidental, so this is additive.
   */
  _id?: string;
  url: string;
  alt?: string;
  caption?: string;
  width?: number;
  height?: number;
}

export const MediaSchema = z.object({
  filename: z.string(),
  originalName: z.string(),
  mimeType: z.string(),
  size: z.number(),
  width: z.number().optional(),
  height: z.number().optional(),
  storageKey: z.string(),
  // Widened from z.enum(['gridfs','r2']) so a registered custom backend can
  // record itself here. Purely additive: 'gridfs' and 'r2' still validate,
  // and no stored document changes shape, so there is nothing to migrate.
  // Non-empty is still enforced — an empty provider is unresolvable, and
  // DELETE would have to fall back to the configured backend to act on it.
  provider: z.string().min(1),
  url: mediaUrlSchema,
  alt: z.string().optional(),
  caption: z.string().optional(),
  createdAt: z.date(),
});

export interface Media {
  _id: ObjectId;
  filename: string;
  originalName: string;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
  storageKey: string;
  /**
   * Name of the backend that actually holds this object — `'gridfs'`, `'r2'`,
   * or any name passed to `registerStorageProvider()`. Read back by DELETE to
   * route the removal to the right backend rather than to whichever one is
   * configured today. A `string`, not a union of the built-ins: a third-party
   * backend that cannot be recorded here cannot have its objects deleted.
   */
  provider: string;
  url: string;
  alt?: string;
  caption?: string;
  createdAt: Date;
}

// ============================================================
// Author
// ============================================================

export const AuthorSchema = z.object({
  name: z.string().min(1),
  avatar: mediaUrlSchema.optional(),
  bio: z.string().optional(),
  url: z.string().url().optional(),
});

export interface Author {
  name: string;
  avatar?: string;
  bio?: string;
  url?: string;
}

// ============================================================
// SEO
// ============================================================

export const PostSEOSchema = z.object({
  metaTitle: z.string().optional(),
  metaDescription: z.string().optional(),
  canonicalUrl: z.string().url().optional(),
  ogImage: mediaUrlSchema.optional(),
  ogType: z.string().default('article'),
  noIndex: z.boolean().default(false),
  structuredData: z.record(z.unknown()).optional(),
  focusKeyword: z.string().optional(),
});

export interface PostSEO {
  metaTitle?: string;
  metaDescription?: string;
  canonicalUrl?: string;
  ogImage?: string;
  ogType: string;
  noIndex: boolean;
  structuredData?: Record<string, unknown>;
  focusKeyword?: string;
}

// ============================================================
// Revision
// ============================================================

export interface Revision {
  version: number;
  title: string;
  content: BlockContent[];
  contentHTML: string;
  savedAt: Date;
}

// ============================================================
// Post
// ============================================================

export const PostStatusSchema = z.enum(['draft', 'published', 'scheduled', 'archived']);
export type PostStatus = z.infer<typeof PostStatusSchema>;

/**
 * A post's cover image reference.
 *
 * `_id` is optional: it links back to a `nbk_media` document uploaded through
 * this install's own media picker, but a `coverImage` supplied by any other
 * pipeline (a CMS import, a script writing straight to the API) legitimately
 * has a URL and nothing else. Requiring `_id` meant the only way through was
 * a dummy value — exactly what `PostEditor.tsx` used to send
 * (`{ _id: '', url, alt }`) before this widening. `_id: ''` on an
 * already-stored document still validates: this is a pure widening, nothing
 * that satisfied the old required-string schema stops satisfying this one.
 *
 * A bare URL string is also accepted and coerced to `{ url }`. Most callers
 * that are not this admin panel have exactly a URL and nothing else, and
 * rejecting a bare string buys nothing but an extra `{ url: ... }` wrapping
 * step for every one of them — the same trap `_id` was, one level up.
 * Accepting two input shapes has its own cost (a schema that is not a single
 * flat type), which `.transform()` contains: `parsed.data.coverImage` is
 * always the object form, so nothing downstream ever has to branch on which
 * shape came in.
 */
const coverImageSchema = z
  .union([
    mediaUrlSchema,
    z.object({
      _id: z.string().optional(),
      url: mediaUrlSchema,
      alt: z.string().optional(),
      caption: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
    }),
  ])
  .transform((value) => (typeof value === 'string' ? { url: value } : value));

export const CreatePostSchema = z.object({
  title: z.string().min(1, 'Title is required'),
  slug: z.string().optional(),
  excerpt: z.string().optional(),
  /**
   * The blocks. `z.array(z.any())`, not `z.any()`: the elements are still
   * validated structurally rather than here, but the *container* is not
   * negotiable.
   *
   * `z.any()` accepted `""`, and `PUT {"content": ""}` then destroyed a
   * published post's body — `updatePost`'s `if (input.content)` gate was false
   * for it, so no revision was taken, and the raw value was written anyway.
   * `title` has always had `min(1)`, which is the proof that "this field must
   * not be empty" was already a notion here; `content` and `slug` just never
   * got it. `[]` is still accepted: an empty array is how you clear a body,
   * and on that path `updatePost` takes a revision first.
   *
   * `.optional()` keeps the create path exactly as it was — `z.any()` accepted
   * a missing key, and `createPost` defaults it to `[]`.
   */
  content: z.array(z.any()).optional(),
  contentHTML: z.string().optional(),
  contentText: z.string().optional(),
  coverImage: coverImageSchema.optional(),
  /**
   * Category **slugs**.
   *
   * Still `z.array(z.string())` because a category name is also accepted: the
   * value is resolved to the canonical slug at the write boundary
   * (`createPost`/`updatePost` → `resolveCategorySlugs`), which is the only
   * layer that can see the category collection this schema cannot. A value
   * matching neither a slug nor a name is stored unchanged and reported in the
   * response's `warnings`. See `lib/categories.ts` for the matching rules.
   */
  categories: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  author: AuthorSchema.optional(),
  seo: PostSEOSchema.optional(),
  status: PostStatusSchema.default('draft'),
  publishedAt: z.coerce.date().optional(),
  scheduledAt: z.coerce.date().optional(),
});

/**
 * `slug` is overridden rather than tightened on `CreatePostSchema`, because
 * the two paths genuinely differ.
 *
 * On **create**, an empty slug means "derive one from the title" —
 * `createPost` does `input.slug || generateSlug(input.title)`, the admin panel
 * relies on it (its slug field starts empty and is submitted as `''`), and
 * there is no existing URL to lose.
 *
 * On **update** there is. `z.string().optional()` has no `min`, so
 * `PUT {"slug": ""}` passed validation and blanked the post's permalink,
 * breaking its public URL and every inbound link. Nothing can be derived here
 * either: re-deriving from the title would silently move a live URL.
 */
export const UpdatePostSchema = CreatePostSchema.partial().extend({
  slug: z.string().min(1, 'Slug cannot be empty').optional(),
});

export type CreatePostInput = z.infer<typeof CreatePostSchema>;
export type UpdatePostInput = z.infer<typeof UpdatePostSchema>;

export interface BlogPost {
  _id: ObjectId;
  title: string;
  slug: string;
  excerpt: string;
  content: BlockContent[];
  contentHTML: string;
  contentText: string;
  coverImage?: MediaReference;
  categories: string[];
  tags: string[];
  author: Author;
  seo: PostSEO;
  status: PostStatus;
  publishedAt?: Date;
  scheduledAt?: Date;
  readingTime: number;
  wordCount: number;
  version: number;
  revisions: Revision[];
  createdAt: Date;
  updatedAt: Date;
  /**
   * Token id of the creator, or `'master'`. Absent on pre-1.2.0 posts, and on
   * any post created without a principal (a direct library call outside the
   * API routes). Set only from the acting `Principal` in `createPost` —
   * never from `CreatePostSchema`/`UpdatePostSchema` input, which do not and
   * must not carry this field. See `canEditPost` in `./permissions`.
   */
  ownerId?: string;
}

// ============================================================
// Category
// ============================================================

export const CreateCategorySchema = z.object({
  name: z.string().min(1, 'Category name is required'),
  slug: z.string().optional(),
  description: z.string().optional(),
  seo: z
    .object({
      metaTitle: z.string().optional(),
      metaDescription: z.string().optional(),
    })
    .optional(),
  order: z.number().default(0),
  parentId: z.string().optional(),
});

/** `slug` overridden for the same reason as `UpdatePostSchema` — see the note there. */
export const UpdateCategorySchema = CreateCategorySchema.partial().extend({
  slug: z.string().min(1, 'Slug cannot be empty').optional(),
});

export type CreateCategoryInput = z.infer<typeof CreateCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof UpdateCategorySchema>;

export interface Category {
  _id: ObjectId;
  name: string;
  slug: string;
  description?: string;
  seo?: {
    metaTitle?: string;
    metaDescription?: string;
  };
  order: number;
  parentId?: ObjectId;
  postCount: number;
}

// ============================================================
// Settings
// ============================================================

export const BlogSettingsSchema = z.object({
  postsPerPage: z.number().min(1).max(100).default(10),
  defaultAuthor: AuthorSchema.optional(),
  defaultOgImage: mediaUrlSchema.optional(),
  commentSystem: z.enum(['none', 'giscus', 'disqus']).default('none'),
  commentConfig: z.record(z.unknown()).optional(),
  customCSS: z.string().optional(),
  analytics: z
    .object({
      gaId: z.string().optional(),
      plausibleDomain: z.string().optional(),
    })
    .optional(),
  /** AI-crawler access, keyed by userAgent from KNOWN_AI_CRAWLERS. Absent key = allow. */
  crawlerPolicy: z.record(z.enum(['allow', 'block'])).optional(),
  /** The blockquote summary at the top of llms.txt. Falls back to a generated line. */
  llmsSummary: z.string().max(500).optional(),
  ogBackground: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb hex color').optional(),
  ogAccent: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb hex color').optional(),
  indexNowEnabled: z.boolean().optional(),
  listingVariant: z.enum(LISTING_VARIANTS).optional(),
  postVariant: z.enum(POST_VARIANTS).optional(),
});

export interface BlogSettings {
  _id: string;
  postsPerPage: number;
  defaultAuthor?: Author;
  defaultOgImage?: string;
  commentSystem: 'none' | 'giscus' | 'disqus';
  commentConfig?: Record<string, unknown>;
  customCSS?: string;
  analytics?: {
    gaId?: string;
    plausibleDomain?: string;
  };
  crawlerPolicy?: Record<string, 'allow' | 'block'>;
  llmsSummary?: string;
  ogBackground?: string;
  ogAccent?: string;
  indexNowEnabled?: boolean;
  listingVariant?: ListingVariant;
  postVariant?: PostVariant;
  /** Set by `next-blogpanel migrate`; never accepted from the API. */
  indexNowKey?: string;
}

// ============================================================
// API Tokens
// ============================================================

export const CreateTokenSchema = z.object({
  name: z.string().min(1),
  role: z.enum(['admin', 'editor', 'author']),
});

export interface ApiToken {
  _id: ObjectId;
  name: string;
  tokenHash: string;
  prefix: string;
  lastUsedAt?: Date;
  createdAt: Date;
  /** Absent on tokens created before 1.2.0; treated as 'admin'. See migrate.ts. */
  role?: Role;
}

// ============================================================
// API Response Types
// ============================================================

export interface ApiSuccessResponse<T = unknown> {
  success: true;
  data: T;
  meta?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  /**
   * Present only when the request succeeded but did something the caller
   * probably did not intend — today, category values that matched no category
   * and were therefore stored verbatim. Absent otherwise.
   */
  warnings?: string[];
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
  };
}

export type ApiResponse<T = unknown> = ApiSuccessResponse<T> | ApiErrorResponse;

// ============================================================
// SEO Score Types
// ============================================================

export type SEOCheckStatus = 'pass' | 'warn' | 'fail';
export type SEOOverallScore = 'good' | 'ok' | 'poor';

export interface SEOCheck {
  id: string;
  status: SEOCheckStatus;
  message: string;
}

export interface SEOScore {
  overall: SEOOverallScore;
  checks: SEOCheck[];
}

// ============================================================
// Config Types
// ============================================================

export interface BlogPanelConfig {
  basePath: string;
  adminPath: string;
  apiPath: string;
  postsPerPage: number;
  excerptLength: number;
  codeHighlighter: 'shiki' | 'prism';
  editor: {
    blocks: BlockType[];
    /** Ceiling on the STORED result. Enforced by compression, never by rejection. */
    maxImageSize: number;
    /** Ceiling on the RAW upload. Enforced by rejection, before buffering. */
    maxUploadSize: number;
    imageFormats: string[];
    autosaveInterval: number;
  };
  seo: {
    titleTemplate: string;
    defaultOgImage?: string;
    generateRSS: boolean;
    generateSitemap: boolean;
    structuredData: boolean;
    minContentLength: number;
  };
  auth: {
    strategy: 'api-key' | 'custom' | 'credentials';
    verify?: (request: Request) => Promise<boolean>;
    admins?: string[];
  };
  features: {
    search: boolean;
    relatedPosts: boolean;
    readingProgress: boolean;
    tableOfContents: boolean;
    shareButtons: boolean;
    darkMode: boolean;
    scheduling: boolean;
    revisionHistory: boolean;
    imageOptimization: boolean;
  };
  theme: {
    variables?: Record<string, string>;
    darkMode?: boolean;
    components?: Record<string, React.ComponentType<unknown>>;
  };
  hooks: {
    beforePublish?: (post: BlogPost) => Promise<void>;
    afterPublish?: (post: BlogPost) => Promise<void>;
    beforeDelete?: (post: BlogPost) => Promise<void>;
    onMediaUpload?: (media: Media) => Promise<void>;
  };
}

/*
 * There is deliberately no `audit` group here.
 *
 * Audit retention used to live at `audit.retentionDays`, and it never worked:
 * the only code that reads it is `next-blogpanel migrate`, which runs as its
 * own process and never loads `next-blogpanel.config.ts`, so every real run
 * applied the built-in 90-day default no matter what the file said. An
 * operator following the documented procedure to keep the log forever got a
 * 90-day TTL index and lost the trail ninety days later.
 *
 * Rather than leave a config key that only tests could reach, retention moved
 * to `BLOGPANEL_AUDIT_RETENTION_DAYS` — see `resolveAuditRetentionDays` in
 * ./config.ts for why the environment is the right home for it.
 */

/**
 * What a user's `next-blogpanel.config.ts` is allowed to contain.
 *
 * A plain `Partial<BlogPanelConfig>` only makes the top-level keys optional:
 * it would demand all five `editor` keys from anyone who wanted to change
 * `maxImageSize` alone. The merge in `getConfig()`/`setConfig()` has always
 * been a per-key merge of the nested groups, so the type is what was wrong,
 * not the behaviour.
 */
export type BlogPanelUserConfig = Partial<
  Omit<BlogPanelConfig, 'editor' | 'seo' | 'auth' | 'features' | 'theme' | 'hooks'>
> & {
  editor?: Partial<BlogPanelConfig['editor']>;
  seo?: Partial<BlogPanelConfig['seo']>;
  auth?: Partial<BlogPanelConfig['auth']>;
  features?: Partial<BlogPanelConfig['features']>;
  theme?: Partial<BlogPanelConfig['theme']>;
  hooks?: Partial<BlogPanelConfig['hooks']>;
};

// ============================================================
// Query Types
// ============================================================

export interface PostListQuery {
  page?: number;
  limit?: number;
  category?: string;
  tag?: string;
  status?: PostStatus;
  search?: string;
  sortBy?: 'publishedAt' | 'createdAt' | 'title';
  sortOrder?: 'asc' | 'desc';
}

export interface MediaListQuery {
  page?: number;
  limit?: number;
  mimeType?: string;
}

// ============================================================
// Audit
// ============================================================

/**
 * What an audit entry says happened.
 *
 * A superset of `Action`, and deliberately not equal to it. `Action` is the
 * closed set of things the *permission table* gates; the audit trail has to
 * describe what a request actually did, and those are not the same question.
 * `PUT /posts` succeeds for an `author` through the ownership predicate
 * `canEditPost`, never through `posts:update:any` — an action `GRANTS`
 * refuses every author outright. Recording it as `posts:update:any` put an
 * action against a principal that is denied it, so an admin reading the trail
 * would reasonably conclude the permission matrix had been bypassed. A log
 * that misreports what happened is worse than one that omits it.
 *
 * `posts:update:own` is therefore an audit vocabulary term and NOT an
 * `Action`: adding it to `Action`/`GRANTS` would make it look like a
 * grantable permission and would need a row in every role's grant list, when
 * ownership is decided by `canEditPost` and nothing else.
 */
export type AuditAction = Action | 'posts:update:own';

/**
 * One row of the append-only audit trail (`nbk_audit`). Written by
 * `recordAudit` (`./audit`) from the route handler for every mutation of
 * posts, categories, media, settings and tokens — reads are never logged,
 * and neither is this called from `db.ts`: the acting principal is only in
 * scope at the route, once `requireAuth` has resolved it.
 */
export interface AuditEntry {
  _id: ObjectId;
  at: Date;
  /**
   * Widened for `'user'` (team accounts, 1.3.0) alongside `'master'`/`'token'`.
   * Deliberately still not `Principal` itself — see `toAuditPrincipal` in
   * `./audit` for why the stored shape maps rather than re-exports: a `user`
   * principal's `email` is the login identifier, not the human-readable label
   * this log wants, so the audit `name` is `User.name`, exactly as the
   * `token` arm already stores its own `name` rather than an id-shaped value.
   */
  principal: { kind: 'master' | 'token' | 'user'; id?: string; name?: string; role?: Role };
  action: AuditAction;
  resource: {
    type: 'post' | 'category' | 'media' | 'settings' | 'token' | 'redirect' | 'user';
    id?: string;
    /**
     * The resource's human name at the time of the action — a post title, a
     * category name. Stored redundantly (rather than looked up later from
     * `id`) so the entry stays readable after the resource itself is
     * deleted, which is the case this log most exists to answer: "deleted
     * post 65f2a…" alone tells nobody what was actually deleted.
     */
    label?: string;
  };
  summary: string;
}

export interface AuditListQuery {
  page?: number;
  limit?: number;
  principalId?: string;
  resourceType?: AuditEntry['resource']['type'];
}

// ============================================================
// Redirects
// ============================================================

export interface Redirect {
  _id: ObjectId;
  from: string; // normalized path, unique
  to: string; // normalized path or absolute URL
  statusCode: 301 | 302;
  source: 'slug-change' | 'manual';
  createdBy: string;
  createdAt: Date;
}

export const CreateRedirectSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  statusCode: z.union([z.literal(301), z.literal(302)]).default(301),
});

// ============================================================
// Users (team accounts — 1.3.0)
// ============================================================

/**
 * A team account: email+password login, as distinct from the master key and
 * API tokens in `ApiToken` above. `passwordHash`/`passwordSalt` come from
 * `./passwords` (scrypt) and never leave this file's boundary — every reader
 * outside `./users.ts` gets `PublicUser`.
 */
export interface User {
  _id: ObjectId;
  email: string; // lowercased
  passwordHash: string;
  passwordSalt: string;
  name: string;
  avatar?: string;
  bio?: string;
  url?: string;
  role: Role;
  active: boolean;
  createdAt: Date;
  passwordChangedAt: Date;
  lastLoginAt?: Date;
}

/** What every caller outside `./users.ts` gets back — never the hash or salt. */
export type PublicUser = Omit<User, 'passwordHash' | 'passwordSalt'>;

export const CreateUserSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1),
  role: z.enum(['admin', 'editor', 'author']),
  password: z.string().min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`),
});

/**
 * Deliberately has no `email`: the login identifier is fixed once a team
 * account is created. `updateUser` (`./users.ts`) builds its `$set` from an
 * allowlist of exactly these six fields — never by spreading input — so even
 * a direct library caller sending `{ email: '...' }` cast past this schema
 * cannot reach the stored email. See the comment on `updatePost` in `./db.ts`
 * for the three-round history of what spreading input into `$set` costs.
 */
export const UpdateUserSchema = z.object({
  name: z.string().min(1).optional(),
  avatar: z.string().optional(),
  bio: z.string().optional(),
  url: z.string().optional(),
  role: z.enum(['admin', 'editor', 'author']).optional(),
  active: z.boolean().optional(),
});

export type CreateUserInput = z.infer<typeof CreateUserSchema>;
export type UpdateUserInput = z.infer<typeof UpdateUserSchema>;

// ============================================================
// Sessions (team accounts — 1.3.0)
// ============================================================

/**
 * A server-side session for a team account (`./sessions.ts`). `tokenHash` is
 * the sha256 of the plaintext cookie value — the plaintext itself is never
 * stored, mirroring `ApiToken.tokenHash` above. `userId` is a `User._id` as a
 * string, not an `ObjectId`, matching how `Principal` (`./permissions`)
 * already carries ids elsewhere in this package.
 */
export interface Session {
  _id: ObjectId;
  tokenHash: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
  lastSeenAt: Date;
}
