import {
  listPosts,
  getPostBySlug,
  getPostById,
  createPost,
  updatePost,
  deletePost,
  resolvePostCategories,
  listCategories,
} from '../lib/db';
import { unmatchedCategoryWarning, invalidCategoryValuesWarning } from '../lib/categories';
import { CreatePostSchema, UpdatePostSchema, type PostStatus, type AuditAction } from '../lib/types';
import { canEditPost } from '../lib/permissions';
import { recordAudit, toAuditPrincipal } from '../lib/audit';
import { createRedirect, reclaimUrl } from '../lib/redirects';
import { pingForSlugs } from '../lib/indexnow';
import { revalidateBlogPaths } from '../lib/revalidate';
import { getConfig } from '../lib/config';
import {
  jsonSuccess,
  jsonError,
  requireAuth,
  requirePermission,
  requireSameOrigin,
  getSearchParams,
  parseIntParam,
} from './middleware';

/**
 * The `warnings` to attach to a successful write, if any.
 *
 * A category value that matches neither a slug nor a category name is stored
 * as submitted — it is not dropped, and no category is invented for it — but
 * it will never appear in a category listing or count towards `postCount`.
 * Rejecting the write instead was the alternative considered and declined: it
 * would turn a request that returns 201 today into a 400 the moment a working
 * integration upgrades, over data this release is otherwise able to accept.
 * Silence was the third option, and silence is the bug being fixed.
 *
 * A value that is not a string at all gets its own message: `CreatePostSchema`
 * turns that into a 400 before this runs, so it is unreachable from a route
 * today — but this function is the API layer's whole account of what happened
 * to the categories it was sent, and it should not be the one place that has
 * nothing to say about a value that was dropped.
 */
async function categoryWarnings(
  values: readonly string[] | null | undefined
): Promise<string[] | undefined> {
  if (values === null || values === undefined) return undefined;
  if (Array.isArray(values) && values.length === 0) return undefined;

  const { unmatched, invalid } = await resolvePostCategories(values);
  const warnings: string[] = [];

  if (invalid?.length) warnings.push(invalidCategoryValuesWarning(invalid));
  if (unmatched.length) {
    warnings.push(unmatchedCategoryWarning(unmatched, await listCategories()));
  }

  return warnings.length ? warnings : undefined;
}

