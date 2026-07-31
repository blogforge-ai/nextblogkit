import { MongoClient, type Db, type Collection, type Document, ObjectId } from 'mongodb';
import { createHash, randomBytes } from 'crypto';
import { getEnvConfig } from './config';
import type {
  BlogPost,
  Category,
  Media,
  BlogSettings,
  ApiToken,
  CreatePostInput,
  UpdatePostInput,
  CreateCategoryInput,
  UpdateCategoryInput,
  PostListQuery,
  MediaListQuery,
} from './types';
import type { Role, Principal } from './permissions';
import { generateSlug, ensureUniqueSlug } from './slug';
import { calculateReadingTime, countWords, extractTextFromBlocks } from './reading-time';
import {
  resolveCategorySlugs,
  readCategoryField,
  describeValue,
  unmatchedCategoryWarning,
  invalidCategoryValuesWarning,
  type CategoryRef,
  type ResolvedCategories,
} from './categories';

let client: MongoClient | null = null;
let db: Db | null = null;

export async function getDb(): Promise<Db> {
  if (db) return db;

  const env = getEnvConfig();
  client = new MongoClient(env.BLOGPANEL_MONGODB_URI);
  await client.connect();
  db = client.db(env.BLOGPANEL_MONGODB_DB || undefined);
  return db;
}

export async function getCollection<T extends Document = Document>(
  name: string
): Promise<Collection<T>> {
  const database = await getDb();
  return database.collection<T>(name);
}

export async function ensureIndexes(): Promise<void> {
  const database = await getDb();

  const posts = database.collection('nbk_posts');
  await posts.createIndex({ slug: 1 }, { unique: true });
  await posts.createIndex({ status: 1, publishedAt: -1 });
  await posts.createIndex({ categories: 1, status: 1 });
  await posts.createIndex({ tags: 1, status: 1 });
  await posts.createIndex({ 'seo.focusKeyword': 1 });
  await posts.createIndex({ contentText: 'text', title: 'text', excerpt: 'text' });

  const categories = database.collection('nbk_categories');
  await categories.createIndex({ slug: 1 }, { unique: true });
  await categories.createIndex({ order: 1 });

  const media = database.collection('nbk_media');
  await media.createIndex({ createdAt: -1 });
  await media.createIndex({ storageKey: 1 }, { unique: true });

  const tokens = database.collection('nbk_api_tokens');
  await tokens.createIndex({ tokenHash: 1 }, { unique: true });
  await tokens.createIndex({ createdAt: -1 });

  const users = database.collection('nbk_users');
  await users.createIndex({ email: 1 }, { unique: true });

  const sessions = database.collection('nbk_sessions');
  await sessions.createIndex({ tokenHash: 1 }, { unique: true });
  await sessions.createIndex({ userId: 1 });

  const redirects = database.collection('nbk_redirects');
  await redirects.createIndex({ from: 1 }, { unique: true });

  // Generated OG cards regenerate lazily on next request (src/api/og-image.ts),
  // so nothing needs to actively clean up `nbk_og_cache` rows a slug rename or
  // post delete orphans — but nothing was deleting them either, so the
  // collection only ever grew. A TTL index bounds it the same way the audit
  // trail is bounded, just with a fixed 30-day window rather than a
  // configurable one: unlike the audit trail (a record of who did what, which
  // an operator may have a compliance reason to keep for years), a cached PNG
  // has no retention requirement, so there is no equivalent to
  // `BLOGPANEL_AUDIT_RETENTION_DAYS` to preserve. Plain `createIndex()` here —
  // not the drop-and-recreate dance `migrate()` does for the audit TTL index
  // — is safe specifically because no `at` index has ever existed on this
  // collection in any deployment; `createIndex()` only throws
  // `IndexOptionsConflict` when redefining `expireAfterSeconds` on an index
  // that already exists, which cannot happen here.
  const ogCache = database.collection('nbk_og_cache');
  await ogCache.createIndex({ at: 1 }, { expireAfterSeconds: 30 * 86400 });
}

// ============================================================
// Posts
// ============================================================

/**
 * Resolves submitted category values to the canonical slugs `post.categories`
 * is defined to hold.
 *
 * Exported because the write path is not the only caller: the API route
 * resolves the same values so it can return the unmatched ones to the client
 * that sent them (a server-side `console.warn` is invisible to whoever is
 * driving the API from another app). `createPost`/`updatePost` resolve again
 * regardless — they are exported from the package root and a sync script or
 * importer calls them without ever passing through the route handlers. The
 * second pass is a no-op by construction: `resolveCategorySlugs` re-matches
 * every canonical slug exactly.
 */
