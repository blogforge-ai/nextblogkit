import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { requirePermission } from '../../src/api/middleware';

const API_DIR = join(process.cwd(), 'src', 'api');
// media-file.ts is deliberately public: it serves post images to anonymous
// readers. See the comment at the top of that file.
//
// auth.ts (Task 4) is exempt for a different, structural reason rather than
// a security one: it is one exported `POST`/`GET` per the route's own
// comment ("one file, four behaviours"), dispatching to a separate
// `login`/`logout`/`changePassword`/`me` function per action. The scan below
// slices each exported handler's OWN source text between its
// `export async function VERB` line and the next one — it cannot see into a
// function that handler merely calls, so it would never find the
// `requirePermission`/`requireSameOrigin` calls that genuinely are there, one
// call site per action, inside those un-exported functions. `login` also has
// no `requirePermission` call at all by design: signing in is not gated by
// the role permission table (there is no such thing as a role permitted to
// log in), and `logout`/`changePassword` are self-service actions gated by
// `requireAuth` alone, not by a role grant either — so this file would never
// satisfy the requirePermission scan even if the text-slicing limitation
// were fixed. `tests/api/auth.test.ts` is the direct behavioural proof for
// this file instead — both the uniform-failure guarantee and, for
// `requireSameOrigin`, that a cross-origin mutation is actually refused.
const PUBLIC_ROUTES = new Set(['media-file.ts', 'sitemap.ts', 'rss.ts', 'middleware.ts', 'auth.ts']);
const VERBS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;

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
 * Slices out exactly one exported handler's own source — from its
 * `export async function VERB` line up to (but not including) the next
 * exported handler in the file, or end of file. Scoping the check to this
 * slice, rather than the whole file, is what stops a `requirePermission`
 * call in one handler (say, POST) from making a completely different,
 * unguarded handler (say, DELETE) in the same file look guarded.
 */
function handlerBody(strippedSrc: string, verb: string): string | null {
  const startRe = new RegExp(`export async function ${verb}\\b`);
  const startMatch = startRe.exec(strippedSrc);
  if (!startMatch) return null;

  const nextRe = /export async function \w+\b/g;
  nextRe.lastIndex = startMatch.index + startMatch[0].length;
  const nextMatch = nextRe.exec(strippedSrc);
  const endIdx = nextMatch ? nextMatch.index : strippedSrc.length;

  return strippedSrc.slice(startMatch.index, endIdx);
}

describe('route enforcement', () => {
  it('every mutating route handler calls requirePermission in its own body', () => {
    const files = readdirSync(API_DIR).filter((f) => f.endsWith('.ts') && !PUBLIC_ROUTES.has(f));
    const unguarded: string[] = [];

    for (const file of files) {
      const stripped = stripComments(readFileSync(join(API_DIR, file), 'utf-8'));

      for (const verb of VERBS) {
        const body = handlerBody(stripped, verb);
        if (body === null) continue; // this file has no handler for this verb
        if (!/requirePermission\s*\(/.test(body)) {
          unguarded.push(`${file}:${verb}`);
        }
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
   * `requirePermission` check above exactly, scanning the same handler slice,
   * so a future mutating route that forgets either guard fails this suite
   * rather than shipping unnoticed. See `tests/api/csrf-wiring.test.ts` for
   * the behavioural counterpart — that the call present actually refuses a
   * cross-origin request end-to-end.
   */
  it('every mutating route handler calls requireSameOrigin in its own body', () => {
    const files = readdirSync(API_DIR).filter((f) => f.endsWith('.ts') && !PUBLIC_ROUTES.has(f));
    const unguarded: string[] = [];

    for (const file of files) {
      const stripped = stripComments(readFileSync(join(API_DIR, file), 'utf-8'));

      for (const verb of VERBS) {
        const body = handlerBody(stripped, verb);
        if (body === null) continue; // this file has no handler for this verb
        if (!/requireSameOrigin\s*\(/.test(body)) {
          unguarded.push(`${file}:${verb}`);
        }
      }
    }

    expect(unguarded).toEqual([]);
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
