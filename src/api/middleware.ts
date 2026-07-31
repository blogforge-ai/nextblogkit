import { NextResponse } from 'next/server';
import { getEnvConfig } from '../lib/config';
import type { ApiErrorResponse } from '../lib/types';
import type { Principal, Action } from '../lib/permissions';
import { can } from '../lib/permissions';
import { resolveSession, SESSION_COOKIE_NAME } from '../lib/sessions';
import { getUserById } from '../lib/users';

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

/**
 * Reads one named value out of a raw `Cookie` header.
 *
 * There is no cookie-parsing dependency anywhere in this repo, and reading a
 * single named value out of one header is not reason enough to add one: a
 * `Cookie` header is just `name=value` pairs joined by `; ` (RFC 6265 §5.4).
 * Split on `;` rather than `; ` — not every client sends the space — and trim
 * each pair's own whitespace before comparing the name, so
 * `"a=1;   b=2"` and `"a=1; b=2"` parse identically. Split at the *first*
 * `=` only, never `String.split('=')`: a session token happens to be hex here,
 * but a value in general may itself contain `=` (base64 padding, for one),
 * and splitting on every `=` would silently truncate it. Returns `null` for
 * a missing header, a missing name, or an empty header — never throws.
 */
export function parseCookieHeader(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const pair of header.split(';')) {
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    const key = pair.slice(0, eq).trim();
    if (key !== name) continue;
    return pair.slice(eq + 1).trim();
  }
  return null;
}

/**
 * Tried in a fixed order: master key, then API token, then session cookie.
 * Both of the first two are read off the `Authorization` header and are
 * checked in full — including falling through to the session when a Bearer
 * token matches neither — before the cookie is even parsed, so an existing
 * Bearer-authenticated caller resolves exactly as it always has, and a
 * request carrying both a valid cookie and the master key resolves as
 * master. The session branch is last and is the only one that can fail
 * *silently* into the generic 401/403 below: an unknown cookie or a
 * deactivated account's session is treated exactly like no credential at
 * all, not reported as a distinct error, so a cookie carries no more
 * information to a prober than a missing one would.
 */
export async function requireAuth(request: Request): Promise<AuthResult> {
  const env = getEnvConfig();
  const authHeader = request.headers.get('authorization');

  if (authHeader) {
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
  }

  const sessionToken = parseCookieHeader(request.headers.get('cookie'), SESSION_COOKIE_NAME);
  if (sessionToken) {
    const session = await resolveSession(sessionToken);
    const user = session ? await getUserById(session.userId) : null;
    // `active` is not a courtesy check — it is the only thing standing
    // between a deactivated account and continued access through a session
    // that already exists. `resolveSession` alone is not enough: revoking
    // every *session* is `revokeAllSessionsForUser`'s job (password change,
    // "sign out everywhere"), but deactivating an account is a separate act
    // that must also close out any session already issued before this
    // instant, without a second call to go revoke them.
    if (user?.active) {
      return {
        ok: true,
        principal: { kind: 'user', id: String(user._id), email: user.email, name: user.name, role: user.role },
      };
    }
  }

  if (!authHeader) {
    return { ok: false, response: jsonError('UNAUTHORIZED', 'Authorization header is required', 401) };
  }

  return { ok: false, response: jsonError('FORBIDDEN', 'Invalid API key', 403) };
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * CSRF defence for cookie-authenticated mutations. A cookie is sent by the
 * browser automatically, so a cross-site page can trigger one; a Bearer token
 * is not, so token (and master) callers are exempt — failing them over CSRF
 * would break integrations (CI, scripts) for no security gain, since they
 * carry no ambient credential a cross-site page could ride along with.
 * SameSite=Lax already blocks cross-site form posts; this covers fetch.
 *
 * A missing `Origin` header is refused, not waved through: browsers attach
 * `Origin` to every cross-site fetch/XHR mutation and to same-origin ones
 * too in most cases, so its total absence on a mutating request is itself
 * anomalous for the traffic this check exists to gate, and treating
 * "no evidence" as "same-origin" would defeat the point of asking at all.
 *
 * `new URL(request.url).origin` is not the only origin accepted. Behind a
 * TLS-terminating reverse proxy (nginx/Caddy in front of a self-hosted
 * Next.js server — a very common deployment) `request.url` reflects what the
 * proxy connected to the app with, `http://host`, while the browser that
 * actually made the request sent `Origin: https://host`. Without a second
 * candidate every cookie-authenticated mutation behind such a proxy — login
 * included — would 403 with CSRF_ORIGIN_MISMATCH regardless of who asked.
 * `BLOGPANEL_SITE_URL`, when set, is also accepted: it is already the
 * install's own answer to "what origin is this site actually served on" —
 * `sessionCookie()` in `auth.ts` derives the cookie's `Secure` flag from the
 * exact same value — so treating it as a second valid origin here does not
 * introduce a new trust source, only reuses the one that already exists.
 * Everything else about the check is unchanged: `Origin` absent, or matching
 * neither candidate, is still refused.
 */
export function requireSameOrigin(request: Request, principal: Principal): NextResponse<ApiErrorResponse> | null {
  if (principal.kind !== 'user') return null;
  if (!MUTATING.has(request.method.toUpperCase())) return null;
  const origin = request.headers.get('origin');
  if (origin) {
    if (origin === new URL(request.url).origin) return null;

    const siteUrl = getEnvConfig().BLOGPANEL_SITE_URL;
    if (siteUrl) {
      try {
        if (origin === new URL(siteUrl).origin) return null;
      } catch {
        // Malformed BLOGPANEL_SITE_URL is a configuration problem for
        // something else to surface — it must not turn this security check
        // into a thrown 500. Fall through to the refusal below.
      }
    }
  }
  return jsonError('CSRF_ORIGIN_MISMATCH', 'Cross-origin request refused for a cookie-authenticated session', 403);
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