export async function resolvePostCategories(
  values: readonly string[] | null | undefined
): Promise<ResolvedCategories> {
  // Only genuinely empty input skips the read. The old `!values ||
  // values.length === 0` also swallowed `0`, `false` and `''` — a `length` of
  // `undefined` on a non-array is a shape problem, not emptiness, and it has
  // to reach the resolver to be reported instead of quietly becoming `[]`.
  if (values === null || values === undefined) return { categories: [], unmatched: [] };
  if (Array.isArray(values) && values.length === 0) return { categories: [], unmatched: [] };

  const col = await getCollection('nbk_categories');
  const refs = (await col
    .find({}, { projection: { name: 1, slug: 1 } })
    .toArray()) as unknown as CategoryRef[];

  return resolveCategorySlugs(values, refs);
}

async function knownCategoryRefs(): Promise<CategoryRef[]> {
  const col = await getCollection('nbk_categories');
  return (await col
    .find({}, { projection: { name: 1, slug: 1 } })
    .toArray()) as unknown as CategoryRef[];
}

/** Normalises, and reports anything unresolvable on the server console. */
async function normalizeCategoriesForWrite(
  values: readonly string[] | null | undefined,
  context: string
): Promise<string[]> {
  const { categories, unmatched, invalid } = await resolvePostCategories(values);
  // Two distinct reports, because they mean different things to whoever reads
  // the log: an unmatched value *was* stored and links up as soon as the
  // category exists; an invalid one could not be stored at all.
  if (invalid?.length) {
    console.warn(`[blogpanel] ${context}: ${invalidCategoryValuesWarning(invalid)}`);
  }
  if (unmatched.length) {
    console.warn(
      `[blogpanel] ${context}: ${unmatchedCategoryWarning(unmatched, await knownCategoryRefs())}`
    );
  }
  return categories;
}

/**
 * Recomputes `postCount` for every slug given.
 *
 * Best-effort on purpose: `postCount` is a denormalised convenience, and a
 * failure to refresh it must not fail — or roll back — the post write that
 * already succeeded. `next-blogpanel migrate` recomputes every affected count
 * from scratch, so a missed refresh is recoverable.
 *
 * "Must not fail the write" is a hard contract, not a preference, and it is
 * why this takes `unknown` and puts **every** statement inside the try. Every
 * caller runs it *after* the insert, `$set` or delete has committed, and its
 * input is `existing.categories` — a field read from a document this package
 * did not necessarily write. `slugs.filter` sat outside the try, so a legacy
 * document whose `categories` is a string made `hardDeletePost` delete the row
 * and *then* throw `slugs.filter is not a function`: a caller told the
 * operation failed when it had already happened, which is worse than either
 * outcome on its own.
 *
 * `readCategoryField` supplies the reading: a scalar `'engineering'` is one
 * slug — and genuinely is counted by `updateCategoryPostCount`, since
 * `{ categories: 'engineering' }` matches a scalar field as well as an array
 * element — while a number or object is skipped, because no category has a
 * slug that is not a string and there is nothing to recount. Those are not
 * reported here: this runs on every write, the document is not being modified,
 * and `next-blogpanel migrate` already names such documents.
 */
async function refreshCategoryCounts(slugs: unknown): Promise<void> {
  try {
    const unique = Array.from(new Set(readCategoryField(slugs).values.filter(Boolean)));
    if (unique.length === 0) return;

    await Promise.all(unique.map((slug) => updateCategoryPostCount(slug)));
  } catch (error) {
    console.warn('[blogpanel] Failed to refresh category postCount:', error);
  }
}

/**
 * `principal` is the only source `ownerId` is ever read from. `input` is
 * `CreatePostInput` — the type `CreatePostSchema` produces — and that schema
 * has no `ownerId` field at all, deliberately: a client-supplied owner is an
 * impersonation vector (send `{ ownerId: 'someone-else' }` and a post is
 * attributed to another principal, or edit rights over theirs are granted to
 * the sender). Nothing here spreads `input` into the stored document either,
 * so even a value smuggled past validation by a direct, non-HTTP caller (as
 * `as never` in a test would do) has no path into `doc` — every field below
 * is named explicitly.
 *
 * `principal` is optional so existing direct library callers (the CLI seed
 * script, migration/import scripts) keep working unchanged; a post created
 * without one has no `ownerId`, exactly like every pre-1.2.0 post.
 */
