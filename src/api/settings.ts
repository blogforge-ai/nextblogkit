import { getSettings, updateSettings } from '../lib/db';
import { BlogSettingsSchema } from '../lib/types';
import { jsonSuccess, jsonError, requireAuth, requirePermission, requireSameOrigin } from './middleware';
import { recordAudit, toAuditPrincipal } from '../lib/audit';
import { revalidateBlogPaths } from '../lib/revalidate';

export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;

    const settings = await getSettings();
    return jsonSuccess(settings);
  } catch (error) {
    console.error('[blogpanel] GET /settings error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to fetch settings', 500);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const originDenied = requireSameOrigin(request, auth.principal);
    if (originDenied) return originDenied;
    const denied = requirePermission(auth, 'settings:write');
    if (denied) return denied;

    const body = await request.json();
    const parsed = BlogSettingsSchema.partial().safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return jsonError('VALIDATION_ERROR', errors.join('; '));
    }

    const settings = await updateSettings(parsed.data);

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'settings:write',
      resource: { type: 'settings', id: 'global' },
      summary: 'Updated blog settings',
    });

    // Settings drive layout and listing shape; regenerate every blog surface.
    await revalidateBlogPaths({ type: 'settings-changed' });

    return jsonSuccess(settings);
  } catch (error) {
    console.error('[blogpanel] PUT /settings error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to update settings', 500);
  }
}
