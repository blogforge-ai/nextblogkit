import { describe, it, expect, beforeEach } from 'vitest';
import { GET, PUT } from '../../src/api/settings';
import { getCollection } from '../../src/lib/db';

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

function authedRequest(method: string, body?: unknown): Request {
  const headers = new Headers({ 'content-type': 'application/json' });
  headers.set('authorization', `Bearer ${API_KEY}`);
  return new Request('http://test/api/blog/settings', {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

const SEEDED_KEY = 'a'.repeat(32);

async function settingsCollection() {
  return getCollection('nbk_settings');
}

beforeEach(async () => {
  // `migrate` is the only thing that ever writes this key, so the stored
  // document is seeded directly — a PUT could not put it there, which is the
  // property under test.
  const col = await settingsCollection();
  await col.updateOne(
    { _id: 'global' } as never,
    { $set: { indexNowKey: SEEDED_KEY, indexNowEnabled: true, llmsSummary: 'Before' } },
    { upsert: true }
  );
});

/**
 * `indexNowKey` is a credential: whoever holds it can submit URLs to search
 * engines as this site. It is deliberately absent from `BlogSettingsSchema`, so
 * `PUT` strips it — but nothing pinned that, and the whole protection is one
 * line in a schema that someone extending settings could add back by reflex.
 * These tests are that pin.
 */
describe('PUT /api/blog/settings — indexNowKey is not settable', () => {
  it('ignores a client-supplied indexNowKey and leaves the stored one alone', async () => {
    const res = await PUT(authedRequest('PUT', { indexNowKey: 'attacker' }));
    expect(res.status).toBe(200);

    const stored = await (await settingsCollection()).findOne({ _id: 'global' } as never);
    expect(stored?.indexNowKey).toBe(SEEDED_KEY);
  });

  it('applies the legitimate fields sent in the same request it strips the key from', async () => {
    // The strip must be a strip, not a rejection: the rest of the payload has
    // to land, or "silently ignored" would really mean "silently dropped it all".
    const res = await PUT(
      authedRequest('PUT', { indexNowKey: 'attacker', llmsSummary: 'After', indexNowEnabled: false })
    );
    expect(res.status).toBe(200);

    const stored = await (await settingsCollection()).findOne({ _id: 'global' } as never);
    expect(stored?.indexNowKey).toBe(SEEDED_KEY);
    expect(stored?.llmsSummary).toBe('After');
    expect(stored?.indexNowEnabled).toBe(false);
  });

  it('does not create the key either, when none is stored yet', async () => {
    await (await settingsCollection()).updateOne(
      { _id: 'global' } as never,
      { $unset: { indexNowKey: '' } }
    );

    const res = await PUT(authedRequest('PUT', { indexNowKey: 'attacker' }));
    expect(res.status).toBe(200);

    const stored = await (await settingsCollection()).findOne({ _id: 'global' } as never);
    expect(stored?.indexNowKey).toBeUndefined();
  });

  it('still returns the stored key to a reader authenticated for settings', async () => {
    // Documented behaviour (api.md#settings): GET returns it like any other
    // field. Asserted here so the read path and the write path are pinned by
    // the same file, and a future "just hide it" change is a deliberate one.
    const res = await GET(authedRequest('GET'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.indexNowKey).toBe(SEEDED_KEY);
  });
});