export async function createPost(
  input: CreatePostInput,
  defaultAuthor?: BlogPost['author'],
  principal?: Principal
): Promise<BlogPost> {
  const col = await getCollection('nbk_posts');

  const ownerId = principal
    ? principal.kind === 'master'
      ? 'master'
      : principal.id
    : undefined;

  const slug = await ensureUniqueSlug(
    input.slug || generateSlug(input.title),
    col
  );

  const contentText = input.contentText || extractTextFromBlocks(input.content || []);
  const wordCount = countWords(contentText);
  const readingTime = calculateReadingTime(contentText);

  const excerpt =
    input.excerpt || contentText.slice(0, 160).replace(/\s+\S*$/, '') + '...';

  // `categories` holds slugs — updateCategoryPostCount() counts on them and
  // /blog/category/[slug] routes on them — so a submitted category *name* is
  // resolved here rather than stored verbatim. See lib/categories.ts.
  const categories = await normalizeCategoriesForWrite(
    input.categories,
    `createPost("${input.title}")`
  );

  // A post written by a signed-in person carries that person's profile as its
  // byline, snapshotted at creation. Loaded dynamically because src/lib/users.ts
  // imports this module — a static import would be a cycle.
  let userAuthor: BlogPost['author'] | undefined;
  if (principal?.kind === 'user') {
    const { getUserById } = await import('./users');
    const author = await getUserById(principal.id);
    if (author) {
      userAuthor = {
        name: author.name,
        ...(author.avatar ? { avatar: author.avatar } : {}),
        ...(author.bio ? { bio: author.bio } : {}),
        ...(author.url ? { url: author.url } : {}),
      };
    }
  }

  const now = new Date();
  const doc = {
    title: input.title,
    slug,
    excerpt,
    content: input.content || [],
    contentHTML: input.contentHTML || '',
    contentText,
    coverImage: input.coverImage,
    categories,
    tags: input.tags || [],
    author: input.author || userAuthor || defaultAuthor || { name: 'Admin' },
    seo: {
      ogType: 'article',
      noIndex: false,
      ...input.seo,
    },
    status: input.status || 'draft',
    publishedAt: input.status === 'published' ? now : input.publishedAt,
    scheduledAt: input.scheduledAt,
    readingTime,
    wordCount,
    version: 1,
    revisions: [],
    createdAt: now,
    updatedAt: now,
    // Only written when there is an owner to record. `ownerId: undefined`
    // would still put the key in the object literal, and the MongoDB driver
    // serialises an explicit `undefined` value as a stored `null` — which is
    // not the same as the field being genuinely absent, the documented state
    // for a legacy post (see `BlogPost.ownerId`). Conditionally spreading
    // keeps "no principal" and "legacy post" indistinguishable in storage,
    // exactly as intended.
    ...(ownerId !== undefined ? { ownerId } : {}),
  };

  const result = await col.insertOne(doc);
  await refreshCategoryCounts(categories);
  return { _id: result.insertedId, ...doc } as unknown as BlogPost;
}

/**
 * The fields an update writes through untouched, when it mentions them.
 *
 * An explicit list because `updatePost` used to build its `$set` by spreading
 * the whole input — see the comment on `updates` below for what that cost.
 * Every field of `UpdatePostSchema` is either here or has its own handling
 * (`slug`, `content`, `categories`), so nothing a documented update can carry
 * is silently unreachable.
 */
const PASS_THROUGH_UPDATE_FIELDS = [
  'title',
  'excerpt',
  'contentHTML',
  'contentText',
  'coverImage',
  'tags',
  'author',
  'seo',
  'status',
  'publishedAt',
  'scheduledAt',
] as const;

/** Every field an update may mention at all. */
const UPDATABLE_FIELDS: ReadonlySet<string> = new Set<string>([
  ...PASS_THROUGH_UPDATE_FIELDS,
  'slug',
  'content',
  'categories',
]);