export async function GET(request: Request) {
  try {
    const params = getSearchParams(request);

    // Single post by slug
    if (params.slug) {
      const post = await getPostBySlug(params.slug);
      if (!post) return jsonError('NOT_FOUND', 'Post not found', 404);
      return jsonSuccess(post);
    }

    // Single post by id
    if (params.id) {
      const post = await getPostById(params.id);
      if (!post) return jsonError('NOT_FOUND', 'Post not found', 404);
      return jsonSuccess(post);
    }

    // List posts
    const result = await listPosts({
      page: parseIntParam(params.page, 1),
      limit: parseIntParam(params.limit, 10),
      category: params.category,
      tag: params.tag,
      status: params.status as PostStatus | undefined,
      search: params.q || params.search,
      sortBy: (params.sortBy as 'publishedAt' | 'createdAt' | 'title') || 'publishedAt',
      sortOrder: (params.sortOrder as 'asc' | 'desc') || 'desc',
    });

    const page = parseIntParam(params.page, 1);
    const limit = parseIntParam(params.limit, 10);

    return jsonSuccess(result.posts, {
      page,
      limit,
      total: result.total,
      totalPages: Math.ceil(result.total / limit),
    });
  } catch (error) {
    console.error('[blogpanel] GET /posts error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to fetch posts', 500);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;
    const denied = requirePermission(auth, 'posts:create');
    if (denied) return denied;

    const body = await request.json();
    const parsed = CreatePostSchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return jsonError('VALIDATION_ERROR', errors.join('; '));
    }

    // Resolved here as well as inside createPost() so the caller — who is on
    // the other end of an HTTP request and will never see the server console —
    // is told which of the values they sent matched no category. createPost()
    // normalises again for direct library callers; the second pass is a no-op.
    const warnings = await categoryWarnings(parsed.data.categories);

    // `auth.principal` is the only source of `ownerId` — `parsed.data` came
    // through `CreatePostSchema`, which has no `ownerId` field, so a
    // client-supplied one (an impersonation attempt) never reaches here.
    const post = await createPost(parsed.data, undefined, auth.principal);

    if (post.status === 'published') {
      // A published post owns its URL: see the comment in the PUT handler.
      await reclaimUrl(`${getConfig().basePath}/${post.slug}`);

      // Best-effort, fire-and-forget: a search engine being unreachable must
      // never fail or delay this response. See lib/indexnow.ts.
      void pingForSlugs([post.slug]);
    }

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'posts:create',
      resource: { type: 'post', id: String(post._id), label: post.title },
      summary: `Created post "${post.title}"`,
    });

    // Fired for drafts too: revalidating an unlinked path is a harmless
    // no-op, and gating on status would have to mirror the publish
    // transition matrix the PUT handler already owns.
    await revalidateBlogPaths({ type: 'post-created', slug: post.slug, categories: post.categories ?? [] });

    return jsonSuccess(post, undefined, 201, warnings);
  } catch (error) {
    console.error('[blogpanel] POST /posts error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to create post', 500);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;

    const params = getSearchParams(request);
    const id = params.id;
    if (!id) return jsonError('MISSING_ID', 'Post ID is required');

    // Fetched once, up front, rather than inside the ownership branch below —
    // the auto-redirect check further down (spec §3.2) needs the pre-update
    // slug and status too, and a second `getPostById(id)` there would just be
    // the same document read twice in one request.
    const existing = await getPostById(id);
    if (!existing) return jsonError('NOT_FOUND', 'Post not found', 404);

    // A role that grants `posts:update:any` (admin, editor, or the master
    // key) passes outright. An author does not have that grant at all — see
    // GRANTS in lib/permissions.ts — so this fails for every author, and the
    // request falls through to the ownership check below rather than being
    // refused here. `canEditPost` is a separate predicate from `can`
    // deliberately: this line answers "may this principal ever update any
    // post"; the one below answers "may they edit THIS one".
    //
    // Which of the two branches let the request through is exactly what the
    // audit entry has to say. Recording every update as `posts:update:any`
    // logged an `author` performing an action GRANTS explicitly denies them,
    // and an admin reading that trail would reasonably conclude the
    // permission matrix had been bypassed. `posts:update:own` is an audit
    // vocabulary term, not an `Action` — see AuditAction in lib/types.ts.
    const denied = requirePermission(auth, 'posts:update:any');
    let auditedAction: AuditAction = 'posts:update:any';
    if (denied) {
      if (!canEditPost(auth.principal, existing)) {
        return jsonError('FORBIDDEN', 'You may only edit posts you created', 403);
      }
      auditedAction = 'posts:update:own';
    }

    const body = await request.json();
    const parsed = UpdatePostSchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return jsonError('VALIDATION_ERROR', errors.join('; '));
    }

    const warnings = await categoryWarnings(parsed.data.categories);

    const post = await updatePost(id, parsed.data);
    if (!post) return jsonError('NOT_FOUND', 'Post not found', 404);

    // A published post owns its URL. `createRedirect()` refuses to shadow a
    // live post, but that check only covers one of the two orders these events
    // arrive in: a redirect created while this post was a draft, or left behind
    // by another post's rename onto this slug, is already sitting at the URL by
    // the time the post gets published there — and the scaffolded middleware and
    // blog catch-all both 301 on it, sending every visitor away from live
    // content. Publishing, renaming, and every other save of a published post
    // therefore take the URL back. Awaited, not fire-and-forget: the redirect
    // has to be gone before this response says the post is live.
    //
    // Runs *before* the slug-change redirect below, which matters when the URL
    // being reclaimed had a redirect on it: `createRedirect()` resolves its
    // target through the table, so a stale `/blog/new → /blog/elsewhere` left in
    // place would make the new `/blog/old → /blog/new` redirect point at
    // `/blog/elsewhere` instead of at this post.
    if (post.status === 'published') {
      await reclaimUrl(`${getConfig().basePath}/${post.slug}`);
    }

    // A slug change on a published post must not break inbound links: create
    // the 301 as a side effect of the save, attributed to the saver (spec §3.2).
    if (post && existing && existing.status === 'published' && existing.slug !== post.slug) {
      const { basePath } = getConfig();
      const createdBy = auth.principal.kind === 'master' ? 'master key' : auth.principal.name;
      const result = await createRedirect({
        from: `${basePath}/${existing.slug}`,
        to: `${basePath}/${post.slug}`,
        source: 'slug-change',
        createdBy,
      });
      if (!result.ok) {
        console.warn(`[blogpanel] auto-redirect not created: ${result.message}`);
      } else {
        // Attribution the spec's risk table promises: an admin auditing who
        // moved a URL must see this, not just the manual POST /redirects path.
        await recordAudit({
          principal: toAuditPrincipal(auth.principal),
          action: 'redirects:write',
          resource: { type: 'redirect', id: String(result.redirect._id) },
          summary: `Auto-created redirect ${existing.slug} → ${post.slug} (slug change on "${post.title}")`,
        });
      }
    }

    // IndexNow: best-effort, fire-and-forget ping for whichever URL(s) a
    // search engine's index may now disagree with. Three independent
    // transitions off `existing` (pre-update) and `post` (post-update),
    // collected into one Set so a request that matches more than one
    // transition still pings each URL once.
    const slugsToPing = new Set<string>();
    if (existing.status !== 'published' && post.status === 'published') {
      slugsToPing.add(post.slug);
    }
    if (existing.status === 'published' && post.status === 'published' && existing.slug !== post.slug) {
      slugsToPing.add(existing.slug);
      slugsToPing.add(post.slug);
    }
    if (existing.status === 'published' && post.status !== 'published') {
      slugsToPing.add(existing.slug);
    }
    void pingForSlugs([...slugsToPing]);

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: auditedAction,
      resource: { type: 'post', id: String(post._id), label: post.title },
      summary: `Updated post "${post.title}"`,
    });

    await revalidateBlogPaths({
      type: 'post-updated',
      oldSlug: existing.slug,
      newSlug: post.slug,
      categories: [...new Set([...(existing.categories ?? []), ...(post.categories ?? [])])],
    });

    return jsonSuccess(post, undefined, 200, warnings);
  } catch (error) {
    console.error('[blogpanel] PUT /posts error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to update post', 500);
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;
    const denied = requirePermission(auth, 'posts:delete');
    if (denied) return denied;

    const params = getSearchParams(request);
    const id = params.id;
    if (!id) return jsonError('MISSING_ID', 'Post ID is required');

    // Fetched before the delete so the audit label survives it — deletePost
    // archives rather than removes the row today, but reading first keeps
    // this correct even if a future hard-delete route reuses this handler.
    const existing = await getPostById(id);
    const deleted = await deletePost(id);
    if (!deleted) return jsonError('NOT_FOUND', 'Post not found', 404);

    // Best-effort, fire-and-forget: the removed URL may still be indexed
    // elsewhere, so IndexNow is told regardless of whether this is a soft or
    // hard delete.
    if (existing?.status === 'published') {
      void pingForSlugs([existing.slug]);
    }

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'posts:delete',
      resource: { type: 'post', id, label: existing?.title },
      summary: `Deleted post "${existing?.title ?? id}"`,
    });

    if (existing) {
      await revalidateBlogPaths({
        type: 'post-deleted',
        slug: existing.slug,
        categories: existing.categories ?? [],
      });
    }

    return jsonSuccess({ deleted: true });
  } catch (error) {
    console.error('[blogpanel] DELETE /posts error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to delete post', 500);
  }
}
