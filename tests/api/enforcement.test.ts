import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { requirePermission } from '../../src/api/middleware';

const API_DIR = join(process.cwd(), 'src', 'api');
// media-file.ts is deliberately public: it serves post images to anonymous
// readers. See the comment at the top of that file.
const PUBLIC_ROUTES = new Set(['media-file.ts', 'sitemap.ts', 'rss.ts', 'middleware.ts']);
const VERBS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;

/**
 * Fix round 1, Finding 1. `auth.ts` (Task 4) is exempt from the
 * `requirePermission` scan below ONLY — it is NOT in `PUBLIC_ROUTES` and IS
 * still fully subject to the `requireSameOrigin` scan, via `unguardedIn()`
 * below, which sees into its per-action delegate functions.
 *
 * The reason is a property of auth.ts's specific four actions, not a
 * property of the file: none of `login`/`logout`/`change-password`/`me`
 * correspond to an `Action` in the permission table
 * (`src/lib/permissions.ts`) — signing in, out, or changing your own
 * password are self-service actions gated by `requireAuth` alone, never by a
 * role grant. That reasoning does not generalise to a fifth action added
 * later, so it must not be a silent, permanent, whole-file exemption. The
 * "pins the exact action set" test below fails the moment a `case` is added
 * to auth.ts's `POST` dispatch, forcing whoever adds it back to this comment
 * to decide whether the new action needs `requirePermission` and, only once
 * satisfied it does not, update both this comment and that test.
 *
 * An earlier version of this fix put `auth.ts` in `PUBLIC_ROUTES` instead,
 * which silently exempted it from BOTH scans — including `requireSameOrigin`,
 * which genuinely does apply to every action here and was only failing to be
 * *detected* by the scanner, not actually missing from the route. That was a
 * durable hole: a sixth mutating case added to the switch, or one merely
 * forgetting the call, would have shipped unchecked forever, while every
 * other file in `src/api/` kept the guarantee automatically.
 * `NOT_ROLE_GATED` only ever narrows the `requirePermission` check, never
 * `requireSameOrigin`.
 */
const NOT_ROLE_GATED = new Set(['auth.ts']);

/**
 * Strips comments before scanning, so a commented-out `requirePermission(...)`
 * call — or the identifier merely mentioned in a docblock — cannot vouch for
 * a handler that no longer actually calls it. Deliberately naive (it does not
 * understand string literals); that is safe here because nothing in
 * src/api's source puts "//" or "/*" inside a string.
 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

/**
 * Every top-level `(export )?async function NAME(` declaration in
 * `strippedSrc`, in source order — the shared boundary list `handlerBody()`
 * and the delegate-detection in `unguardedIn()` both use to find where one
 * declaration ends and the next begins.
 */
function functionDecls(strippedSrc: string): { name: string; index: number; exported: boolean }[] {
  const re = /(export\s+)?async function (\w+)\s*\(/g;
  const decls: { name: string; index: number; exported: boolean }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(strippedSrc))) {
    decls.push({ name: m[2], index: m.index, exported: Boolean(m[1]) });
  }
  return decls;
}

/** Slices from `decl`'s own start to the next declaration in `decls`, or EOF. */
function sliceDecl(strippedSrc: string, decls: { index: number }[], decl: { index: number }): string {
  const next = decls.find((d) => d.index > decl.index);
  const endIdx = next ? next.index : strippedSrc.length;
  return strippedSrc.slice(decl.index, endIdx);
}

/**
 * Slices out exactly one exported handler's own source — from its
 * `export async function VERB` line up to (but not including) the next
 * function declaration in the file (exported or not), or end of file.
 * Scoping the check to this slice, rather than the whole file, is what stops
 * a `requirePermission` call in one handler (say, POST) from making a
 * completely different, unguarded handler (say, DELETE) in the same file
 * look guarded.
 */
