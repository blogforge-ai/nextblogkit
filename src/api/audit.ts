import { listAudit } from '../lib/audit';
import {
  jsonSuccess,
  jsonError,
  requireAuth,
  requirePermission,
  getSearchParams,
  parseIntParam,
} from './middleware';
import type { AuditEntry } from '../lib/types';

/**
 * Read-only by design — this is the one route in the panel whose entire
 * purpose is to show the audit trail, so it must never add to it. There is
 * deliberately no `recordAudit` call anywhere in this file: logging a read
 * of the log would make the log grow every time someone looks at it.
 *
 * Gated on `audit:read`, which only `admin` and the master key hold (see
 * GRANTS in lib/permissions.ts) — `editor` and `author` are both refused.
 */
export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const denied = requirePermission(auth, 'audit:read');
    if (denied) return denied;

    const params = getSearchParams(request);
    const page = parseIntParam(params.page, 1);
    const limit = parseIntParam(params.limit, 20);

    const { entries, total } = await listAudit({
      page,
      limit,
      principalId: params.principalId || undefined,
      resourceType: params.resourceType as AuditEntry['resource']['type'] | undefined,
    });

    return jsonSuccess(entries, {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    });
  } catch (error) {
    console.error('[blogpanel] GET /audit error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to fetch audit log', 500);
  }
}
