import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createRedirect, listRedirects, deleteRedirect } from '../lib/redirects';
import { CreateRedirectSchema } from '../lib/types';
import { jsonSuccess, jsonError, requireAuth, requirePermission, requireSameOrigin, getSearchParams } from './middleware';
import { recordAudit, toAuditPrincipal } from '../lib/audit';

/**
 * Public by design: the manifest feeds the edge middleware, which cannot run
 * the MongoDB driver, and redirect mappings are already discoverable by
 * following them. ETag lets each middleware instance revalidate cheaply.
 *
 * An authenticated caller — the admin `RedirectManager`, via `useAdminApi`,
 * which always attaches a Bearer key — gets the full record instead:
 * `_id`, `source`, `createdBy`, `createdAt`, everything the admin table and
 * its delete button need, wrapped in the usual `{ success, data }` envelope.
 * No further permission check gates this (mirroring Settings' GET, which has
 * none either — see the note in `AdminLayout.tsx`): reading the list is
 * unrestricted, only `POST`/`DELETE` require `redirects:write`. A request
 * that supplies an `Authorization` header but fails to authenticate is
 * refused outright rather than silently downgraded to the public manifest.
 */
export async function GET(request: Request) {
  try {
    if (request.headers.get('authorization')) {
      const auth = await requireAuth(request);
      if (!auth.ok) return auth.response;
      // Unlike the public manifest below, this carries `_id`/`createdBy` for
      // the admin table and must never be served stale from a shared cache —
      // deleting a redirect here should not still show it to the admin panel.
      const res = jsonSuccess(await listRedirects());
      res.headers.set('Cache-Control', 'no-store');
      return res;
    }

    const redirects = await listRedirects();
    const body = JSON.stringify({
      redirects: redirects.map((r) => ({ from: r.from, to: r.to, statusCode: r.statusCode })),
    });
    const etag = `"${createHash('sha1').update(body).digest('hex')}"`;
    if (request.headers.get('if-none-match') === etag) {
      return new NextResponse(null, { status: 304, headers: { ETag: etag } });
    }
    return new NextResponse(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json', ETag: etag, 'Cache-Control': 'public, max-age=60, s-maxage=60' },
    });
  } catch (error) {
    console.error('[blogpanel] GET /redirects error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to list redirects', 500);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;
    const denied = requirePermission(auth, 'redirects:write');
    if (denied) return denied;

    const parsed = CreateRedirectSchema.safeParse(await request.json());
    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return jsonError('VALIDATION_ERROR', errors.join('; '));
    }

    const createdBy = auth.principal.kind === 'master' ? 'master key' : auth.principal.name;
    const result = await createRedirect({ ...parsed.data, source: 'manual', createdBy });
    if (!result.ok) return jsonError(result.code, result.message, 400);

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'redirects:write',
      resource: { type: 'redirect', id: String(result.redirect._id) },
      summary: `Created redirect ${result.redirect.from} → ${result.redirect.to}`,
    });
    return jsonSuccess(result.redirect);
  } catch (error) {
    console.error('[blogpanel] POST /redirects error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to create redirect', 500);
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;
    const denied = requirePermission(auth, 'redirects:write');
    if (denied) return denied;

    const { id } = getSearchParams(request);
    if (!id) return jsonError('VALIDATION_ERROR', 'id is required');
    const removed = await deleteRedirect(id);
    if (!removed) return jsonError('NOT_FOUND', 'Redirect not found', 404);

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'redirects:write',
      resource: { type: 'redirect', id },
      summary: `Deleted redirect ${removed.from} → ${removed.to}`,
    });
    return jsonSuccess(removed);
  } catch (error) {
    console.error('[blogpanel] DELETE /redirects error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to delete redirect', 500);
  }
}
