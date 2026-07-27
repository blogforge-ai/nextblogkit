import { describe, it, expect } from 'vitest';
import { can, type Action, type Principal, type Role } from '../../src/lib/permissions';

const MATRIX: Record<Action, Record<Role, boolean>> = {
  'posts:create':     { admin: true,  editor: true,  author: true  },
  'posts:update:any': { admin: true,  editor: true,  author: false },
  'posts:delete':     { admin: true,  editor: true,  author: false },
  'posts:publish':    { admin: true,  editor: true,  author: true  },
  'categories:write': { admin: true,  editor: true,  author: false },
  'media:upload':     { admin: true,  editor: true,  author: true  },
  'media:delete':     { admin: true,  editor: true,  author: false },
  'settings:write':   { admin: true,  editor: false, author: false },
  'tokens:write':     { admin: true,  editor: false, author: false },
  'audit:read':       { admin: true,  editor: false, author: false },
};

const tokenAs = (role: Role): Principal => ({ kind: 'token', id: 'x', name: 'n', role });

describe('can', () => {
  for (const [action, byRole] of Object.entries(MATRIX) as [Action, Record<Role, boolean>][]) {
    for (const [role, expected] of Object.entries(byRole) as [Role, boolean][]) {
      it(`${role} ${expected ? 'may' : 'may not'} ${action}`, () => {
        expect(can(tokenAs(role), action)).toBe(expected);
      });
    }
  }

  it('grants the master key every action', () => {
    for (const action of Object.keys(MATRIX) as Action[]) {
      expect(can({ kind: 'master' }, action)).toBe(true);
    }
  });

  it('denies an unknown action rather than defaulting to allow', () => {
    expect(can(tokenAs('admin'), 'posts:teleport' as Action)).toBe(false);
  });
});
