import { z } from 'zod';
import { getCollection } from '../lib/db';
import { getEnvConfig } from '../lib/config';
import { hashPassword, verifyPassword, MIN_PASSWORD_LENGTH } from '../lib/passwords';
import { getUserByEmail, getUserById, setUserPassword, toPublicUser } from '../lib/users';
import {
  createSession,
  revokeSession,
  revokeAllSessionsForUser,
  SESSION_COOKIE_NAME,
} from '../lib/sessions';
import { jsonSuccess, jsonError, requireAuth, requireSameOrigin, parseCookieHeader } from './middleware';
import type { Principal } from '../lib/permissions';

/**
 * One file, four behaviours, dispatching on the `[action]` route segment —
 * Next needs one route file per path, and a single dynamic segment keeps the
 * scaffold (`src/cli/templates.ts`) to one file rather than four.
 */

// ============================================================
// Uniform-failure login
// ============================================================

/**
 * The one and only body a failed login can return, regardless of *why* it
 * failed. An unknown email, a wrong password, and a deactivated account are
 * three completely different situations server-side, but the response to the
 * caller must be indistinguishable — a distinct message or status for any one
 * of them tells a prober which addresses have accounts on this install.
 */
const invalid = () => jsonError('INVALID_CREDENTIALS', 'Invalid email or password', 401);

/**
 * Computed once, at module load, from a fixed placeholder password that is
 * never assigned to any real account. `login` below runs a full scrypt
 * verification against this hash on every login attempt for an email that
 * does not exist, purely so that path costs the same tens-of-milliseconds a
 * real password check does.
 *
 * Without it, "no such user" would return in microseconds while "wrong
 * password" pays for a real `verifyPassword` call — and that timing gap is
 * itself enough to enumerate which emails have accounts, uniform response
 * body or not. Do NOT delete this as unused/dead code: the boolean it
 * produces is intentionally discarded in `login()` below.
 */
const { hash: DUMMY_HASH, salt: DUMMY_SALT } = hashPassword('dummy-password-only-used-for-timing-parity-never-a-real-account');

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`),
});

/**
 * Builds the literal `Set-Cookie` value for the session cookie — the one
 * place that string is assembled, so login (issuing it) and logout (clearing
 * it) cannot drift apart on an attribute.
 *
 * `Secure` is added only when the configured site URL is `https://` — a
 * request in local `http://` dev would otherwise have a cookie the browser
 * silently refuses to store, breaking login for every contributor running
 * the panel on `http://localhost`. Every other attribute is unconditional:
 * `HttpOnly` (no client script can read the token), `SameSite=Lax` (blocks
 * the cookie being sent on cross-site form posts/fetches), `Path=/` (valid
 * for the whole app, not just the auth routes).
 */
function sessionCookie(token: string, expiresAt: Date): string {
  const maxAgeSeconds = Math.max(0, Math.round((expiresAt.getTime() - Date.now()) / 1000));
  const attrs = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (getEnvConfig().BLOGPANEL_SITE_URL.startsWith('https://')) attrs.push('Secure');
  return attrs.join('; ');
}

/**
 * A principal shape that satisfies `requireSameOrigin`'s `kind === 'user'`
 * check, used only to route the unauthenticated `login` request through the
 * exact same Origin check every other cookie-authenticated mutation gets.
 *
 * `login` cannot obtain a real principal the normal way — there is no
 * session yet, that is the entire point of the request — but it is still a
 * mutation a cross-site page can trigger with nothing more than a POST: a
 * cross-site form silently submitting an attacker's own credentials leaves
 * the victim's browser holding a session cookie for the attacker's account
 * ("login CSRF"), which SameSite=Lax alone does not stop (there is no
 * pre-existing cookie for it to withhold). This placeholder carries no real
 * identity — it exists solely to make `requireSameOrigin` evaluate the
 * Origin header on this request the same way it would for any other 'user'
 * mutation.
 */
const ANONYMOUS_MUTATION_PRINCIPAL: Principal = { kind: 'user', id: '', email: '', name: '', role: 'author' };

async function parseJsonBody(request: Request): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  try {
    return { ok: true, data: await request.json() };
  } catch {
    return { ok: false, response: jsonError('VALIDATION_ERROR', 'Request body must be valid JSON') };
  }
}

