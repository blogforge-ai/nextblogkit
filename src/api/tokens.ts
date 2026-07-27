import { createApiToken, listApiTokens, deleteApiToken } from '../lib/db';
import { CreateTokenSchema } from '../lib/types';
import { jsonSuccess, jsonError, requireAuth, getSearchParams } from './middleware';

export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    // Temporary inline master-only check — Task 4 replaces this with
    // requirePermission() once real role-based permissions land.
    if (auth.principal.kind !== 'master') {
      return jsonError('FORBIDDEN', 'Admin only', 403);
    }

    const tokens = await listApiTokens();
    return jsonSuccess(tokens);
  } catch (error) {
    console.error('[blogpanel] GET /tokens error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to fetch tokens', 500);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    // Temporary inline master-only check — Task 4 replaces this with
    // requirePermission() once real role-based permissions land.
    if (auth.principal.kind !== 'master') {
      return jsonError('FORBIDDEN', 'Admin only', 403);
    }

    const body = await request.json();
    const parsed = CreateTokenSchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return jsonError('VALIDATION_ERROR', errors.join('; '));
    }

    const { token, plainToken } = await createApiToken(parsed.data.name, parsed.data.role);
    return jsonSuccess({ ...token, plainToken }, undefined, 201);
  } catch (error) {
    console.error('[blogpanel] POST /tokens error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to create token', 500);
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    // Temporary inline master-only check — Task 4 replaces this with
    // requirePermission() once real role-based permissions land.
    if (auth.principal.kind !== 'master') {
      return jsonError('FORBIDDEN', 'Admin only', 403);
    }

    const params = getSearchParams(request);
    const id = params.id;
    if (!id) return jsonError('MISSING_ID', 'Token ID is required');

    const deleted = await deleteApiToken(id);
    if (!deleted) return jsonError('NOT_FOUND', 'Token not found', 404);

    return jsonSuccess({ deleted: true });
  } catch (error) {
    console.error('[blogpanel] DELETE /tokens error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to delete token', 500);
  }
}