export async function updatePost(
  id: string,
  input: UpdatePostInput
): Promise<BlogPost | null> {
  const col = await getCollection('nbk_posts');
  const objectId = new ObjectId(id);
  const existing = await col.findOne({ _id: objectId });
  if (!existing) return null;

  const raw = input as Record<string, unknown>;

  /**
   * Built from fields this function has actually handled — never spread from
   * the input.
   *
   * `{ ...input }` was the root of three rounds of the same defect. Spreading
   * the raw input and *then* conditionally processing some fields means any
   * field whose processing block is skipped still reaches `$set` unprocessed,
   * so every per-field guard was bypassable by making its condition false:
   *
   *  - `if (input.content)` is false for `''`, so `{content: ''}` skipped the
   *    revision snapshot and every derived recompute — and the spread then
   *    wrote the empty string over the post's blocks. The body was destroyed
   *    *and* the revision that would have made it recoverable was never taken.
   *  - `if (input.slug && …)` is false for `''`, so `{slug: ''}` skipped
   *    `ensureUniqueSlug` and blanked the post's public URL.
   *  - `if (input.categories)` was the same shape, fixed in the round before
   *    this one by deleting the key — a per-field patch for a structural
   *    problem, which is why this is now structural.
   *
   * Both were reachable over HTTP: `z.any()` accepts `""` for `content`, and
   * `z.string().optional()` has no `min` for `slug`. Building the other way
   * round — allowlist in, handling per field — makes "written without being
   * handled" unrepresentable rather than merely guarded against.
   */
  const updates: Record<string, unknown> = { updatedAt: new Date() };

  for (const field of PASS_THROUGH_UPDATE_FIELDS) {
    if (raw[field] !== undefined) updates[field] = raw[field];
  }

  // Ignored rather than written, and never silently: a caller who sends
  // `wordCount` or `_id` is owed the news that it did nothing. (`_id` used to
  // reach `$set` and fail the whole update with a MongoDB immutable-field
  // error.) Nothing zod-parsed can land here — the route's schema strips
  // unknown keys — so this only ever speaks to direct library callers.
  const ignored = Object.keys(raw).filter((key) => !UPDATABLE_FIELDS.has(key));
  if (ignored.length) {
    console.warn(
      `[blogpanel] updatePost(${id}): ignored ${ignored.length} field(s) an update cannot set: ` +
        `${ignored.join(', ')}. Updatable: ${[...UPDATABLE_FIELDS].join(', ')}. ` +
        `wordCount, readingTime, version and revisions are derived from content, and _id/createdAt ` +
        `never change.`
    );
  }

  // Only when the update mentions categories: `UpdatePostSchema` is a partial,
  // and an absent key must leave the stored value alone.
  //
  // `'categories' in input`, not `if (input.categories)`. The truthy gate was
  // the same too-narrow guard as the last two rounds, one level up: `''`, `0`,
  // `false` and `null` are *mentions*, so they skipped normalisation entirely
  // — and then rode the `...input` spread into `$set` as raw scalars, over the
  // post's array, with nothing logged. That is silent data loss producing
  // exactly the document shape that makes every component mapping the field
  // throw. `categories` is no longer in the pass-through list at all, so the
  // raw value now has no route into `updates` whatsoever — including
  // `{categories: undefined}`, which the driver would otherwise store as
  // `null`.
  if (raw.categories !== undefined) {
    const resolved = await normalizeCategoriesForWrite(
      input.categories,
      `updatePost(${id})`
    );

    // An array is the only shape that can say "make this empty", and `[]`
    // still clears the field — that is a real instruction and the documented
    // way to remove a post's categories. A value that yields nothing usable
    // is not that instruction: clearing on it would destroy the post's
    // categories on the strength of a value we have just reported as
    // unreadable, which is the same guess-and-lose this release exists to
    // remove. The field is left exactly as it is, and the log says so.
    if (Array.isArray(input.categories) || resolved.length > 0) {
      updates.categories = resolved;
    } else {
      console.warn(
        `[blogpanel] updatePost(${id}): \`categories\` was ` +
          `${describeValue(input.categories)}, which holds no category value, so the ` +
          `post's existing categories were left unchanged. Send an array of slugs to set them, ` +
          `or [] to clear them.`
      );
    }
  }

  /**
   * A slug is the post's public URL. There is no reading of `''`, `'   '`,
   * `null` or `42` that makes one, and the old truthy gate let every one of
   * them through the guard and into `$set` unprocessed, blanking the permalink
   * and every inbound link to it.
   *
   * Refused rather than ignored, which is the opposite of the call made for
   * `categories` one block up, and deliberately so. An unreadable `categories`
   * carries no instruction — there is nothing the caller wanted that we are
   * failing to do. An unreadable `slug` or `content` is a caller actively
   * trying to set the field: quietly declining and returning success would let
   * a broken publishing pipeline run for weeks believing it had saved. The
   * exception stops it at the first bad record with the data untouched, which
   * is the same contract the post-commit throws violated from the other side.
   *
   * On *create* an empty slug still means "derive one from the title" — there
   * is no existing URL to destroy there, and that is long-standing documented
   * behaviour the admin panel depends on. Hence `UpdatePostSchema` overriding
   * the field rather than `CreatePostSchema` tightening it.
   */
  if (raw.slug !== undefined) {
    if (typeof raw.slug !== 'string' || raw.slug.trim() === '') {
      throw new TypeError(
        `[blogpanel] updatePost(${id}): \`slug\` must be a non-empty string; received ` +
          `${describeValue(raw.slug)}. The update was refused and nothing was written. A post's ` +
          `slug is its public URL: blanking it breaks that URL and every inbound link. Omit the ` +
          `field to leave the slug as it is.`
      );
    }
    if (raw.slug !== existing.slug) {
      updates.slug = await ensureUniqueSlug(raw.slug, col, id);
    }
  }

  /**
   * `content` is `BlockContent[]`. `''` is not an empty array, and treating it
   * as "clear the body" would be inventing an instruction out of a value we
   * cannot read — on the field where being wrong is least recoverable.
   *
   * `[]` *is* that instruction, and still works: it clears the body, takes a
   * revision, and recomputes the derived fields. That is the difference the
   * old code lost — `if (input.content)` is false for `''` but true for `[]`,
   * so the empty string skipped the revision snapshot and every recompute and
   * was then written over the blocks by the spread. The body was destroyed and
   * the one copy that would have brought it back was never taken.
   */
  if (raw.content !== undefined) {
    if (!Array.isArray(raw.content)) {
      throw new TypeError(
        `[blogpanel] updatePost(${id}): \`content\` must be an array of blocks; received ` +
          `${describeValue(raw.content)}. The update was refused and nothing was written — not ` +
          `the body, and not the other fields in the same call. Send [] to clear the body; that ` +
          `takes a revision first. Omit the field to leave the body as it is.`
      );
    }

    const content = raw.content;
    updates.content = content;

    const contentText =
      typeof raw.contentText === 'string' && raw.contentText
        ? raw.contentText
        : extractTextFromBlocks(content);
    updates.contentText = contentText;
    updates.wordCount = countWords(contentText);
    updates.readingTime = calculateReadingTime(contentText);

    if (!input.excerpt) {
      updates.excerpt =
        contentText.slice(0, 160).replace(/\s+\S*$/, '') + '...';
    }

    // Save revision
    const revision = {
      version: existing.version || 1,
      title: existing.title,
      content: existing.content,
      contentHTML: existing.contentHTML,
      savedAt: new Date(),
    };
    // Same defect as the `existing.categories` spread further down, and found
    // while fixing it: `existing.revisions` is a stored field, and `|| []`
    // only covers the missing case. A scalar spread its characters into the
    // revision history and a number threw. Nothing in this package writes
    // anything but an array, so a non-array here is data this package did not
    // author — which is exactly when it must not be shredded.
    const previous = Array.isArray(existing.revisions) ? existing.revisions : [];
    const revisions = [...previous, revision].slice(-10);
    updates.revisions = revisions;
    updates.version = (existing.version || 1) + 1;
  }

  if (input.status === 'published' && existing.status !== 'published') {
    updates.publishedAt = new Date();
  }

  await col.updateOne({ _id: objectId }, { $set: updates });

  // Both sides: a post that left a category changes that category's count too,
  // and so does a status change, since only published posts are counted.
  //
  // Read through `readCategoryField` rather than spread through a cast. This
  // runs after the `$set` has committed, and `existing.categories` is whatever
  // the stored document holds: the cast was a lie that spread a legacy string
  // into its characters and threw outright on a number, reporting a failure
  // for an update that had already landed.
  await refreshCategoryCounts([
    ...readCategoryField(existing.categories).values,
    ...readCategoryField(updates.categories).values,
  ]);

  return (await col.findOne({ _id: objectId })) as unknown as BlogPost;
}

