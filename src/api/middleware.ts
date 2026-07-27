import { NextResponse } from 'next/server';
import { getEnvConfig } from '../lib/config';
import type { ApiErrorResponse } from '../lib/types';
import type { Principal, Action } from '../lib/permissions';
import { can } from '../lib/permissions';

/**
 * `warnings` is for a request that succeeded but did something the caller
 * probably did not intend — currently only category values that matched no
 * category. It is a top-level field rather than a key on `meta` so that
 * `meta`'s pagination shape stays exactly what it was for every existing
 * consumer, and it is omitted entirely when there is nothing to say.
 */
export function jsonSuccess(
  data: unknown,
  meta?: Record<string, unknown>,
  status = 200,
  warnings?: string[]
) {
  const body: Record<string, unknown> = { success: true, data, meta };
  if (warnings?.length) body.warnings = warnings;
  return NextResponse.json(body, { status });
}

export function jsonError(code: string, message: string, status = 400): NextResponse<ApiErrorResponse> {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status }
  ) as NextResponse<ApiErrorResponse>;
}

export type AuthResult =
  | { ok: true; principal: Principal }
  | { ok: false; response: NextResponse<ApiErrorResponse> };

export async function requireAuth(request: Request): Promise<AuthResult> {
  const env = getEnvConfig();
  const authHeader = request.headers.get('authorization');

  if (!authHeader) {
    return { ok: false, response: jsonError('UNAUTHORIZED', 'Authorization header is required', 401) };
  }

  const token = authHeader.replace(/^Bearer\s+/i, '');

  if (token === env.BLOGPANEL_API_KEY) {
    return { ok: true, principal: { kind: 'master' } };
  }

  const { verifyApiToken } = await import('../lib/db');
  const dbToken = await verifyApiToken(token);
  if (dbToken) {
    return {
      ok: true,
      principal: {
        kind: 'token',
        id: String(dbToken._id),
        name: dbToken.name,
        // Tokens created before 1.2.0 have no role. Defaulting to 'admin' here
        // as well as in the migration means an install that upgrades without
        // running `migrate` still works rather than silently losing access.
        role: dbToken.role ?? 'admin',
      },
    };
  }

  return { ok: false, response: jsonError('FORBIDDEN', 'Invalid API key', 403) };
}

/**
 * Gates a request past `requireAuth` behind a single `Action` from the
 * permission table (`src/lib/permissions.ts`). Returns null when the
 * principal's role grants the action — the caller proceeds — or a 403
 * naming both the principal and the action, so a permission failure is
 * diagnosable from the response body alone rather than requiring a trip to
 * the server log.
 */
export function requirePermission(
  auth: Extract<AuthResult, { ok: true }>,
  action: Action
): NextResponse<ApiErrorResponse> | null {
  if (can(auth.principal, action)) return null;
  const who = auth.principal.kind === 'master' ? 'master key' : `${auth.principal.name} (${auth.principal.role})`;
  return jsonError('FORBIDDEN', `${who} is not permitted to ${action}`, 403);
}

export function getSearchParams(request: Request) {
  const url = new URL(request.url);
  return Object.fromEntries(url.searchParams.entries());
}

export function parseIntParam(value: string | undefined, defaultValue: number): number {
  if (!value) return defaultValue;
  const parsed = parseInt(value, 10);
  return isNaN(parsed) ? defaultValue : parsed;
}
