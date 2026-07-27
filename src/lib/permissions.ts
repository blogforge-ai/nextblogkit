export type Role = 'admin' | 'editor' | 'author';

/**
 * Who is making a request. A discriminated union specifically so 1.3.0 can add
 * `{ kind: 'user'; id; email; role }` without touching a single route — the
 * permission layer reads `role`, which every kind carries.
 */
export type Principal =
  | { kind: 'master' }
  | { kind: 'token'; id: string; name: string; role: Role };

/**
 * Every action the panel can gate behind a role. This is the closed set:
 * `can()` only recognizes actions listed here, and any action absent from a
 * role's grants in `GRANTS` is refused for that role.
 */
export type Action =
  | 'posts:create' | 'posts:update:any' | 'posts:delete' | 'posts:publish'
  | 'categories:write' | 'media:upload' | 'media:delete'
  | 'settings:write' | 'tokens:write' | 'audit:read';

/**
 * The permission table. This is the single source of truth for what each
 * role may do — do not scatter role checks across routes.
 *
 * `author` deliberately has neither `posts:update:any` nor `posts:delete`:
 * editing an owned post is governed by `canEditPost` (Task 5), a separate
 * predicate reached only after this role check passes. Authors cannot
 * delete at all, owned or not.
 */
const GRANTS: Record<Role, readonly Action[]> = {
  admin: [
    'posts:create', 'posts:update:any', 'posts:delete', 'posts:publish',
    'categories:write', 'media:upload', 'media:delete',
    'settings:write', 'tokens:write', 'audit:read',
  ],
  editor: [
    'posts:create', 'posts:update:any', 'posts:delete', 'posts:publish',
    'categories:write', 'media:upload', 'media:delete',
  ],
  author: ['posts:create', 'posts:publish', 'media:upload'],
};

/**
 * Default-deny: an action absent from a role's grant list is refused, so a
 * new Action added without updating GRANTS fails closed rather than open.
 * The master key (`{ kind: 'master' }`, resolved from BLOGPANEL_API_KEY)
 * always bypasses this check.
 */
export function can(principal: Principal, action: Action): boolean {
  if (principal.kind === 'master') return true;
  return GRANTS[principal.role]?.includes(action) ?? false;
}