async function login(request: Request): Promise<Response> {
  const originDenied = requireSameOrigin(request, ANONYMOUS_MUTATION_PRINCIPAL);
  if (originDenied) return originDenied;

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = LoginSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }

  const { email, password } = parsed.data;
  const user = await getUserByEmail(email);

  if (!user || !user.active) {
    // See the comment on DUMMY_HASH/DUMMY_SALT above: this call's result is
    // deliberately thrown away. It exists only to spend the same scrypt work
    // a real verification would.
    verifyPassword(password, DUMMY_HASH, DUMMY_SALT);
    return invalid();
  }

  if (!verifyPassword(password, user.passwordHash, user.passwordSalt)) {
    return invalid();
  }

  const { token, expiresAt } = await createSession(String(user._id));

  // No helper in users.ts sets this single field — updateUser()'s allowlist
  // deliberately does not include it, since it is not something a caller ever
  // legitimately *asks* to change. Written directly here, the way og-image.ts
  // and other routes already touch collections outside their lib module's
  // public surface.
  const usersCol = await getCollection('nbk_users');
  await usersCol.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });

  const res = jsonSuccess(toPublicUser(user));
  res.headers.set('Set-Cookie', sessionCookie(token, expiresAt));
  return res;
}

async function logout(request: Request): Promise<Response> {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  const originDenied = requireSameOrigin(request, auth.principal);
  if (originDenied) return originDenied;

  const token = parseCookieHeader(request.headers.get('cookie'), SESSION_COOKIE_NAME);
  if (token) await revokeSession(token);

  const res = jsonSuccess({ loggedOut: true });
  // Same helper as login, with an empty token and an already-expired date —
  // Max-Age clamps to 0 — so the attributes a browser is told to clear a
  // cookie by can never drift from the ones it was set with.
  res.headers.set('Set-Cookie', sessionCookie('', new Date(0)));
  return res;
}

async function changePassword(request: Request): Promise<Response> {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  const originDenied = requireSameOrigin(request, auth.principal);
  if (originDenied) return originDenied;

  // A master key or an API token has no `nbk_users` row and therefore no
  // password to change — refused outright rather than reaching for a `.id`
  // that means something else entirely for those principal kinds (an API
  // token's own id).
  if (auth.principal.kind !== 'user') {
    return jsonError('FORBIDDEN', 'Only a team account has a password to change', 403);
  }

  const body = await parseJsonBody(request);
  if (!body.ok) return body.response;

  const parsed = ChangePasswordSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }

  const user = await getUserById(auth.principal.id);
  if (!user) return jsonError('UNAUTHORIZED', 'Session no longer valid', 401);

  if (!verifyPassword(parsed.data.currentPassword, user.passwordHash, user.passwordSalt)) {
    return jsonError('INVALID_PASSWORD', 'Current password is incorrect', 400);
  }

  await setUserPassword(String(user._id), parsed.data.newPassword);

  // Every OTHER session this user holds is revoked — the caller's own current
  // session is spared, so changing your password does not also sign you out
  // of the very request that changed it.
  const currentToken = parseCookieHeader(request.headers.get('cookie'), SESSION_COOKIE_NAME);
  await revokeAllSessionsForUser(String(user._id), currentToken ?? undefined);

  return jsonSuccess({ changed: true });
}

async function me(request: Request): Promise<Response> {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;

  // A master key or API token calling `me` has no `nbk_users` row to
  // describe. `Principal` never carries secrets for any kind, so it is safe
  // to return as-is.
  if (auth.principal.kind !== 'user') {
    return jsonSuccess(auth.principal);
  }

  const user = await getUserById(auth.principal.id);
  if (!user) return jsonError('UNAUTHORIZED', 'Session no longer valid', 401);
  return jsonSuccess(toPublicUser(user));
}

// ============================================================
// Dispatch
// ============================================================

type RouteContext = { params: { action: string } | Promise<{ action: string }> };

export async function POST(request: Request, context: RouteContext): Promise<Response> {
  try {
    const { action } = await context.params;
    switch (action) {
      case 'login':
        return await login(request);
      case 'logout':
        return await logout(request);
      case 'change-password':
        return await changePassword(request);
      default:
        return jsonError('NOT_FOUND', `Unknown auth action "${action}"`, 404);
    }
  } catch (error) {
    console.error('[blogpanel] POST /auth error:', error);
    return jsonError('INTERNAL_ERROR', 'Authentication request failed', 500);
  }
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  try {
    const { action } = await context.params;
    if (action === 'me') return await me(request);
    return jsonError('NOT_FOUND', `Unknown auth action "${action}"`, 404);
  } catch (error) {
    console.error('[blogpanel] GET /auth error:', error);
    return jsonError('INTERNAL_ERROR', 'Authentication request failed', 500);
  }
}
