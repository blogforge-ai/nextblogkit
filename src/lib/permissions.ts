export type Role = 'admin' | 'editor' | 'author';

/**
 * Who is making a request. A discriminated union specifically so 1.3.0 can add
 * `{ kind: 'user'; id; email; role }` without touching a single route — the
 * permission layer reads `role`, which every kind carries.
 */
export type Principal =
  | { kind: 'master' }
  | { kind: 'token'; id: string; name: string; role: Role };