export async function deletePost(id: string): Promise<boolean> {
  const col = await getCollection('nbk_posts');
  const objectId = new ObjectId(id);
  const existing = await col.findOne({ _id: objectId });
  const result = await col.updateOne(
    { _id: objectId },
    { $set: { status: 'archived', updatedAt: new Date() } }
  );

  // Archiving takes the post out of every published listing, so the counts
  // that include it are now wrong. The field goes in unread and uncast — the
  // archive has already committed, and `refreshCategoryCounts` is the one
  // place that decides what a stored `categories` means.
  if (result.modifiedCount > 0) {
    await refreshCategoryCounts(existing?.categories);
  }

  return result.modifiedCount > 0;
}

export async function hardDeletePost(id: string): Promise<boolean> {
  const col = await getCollection('nbk_posts');
  const objectId = new ObjectId(id);
  const existing = await col.findOne({ _id: objectId });
  const result = await col.deleteOne({ _id: objectId });

  // Same reason as `deletePost`: the document is gone from every count that
  // included it. Nothing calls this today, which is exactly why it is wired up
  // now — whoever adds a hard-delete route inherits correct counts instead of
  // a category listing that counts a post that no longer exists.
  if (result.deletedCount > 0) {
    await refreshCategoryCounts(existing?.categories);
  }

  return result.deletedCount > 0;
}

