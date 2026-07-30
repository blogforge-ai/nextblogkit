import {
  listCategories,
  getCategoryById,
  getCategoryBySlug,
  createCategory,
  updateCategory,
  deleteCategory,
} from '../lib/db';
import { CreateCategorySchema, UpdateCategorySchema } from '../lib/types';
import { jsonSuccess, jsonError, requireAuth, requirePermission, requireSameOrigin, getSearchParams } from './middleware';
import { recordAudit, toAuditPrincipal } from '../lib/audit';
import { revalidateBlogPaths } from '../lib/revalidate';

export async function GET(request: Request) {
  try {
    const params = getSearchParams(request);

    if (params.slug) {
      const category = await getCategoryBySlug(params.slug);
      if (!category) return jsonError('NOT_FOUND', 'Category not found', 404);
      return jsonSuccess(category);
    }

    const categories = await listCategories();
    return jsonSuccess(categories);
  } catch (error) {
    console.error('[blogpanel] GET /categories error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to fetch categories', 500);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;
    const denied = requirePermission(auth, 'categories:write');
    if (denied) return denied;

    const body = await request.json();
    const parsed = CreateCategorySchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return jsonError('VALIDATION_ERROR', errors.join('; '));
    }

    const category = await createCategory(parsed.data);

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'categories:write',
      resource: { type: 'category', id: String(category._id), label: category.name },
      summary: `Created category "${category.name}"`,
    });

    await revalidateBlogPaths({ type: 'category-changed', slug: category.slug });

    return jsonSuccess(category, undefined, 201);
  } catch (error) {
    console.error('[blogpanel] POST /categories error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to create category', 500);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;
    const denied = requirePermission(auth, 'categories:write');
    if (denied) return denied;

    const params = getSearchParams(request);
    const id = params.id;
    if (!id) return jsonError('MISSING_ID', 'Category ID is required');

    const body = await request.json();
    const parsed = UpdateCategorySchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return jsonError('VALIDATION_ERROR', errors.join('; '));
    }

    // Read before the write, not after: `updateCategory` returns the document
    // as it looks *afterwards*, and a rename has to revalidate the page still
    // cached at the slug it renamed away from. Same shape as the posts PUT
    // handler, which fetches `existing` up front for exactly this reason.
    const existing = await getCategoryById(id);
    if (!existing) return jsonError('NOT_FOUND', 'Category not found', 404);

    const category = await updateCategory(id, parsed.data);
    if (!category) return jsonError('NOT_FOUND', 'Category not found', 404);

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'categories:write',
      resource: { type: 'category', id: String(category._id), label: category.name },
      summary: `Updated category "${category.name}"`,
    });

    await revalidateBlogPaths({
      type: 'category-changed',
      slug: category.slug,
      oldSlug: existing.slug,
    });

    return jsonSuccess(category);
  } catch (error) {
    console.error('[blogpanel] PUT /categories error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to update category', 500);
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;
    const denied = requirePermission(auth, 'categories:write');
    if (denied) return denied;

    const params = getSearchParams(request);
    const id = params.id;
    if (!id) return jsonError('MISSING_ID', 'Category ID is required');

    const deleted = await deleteCategory(id);
    if (!deleted) return jsonError('NOT_FOUND', 'Category not found', 404);

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'categories:write',
      resource: { type: 'category', id, label: deleted.name },
      summary: `Deleted category "${deleted.name}"`,
    });

    await revalidateBlogPaths({ type: 'category-changed', slug: deleted.slug });

    return jsonSuccess({ deleted: true });
  } catch (error) {
    console.error('[blogpanel] DELETE /categories error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to delete category', 500);
  }
}
