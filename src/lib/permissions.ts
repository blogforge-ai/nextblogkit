export type Role = 'admin' | 'editor' | 'author';

/**
 * Who is making a request. A discriminated union specifically so 1.3.0 can add
 * `{ kind: 'user'; id; email; name; role }` without touching a single route —
 * the permission layer reads `role`, which every kind carries.
 *
 * `user` is a team account authenticated by session cookie (`requireAuth`'s
 * session branch, `src/api/middleware.ts`) — distinct from `token`, which is
 * a Bearer-authenticated API token. Both carry `id`/`name`/`role`; `user`
 * additionally carries `email`, the login identifier, which a token has no
 * equivalent of.
 */
export type Principal =
  | { kind: 'master' }
  | { kind: 'token'; id: string; name: string; role: Role }
  | { kind: 'user'; id: string; email: string; name: string; role: Role };

/**
 * Every action the panel can gate behind a role. This is the closed set:
 * `can()` only recognizes actions listed here, and any action absent from a
 * role's grants in `GRANTS` is refused for that role.
 */
export type Action =
  | 'posts:create' | 'posts:update:any' | 'posts:delete' | 'posts:publish'
  | 'categories:write' | 'media:upload' | 'media:delete'
  | 'settings:write' | 'tokens:write' | 'audit:read' | 'redirects:write'
  | 'users:write';

/**
 * The permission table. This is the single source of truth for what each
 * role may do — do not scatter role checks across routes.
 *
 * `author` deliberately has neither `posts:update:any` nor `posts:delete`:
 * editing an owned post is governed by `canEditPost` (Task 5), a separate
 * predicate reached only after this role check passes. Authors cannot
 * delete at all, owned or not.
 *
 * `users:write` (managing team accounts — who else can sign in, and as what
 * role) is `admin`-only, granted to neither `editor` nor `author`: it is a
 * step up from every other action here, which governs content. A non-admin
 * who could create or promote accounts could hand themselves admin through
 * a second account, making every other restriction in this table advisory.
 */
const GRANTS: Record<Role, readonly Action[]> = {
  admin: [
    'posts:create', 'posts:update:any', 'posts:delete', 'posts:publish',
    'categories:write', 'media:upload', 'media:delete',
    'settings:write', 'tokens:write', 'audit:read', 'redirects:write',
    'users:write',
  ],
  editor: [
    'posts:create', 'posts:update:any', 'posts:delete', 'posts:publish',
    'categories:write', 'media:upload', 'media:delete', 'redirects:write',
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

/**
 * The ownership predicate, deliberately separate from `can`. Role answers
 * "may this principal ever edit posts"; this answers "may they edit THIS one".
 * Collapsing the two into one condition is how you get a rule that is wrong at
 * one end (an author editing another's post) or the other (an editor blocked
 * from a post they do not own).
 *
 * Only reached once `can(principal, 'posts:update:any')` has already failed —
 * a principal whose role grants that action may edit any post regardless of
 * `ownerId`, checked first here so callers may call this alone.
 *
 * `principal.kind === 'master'` is the only remaining short-circuit, and it
 * is unreachable in practice: `can()` grants master `posts:update:any`
 * unconditionally, so a master principal always returns `true` on the line
 * above and never reaches this one. It stays only to narrow the type — every
 * other kind (`token`, and `user` since 1.3.0) carries an `id`, and both are
 * team members or automation acting as themselves, so both are eligible for
 * ownership the same way. Refusing `user` here (as an earlier version of
 * this function did, checking `!== 'token'`) meant a team-account author
 * could never edit a post they themselves created — the entire point of the
 * feature — even though `createPost` already stamps `ownerId` from any
 * principal that carries an `id`, `user` included.
 *
 * A post with no `ownerId` (every post created before this feature shipped)
 * refuses every author: the permissive reading — no owner means anyone may
 * edit — would let every author edit every pre-1.2.0 post on upgrade day,
 * defeating the feature immediately. `post.ownerId !== undefined` makes that
 * explicit rather than relying on `undefined === principal.id` happening to
 * be false.
 */
export function canEditPost(principal: Principal, post: { ownerId?: string }): boolean {
  if (can(principal, 'posts:update:any')) return true;
  if (principal.kind === 'master') return false;
  return post.ownerId !== undefined && post.ownerId === principal.id;
}
