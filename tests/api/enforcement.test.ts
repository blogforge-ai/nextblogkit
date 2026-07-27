import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { requirePermission } from '../../src/api/middleware';

const API_DIR = join(process.cwd(), 'src', 'api');
// media-file.ts is deliberately public: it serves post images to anonymous
// readers. See the comment at the top of that file.
const PUBLIC_ROUTES = new Set(['media-file.ts', 'sitemap.ts', 'rss.ts', 'middleware.ts']);

describe('route enforcement', () => {
  it('every mutating route handler calls requirePermission', () => {
    const files = readdirSync(API_DIR).filter((f) => f.endsWith('.ts') && !PUBLIC_ROUTES.has(f));
    const unguarded: string[] = [];

    for (const file of files) {
      const src = readFileSync(join(API_DIR, file), 'utf-8');
      for (const verb of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const re = new RegExp(`export async function ${verb}\\b`);
        if (re.test(src) && !src.includes('requirePermission')) {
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