export async function getPostBySlug(slug: string): Promise<BlogPost | null> {
  const col = await getCollection('nbk_posts');
  return (await col.findOne({ slug })) as unknown as BlogPost | null;
}

export async function getPostById(id: string): Promise<BlogPost | null> {
  const col = await getCollection('nbk_posts');
  return (await col.findOne({ _id: new ObjectId(id) })) as unknown as BlogPost | null;
}

export async function listPosts(
  query: PostListQuery = {}
): Promise<{ posts: BlogPost[]; total: number }> {
  const col = await getCollection('nbk_posts');
  const {
    page = 1,
    limit = 10,
    category,
    tag,
    status,
    search,
    sortBy = 'publishedAt',
    sortOrder = 'desc',
  } = query;

  const filter: Record<string, unknown> = {};

  if (status) {
    filter.status = status;
  } else {
    filter.status = { $ne: 'archived' };
  }

  if (category) filter.categories = category;
  if (tag) filter.tags = tag;
  if (search) {
    filter.$text = { $search: search };
  }

  const sort: Record<string, 1 | -1> = {
    [sortBy]: sortOrder === 'asc' ? 1 : -1,
  };

  const skip = (page - 1) * limit;

  const [posts, total] = await Promise.all([
    col.find(filter).sort(sort).skip(skip).limit(limit).toArray(),
    col.countDocuments(filter),
  ]);

  return {
    posts: posts as unknown as BlogPost[],
    total,
  };
}

// ============================================================
// Categories
// ============================================================

export async function createCategory(input: CreateCategoryInput): Promise<Category> {
  const col = await getCollection('nbk_categories');
  const slug = await ensureUniqueSlug(
    input.slug || generateSlug(input.name),
    col
  );

  const doc = {
    name: input.name,
    slug,
    description: input.description,
    seo: input.seo,
    order: input.order ?? 0,
    parentId: input.parentId ? new ObjectId(input.parentId) : undefined,
    postCount: 0,
  };

  const result = await col.insertOne(doc);
  return { _id: result.insertedId, ...doc } as unknown as Category;
}

/** The fields a category update writes through untouched. `slug`/`parentId` are handled. */
const PASS_THROUGH_CATEGORY_FIELDS = ['name', 'description', 'seo', 'order'] as const;

const UPDATABLE_CATEGORY_FIELDS: ReadonlySet<string> = new Set<string>([
  ...PASS_THROUGH_CATEGORY_FIELDS,
  'slug',
  'parentId',
]);

/**
 * Built the same way as `updatePost`, and for the same reason: this function
 * had the identical `{ ...input }` spread with the identical truthy gates, and
 * it was reachable over HTTP through `PUT /categories`.
 *
 *  - `{slug: ''}` skipped `ensureUniqueSlug` and blanked a live category's
 *    slug — which is what `/blog/category/[slug]` routes on, what every post's
 *    `categories` array points at, and what `updateCategoryPostCount` matches.
 *  - `{parentId: ''}` skipped the `ObjectId` conversion and wrote the empty
 *    string over a real parent link (verified: the stored `ObjectId` became
 *    `""`).
 *
 * Same two rules as posts. A slug that is not a usable slug is **refused**,
 * because a caller sending one is actively trying to set the field and a quiet
 * decline would let them believe it worked. A `parentId` that carries no id is
 * **left alone and reported**, because it carries no instruction — and because
 * inventing "clear the parent" out of `''` would be guessing. An invalid but
 * non-empty id still throws from `new ObjectId(...)`, as it always has.
 */