function handlerBody(strippedSrc: string, verb: string): string | null {
  const decls = functionDecls(strippedSrc);
  const target = decls.find((d) => d.exported && d.name === verb);
  if (!target) return null;
  return sliceDecl(strippedSrc, decls, target);
}

/**
 * Fix round 1, Finding 1. Same-file, top-level `async function`s that
 * `body` calls directly by name — e.g. `src/api/auth.ts`'s `POST` calling
 * `login`/`logout`/`changePassword` from its `switch`, rather than inlining
 * every check into the exported handler itself (its own top comment explains
 * why: "one file, four behaviours"). An imported helper like `jsonError` is
 * never matched here, because it has no declaration in THIS file's own
 * `functionDecls()` list.
 */
function delegatesCalledBy(strippedSrc: string, body: string): { name: string; body: string }[] {
  const decls = functionDecls(strippedSrc);
  // Only un-exported functions count as "delegates" — an exported handler
  // never dispatches to another exported handler in this codebase, and
  // treating one as if it did would be nonsensical. This also rules out the
  // one guaranteed false match every handler's own body contains: its own
  // declaration line, `export async function POST(`, is a definition of
  // POST, not a call to it, but a naive `NAME(` scan cannot tell those apart
  // by text alone — excluding exported names entirely sidesteps that rather
  // than trying to special-case "the first match is always the self-decl".
  const declaredDelegateNames = new Set(decls.filter((d) => !d.exported).map((d) => d.name));
  const called = new Set<string>();
  const callRe = /\b([a-zA-Z_$][\w$]*)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = callRe.exec(body))) {
    if (declaredDelegateNames.has(m[1])) called.add(m[1]);
  }
  return [...called].map((name) => {
    const decl = decls.find((d) => d.name === name && !d.exported)!;
    return { name, body: sliceDecl(strippedSrc, decls, decl) };
  });
}

/**
 * Fix round 1, Finding 1. Returns the label(s) to report as unguarded for one
 * exported handler's body, checked against `guardRe`.
 *
 * Two modes, chosen so a delegating route gets PER-DELEGATE precision without
 * ever letting one delegate's guard call vouch for a sibling that lacks its
 * own (the bug an earlier version of this fix had: a combined/unioned text
 * search let `login`'s and `changePassword`'s real `requireSameOrigin` calls
 * mask `logout` having none):
 *
 * - If `guardRe` matches literally inside the handler's own text (the common
 *   case — every pre-existing route in `src/api/` inlines its guard calls
 *   directly in the exported handler body, e.g. `posts.ts`'s `POST` calling
 *   the unrelated same-file helper `categoryWarnings` changes nothing here,
 *   because the guard call is ALSO directly in `POST`'s own text) — guarded,
 *   nothing to report.
 * - Otherwise, look for same-file delegates the handler calls (`auth.ts`'s
 *   `login`/`logout`/`changePassword`) and require EACH one individually to
 *   contain the guard call in ITS OWN body. Any delegate that does not is
 *   reported by name (`file:VERB:delegateName`), so a future case added
 *   without its own call fails this suite exactly like an inlined route
 *   would — not silently covered by a sibling delegate that happens to call
 *   it. A handler with no delegates at all and no guard call in its own body
 *   is reported as `file:VERB`, exactly as before this fix.
 */
function unguardedLabels(strippedSrc: string, file: string, verb: string, guardRe: RegExp): string[] {
  const body = handlerBody(strippedSrc, verb);
  if (body === null) return [];
  if (guardRe.test(body)) return [];

  const delegates = delegatesCalledBy(strippedSrc, body);
  if (delegates.length === 0) return [`${file}:${verb}`];

  return delegates.filter((d) => !guardRe.test(d.body)).map((d) => `${file}:${verb}:${d.name}`);
}

