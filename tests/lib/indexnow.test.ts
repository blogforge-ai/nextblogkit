import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateIndexNowKey, pingForSlugs, INDEXNOW_ENDPOINT } from '../../src/lib/indexnow';
import { getCollection } from '../../src/lib/db';
import { resetEnvCache } from '../../src/lib/config';

// BLOGPANEL_SITE_URL must be set for these tests — tests/setup.ts leaves the
// test env's siteUrl empty, so it is stubbed per-test and the env cache reset
// so getEnvConfig() re-reads it; both are undone afterward so no other test
// file sees the stub.
beforeEach(async () => {
  vi.restoreAllMocks();
  vi.stubEnv('BLOGPANEL_SITE_URL', 'https://test.example');
  resetEnvCache();
  const settings = await getCollection('nbk_settings');
  await settings.updateOne({ _id: 'global' } as never, { $set: { indexNowKey: 'k'.repeat(32), indexNowEnabled: true } }, { upsert: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe('generateIndexNowKey', () => {
  it('is 32+ hex chars and unique per call', () => {
    const a = generateIndexNowKey();
    expect(a).toMatch(/^[a-f0-9]{32,}$/);
    expect(generateIndexNowKey()).not.toBe(a);
  });
});

describe('pingForSlugs', () => {
  it('POSTs host, key, keyLocation and absolute urlList to the IndexNow endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await pingForSlugs(['hello-world']);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(INDEXNOW_ENDPOINT);
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.key).toBe('k'.repeat(32));
    expect(body.urlList[0]).toMatch(/\/blog\/hello-world$/);
    expect(body.keyLocation).toMatch(/\/indexnow\.txt$/);
  });

  it('swallows network failures — a publish must never fail on a ping', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('unreachable'); }));
    await expect(pingForSlugs(['hello'])).resolves.toBeUndefined();
  });

  it('no-ops when disabled in settings', async () => {
    const settings = await getCollection('nbk_settings');
    await settings.updateOne({ _id: 'global' } as never, { $set: { indexNowEnabled: false } });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await pingForSlugs(['hello']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no-ops when no key has been generated', async () => {
    const settings = await getCollection('nbk_settings');
    await settings.updateOne({ _id: 'global' } as never, { $unset: { indexNowKey: '' } });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await pingForSlugs(['hello']);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