export async function updateCategory(
  id: string,
  input: UpdateCategoryInput
): Promise<Category | null> {
  const col = await getCollection('nbk_categories');
  const objectId = new ObjectId(id);

  const raw = input as Record<string, unknown>;
  const updates: Record<string, unknown> = {};

  for (const field of PASS_THROUGH_CATEGORY_FIELDS) {
    if (raw[field] !== undefined) updates[field] = raw[field];
  }

  const ignored = Object.keys(raw).filter((key) => !UPDATABLE_CATEGORY_FIELDS.has(key));
  if (ignored.length) {
    console.warn(
      `[blogpanel] updateCategory(${id}): ignored ${ignored.length} field(s) an update cannot ` +
        `set: ${ignored.join(', ')}. Updatable: ${[...UPDATABLE_CATEGORY_FIELDS].join(', ')}. ` +
        `postCount is derived — it is recomputed from the posts themselves.`
    );
  }

  if (raw.slug !== undefined) {
    if (typeof raw.slug !== 'string' || raw.slug.trim() === '') {
      throw new TypeError(
        `[blogpanel] updateCategory(${id}): \`slug\` must be a non-empty string; received ` +
          `${describeValue(raw.slug)}. The update was refused and nothing was written. A category's ` +
          `slug is its URL and the value every post's \`categories\` array points at; blanking it ` +
          `unlinks every post filed under it. Omit the field to leave the slug as it is.`
      );
    }
    updates.slug = await ensureUniqueSlug(raw.slug, col, id);
  }

  if (raw.parentId !== undefined) {
    if (typeof raw.parentId === 'string' && raw.parentId.trim() !== '') {
      updates.parentId = new ObjectId(raw.parentId);
    } else {
      console.warn(
        `[blogpanel] updateCategory(${id}): \`parentId\` was ${describeValue(raw.parentId)}, ` +
          `which is not a category id, so the existing parent was left unchanged. There is no way ` +
          `to clear a parent through this call — that would be guessing at what an unreadable ` +
          `value meant.`
      );
    }
  }

  await col.updateOne({ _id: objectId }, { $set: updates });
  return (await col.findOne({ _id: objectId })) as unknown as Category | null;
}

/**
 * Returns the deleted document (or `null` if there was none), not a bare
 * boolean — mirroring `deleteMedia`. The route handler needs the category's
 * `name` to label the audit entry it records for this delete, and by the
 * time the row is gone there is no other way to read it back.
 */
export async function deleteCategory(id: string): Promise<Category | null> {
  const col = await getCollection('nbk_categories');
  const objectId = new ObjectId(id);
  const category = await col.findOne({ _id: objectId });
  if (!category) return null;
  await col.deleteOne({ _id: objectId });
  return category as unknown as Category;
}

export async function listCategories(): Promise<Category[]> {
  const col = await getCollection('nbk_categories');
  return (await col.find({}).sort({ order: 1 }).toArray()) as unknown as Category[];
}

/**
 * The id-keyed sibling of `getCategoryBySlug`, mirroring `getPostById`. The
 * `PUT /categories` handler needs the pre-update document — a rename has to
 * revalidate the page cached at the slug it is renaming away from, and
 * `updateCategory` returns the document as it looks afterwards.
 */
export async function getCategoryById(id: string): Promise<Category | null> {
  const col = await getCollection('nbk_categories');
  return (await col.findOne({ _id: new ObjectId(id) })) as unknown as Category | null;
}

export async function getCategoryBySlug(slug: string): Promise<Category | null> {
  const col = await getCollection('nbk_categories');
  return (await col.findOne({ slug })) as unknown as Category | null;
}

export async function updateCategoryPostCount(categorySlug: string): Promise<void> {
  const posts = await getCollection('nbk_posts');
  const categories = await getCollection('nbk_categories');
  const count = await posts.countDocuments({
    categories: categorySlug,
    status: 'published',
  });
  await categories.updateOne({ slug: categorySlug }, { $set: { postCount: count } });
}

// ============================================================
// Media
// ============================================================

export async function createMedia(data: Omit<Media, '_id'>): Promise<Media> {
  const col = await getCollection('nbk_media');
  const result = await col.insertOne(data);
  return { _id: result.insertedId, ...data } as unknown as Media;
}

