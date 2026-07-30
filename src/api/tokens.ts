import { createApiToken, listApiTokens, deleteApiToken } from '../lib/db';
import { CreateTokenSchema } from '../lib/types';
import { jsonSuccess, jsonError, requireAuth, requirePermission, requireSameOrigin, getSearchParams } from './middleware';
import { recordAudit, toAuditPrincipal } from '../lib/audit';

export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    // Gated on tokens:write, not a read action — there is no tokens:read in
    // the permission table (Task 3), and listing tokens is deliberately
    // treated as admin business: the response exposes every token's name,
    // prefix and role. Rather than add a fourth token action for this one
    // read, the write grant doubles as the read gate.
    const denied = requirePermission(auth, 'tokens:write');
    if (denied) return denied;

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
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;
    const denied = requirePermission(auth, 'tokens:write');
    if (denied) return denied;

    const body = await request.json();
    const parsed = CreateTokenSchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return jsonError('VALIDATION_ERROR', errors.join('; '));
    }

    const { token, plainToken } = await createApiToken(parsed.data.name, parsed.data.role);

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'tokens:write',
      resource: { type: 'token', id: String(token._id), label: token.name },
      summary: `Created API token "${token.name}" (role: ${token.role})`,
    });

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
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;
    const denied = requirePermission(auth, 'tokens:write');
    if (denied) return denied;

    const params = getSearchParams(request);
    const id = params.id;
    if (!id) return jsonError('MISSING_ID', 'Token ID is required');

    const deleted = await deleteApiToken(id);
    if (!deleted) return jsonError('NOT_FOUND', 'Token not found', 404);

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'tokens:write',
      resource: { type: 'token', id, label: deleted.name },
      summary: `Deleted API token "${deleted.name}"`,
    });

    return jsonSuccess({ deleted: true });
  } catch (error) {
    console.error('[blogpanel] DELETE /tokens error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to delete token', 500);
  }
}