describe('route enforcement', () => {
  it('every mutating route handler calls requirePermission in its own body (or every one of its delegates does)', () => {
    const files = readdirSync(API_DIR).filter(
      (f) => f.endsWith('.ts') && !PUBLIC_ROUTES.has(f) && !NOT_ROLE_GATED.has(f)
    );
    const unguarded: string[] = [];

    for (const file of files) {
      const stripped = stripComments(readFileSync(join(API_DIR, file), 'utf-8'));
      for (const verb of VERBS) {
        unguarded.push(...unguardedLabels(stripped, file, verb, /requirePermission\s*\(/));
      }
    }

    expect(unguarded).toEqual([]);
  });

  /**
   * Fix round 1, Finding 2 (Task 3). `requireSameOrigin` guards cookie-
   * authenticated mutations against CSRF, but only for a route that actually
   * calls it — a route that authenticates via `requireAuth` but skips this
   * call is reachable through nothing more than an ambient session cookie the
   * instant a browser holds one (Task 4 ships login). This mirrors the
   * `requirePermission` check above exactly, so a future mutating route — or
   * a future action added to auth.ts's dispatch, or an existing one that lost
   * its call — fails this suite rather than shipping unnoticed. See
   * `tests/api/csrf-wiring.test.ts` and `tests/api/auth.test.ts` for the
   * behavioural counterpart — that the call present actually refuses a
   * cross-origin request end-to-end.
   *
   * Unlike the `requirePermission` scan above, this one runs against EVERY
   * file outside `PUBLIC_ROUTES`, `auth.ts` included: every one of its four
   * actions is a mutation a cookie-carrying browser can reach, so every one
   * of them must call `requireSameOrigin`, no exemption — and, thanks to
   * `unguardedLabels()`'s per-delegate check, each one is verified on its
   * own rather than as a group.
   */
  it('every mutating route handler calls requireSameOrigin in its own body (or every one of its delegates does)', () => {
    const files = readdirSync(API_DIR).filter((f) => f.endsWith('.ts') && !PUBLIC_ROUTES.has(f));
    const unguarded: string[] = [];

    for (const file of files) {
      const stripped = stripComments(readFileSync(join(API_DIR, file), 'utf-8'));
      for (const verb of VERBS) {
        unguarded.push(...unguardedLabels(stripped, file, verb, /requireSameOrigin\s*\(/));
      }
    }

    expect(unguarded).toEqual([]);
  });

  /**
   * Fix round 1, Finding 1. Pins the exact set of actions `auth.ts` dispatches
   * `POST` to — the action set `NOT_ROLE_GATED`'s exemption comment reasons
   * about. Adding a `case` here (a fifth action) fails this test, which is
   * the point: it forces conscious re-review of whether the new action needs
   * `requirePermission` before this list — and the reasoning above it — are
   * updated to match, rather than the new action silently inheriting an
   * exemption that was only ever justified for the original three mutating
   * cases (`me`, the fourth action, is a `GET` and is not part of this scan
   * or this exemption at all).
   */
  it('pins the exact action set auth.ts dispatches POST to', () => {
    const stripped = stripComments(readFileSync(join(API_DIR, 'auth.ts'), 'utf-8'));
    const postBody = handlerBody(stripped, 'POST')!;
    const cases = [...postBody.matchAll(/case\s+'([\w-]+)'\s*:/g)].map((m) => m[1]).sort();
    expect(cases).toEqual(['change-password', 'login', 'logout'].sort());
  });
});

describe('requirePermission', () => {
  it('returns 403 when the role lacks the action', () => {
    const auth = { ok: true as const, principal: { kind: 'token' as const, id: 'x', name: 'n', role: 'author' as const } };
    const res = requirePermission(auth, 'posts:delete');
    expect(res?.status).toBe(403);
  });

  it('returns null when the role has the action', () => {
    const auth = { ok: true as const, principal: { kind: 'token' as const, id: 'x', name: 'n', role: 'author' as const } };
    expect(requirePermission(auth, 'posts:create')).toBeNull();
  });
});
