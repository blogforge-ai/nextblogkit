import { describe, it, expect } from 'vitest';
import { createApiToken, listApiTokens } from '../../src/lib/db';
import { getDb } from '../../src/lib/db';
import { migrate } from '../../src/cli/migrate';

describe('token roles', () => {
  it('stores the role given at creation', async () => {
    const { token } = await createApiToken('Priya', 'author');
    expect(token.role).toBe('author');
  });

  it('backfills pre-1.2.0 tokens to admin, never to a lesser role', async () => {
    const db = await getDb();
    await db.collection('nbk_api_tokens').insertOne({
      name: 'legacy-pipeline',
      tokenHash: 'x'.repeat(64),
      prefix: 'nbk_abcd',
      createdAt: new Date(),
    });

    await migrate();

    const doc = await db.collection('nbk_api_tokens').findOne({ name: 'legacy-pipeline' });
    expect(doc!.role).toBe('admin');
  });

  it('leaves an already-roled token alone', async () => {
    const { token } = await createApiToken('editor-token', 'editor');
    await migrate();
    const after = await listApiTokens();
    expect(after.find((t) => String(t._id) === String(token._id))!.role).toBe('editor');
  });
});