/**
 * Reads a media document without deleting it.
 *
 * Exists so `DELETE /media` can resolve `provider` to a real backend *before*
 * it removes the row: if the name is unresolvable, the request can fail with
 * the row still intact and be retried once the provider is registered. Doing
 * that check after the delete would leave a stranded object and no record of
 * it — the exact failure `Media.provider` exists to prevent.
 */
export async function getMediaById(id: string): Promise<Media | null> {
  const col = await getCollection('nbk_media');
  const media = await col.findOne({ _id: new ObjectId(id) });
  return (media as unknown as Media) || null;
}

export async function deleteMedia(id: string): Promise<Media | null> {
  const col = await getCollection('nbk_media');
  const media = await col.findOne({ _id: new ObjectId(id) });
  if (!media) return null;
  await col.deleteOne({ _id: new ObjectId(id) });
  return media as unknown as Media;
}

export async function listMedia(
  query: MediaListQuery = {}
): Promise<{ media: Media[]; total: number }> {
  const col = await getCollection('nbk_media');
  const { page = 1, limit = 20, mimeType } = query;

  const filter: Record<string, unknown> = {};
  if (mimeType) filter.mimeType = { $regex: mimeType };

  const skip = (page - 1) * limit;
  const [media, total] = await Promise.all([
    col.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    col.countDocuments(filter),
  ]);

  return { media: media as unknown as Media[], total };
}

// ============================================================
// Settings
// ============================================================

export async function getSettings(): Promise<BlogSettings> {
  const col = await getCollection('nbk_settings');
  const settings = await col.findOne({ _id: 'global' as unknown as ObjectId });
  if (!settings) {
    const defaults: Record<string, unknown> = {
      _id: 'global',
      postsPerPage: 10,
      commentSystem: 'none',
    };
    await col.insertOne(defaults as Document);
    return defaults as unknown as BlogSettings;
  }
  return settings as unknown as BlogSettings;
}

export async function updateSettings(
  data: Partial<BlogSettings>
): Promise<BlogSettings> {
  const col = await getCollection('nbk_settings');
  const { _id, ...updates } = data as Record<string, unknown>;
  await col.updateOne(
    { _id: 'global' as unknown as ObjectId },
    { $set: updates },
    { upsert: true }
  );
  return getSettings();
}

// ============================================================
// API Tokens
// ============================================================

function hashToken(plain: string): string {
  return createHash('sha256').update(plain).digest('hex');
}

export async function createApiToken(
  name: string,
  role: Role = 'admin'
): Promise<{ token: ApiToken; plainToken: string }> {
  const col = await getCollection('nbk_api_tokens');
  const plainToken = 'nbk_' + randomBytes(24).toString('hex');
  const tokenHash = hashToken(plainToken);
  const prefix = plainToken.slice(0, 8);
  const now = new Date();

  const doc = {
    name,
    tokenHash,
    prefix,
    createdAt: now,
    role,
  };

  const result = await col.insertOne(doc);
  const token = { _id: result.insertedId, ...doc } as unknown as ApiToken;
  return { token, plainToken };
}

export async function listApiTokens(): Promise<ApiToken[]> {
  const col = await getCollection('nbk_api_tokens');
  return (await col.find({}, { projection: { tokenHash: 0 } }).sort({ createdAt: -1 }).toArray()) as unknown as ApiToken[];
}

/**
 * Returns the deleted document (or `null` if there was none), not a bare
 * boolean — mirroring `deleteMedia`/`deleteCategory`. The route handler
 * needs the token's `name` to label the audit entry it records for this
 * delete, and by the time the row is gone there is no other way to read it
 * back.
 */
export async function deleteApiToken(id: string): Promise<ApiToken | null> {
  const col = await getCollection('nbk_api_tokens');
  const objectId = new ObjectId(id);
  const token = await col.findOne({ _id: objectId });
  if (!token) return null;
  await col.deleteOne({ _id: objectId });
  return token as unknown as ApiToken;
}

export async function verifyApiToken(plainToken: string): Promise<ApiToken | null> {
  const col = await getCollection('nbk_api_tokens');
  const tokenHash = hashToken(plainToken);
  const token = await col.findOneAndUpdate(
    { tokenHash },
    { $set: { lastUsedAt: new Date() } },
    { returnDocument: 'after' }
  );
  return token as unknown as ApiToken | null;
}
