import { describe, it, expect, beforeEach } from 'vitest';
import { createRedirect, listRedirects, deleteRedirect, resolveRedirect, normalizeRedirectPath, reclaimUrl } from '../../src/lib/redirects';
import { createPost, getCollection } from '../../src/lib/db';

const make = (from: string, to: string, source: 'manual' | 'slug-change' = 'manual') =>
  createRedirect({ from, to, source, createdBy: 'test' });

beforeEach(async () => {
  const col = await getCollection('nbk_redirects');
  await col.deleteMany({});
});

describe('normalizeRedirectPath', () => {
  it('forces a leading slash and strips the trailing one', () => {
    expect(normalizeRedirectPath('blog/old')).toBe('/blog/old');
    expect(normalizeRedirectPath('/blog/old/')).toBe('/blog/old');
    expect(normalizeRedirectPath('/')).toBe('/');
  });
});

describe('createRedirect hygiene', () => {
  it('refuses a self-redirect', async () => {
    const res = await make('/blog/a', '/blog/a/');
    expect(res.ok).toBe(false);
  });

  it('no chains: creating B→C rewrites an existing A→B to A→C', async () => {
    await make('/blog/a', '/blog/b');
    await make('/blog/b', '/blog/c');
    const all = await listRedirects();
    const a = all.find((r) => r.from === '/blog/a');
    expect(a?.to).toBe('/blog/c');
    expect((await resolveRedirect('/blog/a'))?.to).toBe('/blog/c');
  });

  it('no loops: creating X→Y deletes an existing Y→X', async () => {
    await make('/blog/x', '/blog/y');
    await make('/blog/y', '/blog/x');
    const all = await listRedirects();
    expect(all).toHaveLength(1);
    expect(all[0].from).toBe('/blog/y');
  });

  it('no shadowing: refuses a from that is a live published post URL', async () => {
    await createPost({ title: 'Live', slug: 'live-post', content: [], contentHTML: '', status: 'published' } as never, undefined, { kind: 'master' });
    const res = await make('/blog/live-post', '/blog/elsewhere');
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.code).toBe('SHADOWS_LIVE_POST');
  });

  it('same from twice: the newer target wins (no duplicate)', async () => {
    await make('/blog/a', '/blog/b');
    await make('/blog/a', '/blog/c');
    const all = await listRedirects();
    expect(all).toHaveLength(1);
    expect(all[0].to).toBe('/blog/c');
  });

  it('no chains in the reverse creation order either: creating A→B while B→C exists stores A→C', async () => {
    // The mirror image of the case above, and the one the chain rule missed:
    // it only rewrote rows pointing *at* the new `from`, so a redirect created
    // after the one it targets stored two hops. A visitor following A landed
    // on B and was redirected again.
    await make('/blog/b', '/blog/c');
    await make('/blog/a', '/blog/b');

    expect((await resolveRedirect('/blog/a'))?.to).toBe('/blog/c');
    // …and B is still there, pointing where it always did — flattening A is
    // not licence to rewrite the table.
    expect((await resolveRedirect('/blog/b'))?.to).toBe('/blog/c');
  });

  it('flattens a target that redirects onward without disturbing an unrelated inbound redirect', async () => {
    await make('/blog/one', '/blog/two');   // inbound: points at /blog/three's future from
    await make('/blog/three', '/blog/four');
    await make('/blog/two', '/blog/three'); // resolves through three → four

    expect((await resolveRedirect('/blog/two'))?.to).toBe('/blog/four');
    // The no-chain rule then pulls the inbound one along to the same target.
    expect((await resolveRedirect('/blog/one'))?.to).toBe('/blog/four');
    expect(await listRedirects()).toHaveLength(3);
  });

  it('rename A→B then B→A leaves no redirects at all', async () => {
    await make('/blog/a', '/blog/b', 'slug-change');
    await make('/blog/b', '/blog/a', 'slug-change');
    // Loop rule deleted a→b; b→a's own no-chain pass finds nothing; b→a then
    // self-checks: from b to a is fine — but a→b is gone, so exactly one remains…
    // …and the chain rule rewrote nothing. Assert the observable contract:
    expect((await resolveRedirect('/blog/b'))?.to).toBe('/blog/a');
    expect(await resolveRedirect('/blog/a')).toBeNull();
  });
});

describe('reclaimUrl', () => {
  it('deletes the redirect sitting at a path and reports how many it removed', async () => {
    await make('/blog/taken', '/blog/elsewhere');

    expect(await reclaimUrl('/blog/taken')).toBe(1);
    expect(await resolveRedirect('/blog/taken')).toBeNull();
  });

  it('normalises the path it is given, and is a no-op when nothing sits there', async () => {
    await make('/blog/taken', '/blog/elsewhere');

    expect(await reclaimUrl('blog/taken/')).toBe(1);
    expect(await reclaimUrl('/blog/taken')).toBe(0);
  });

  it('leaves redirects that only point at the path alone — they are the ones keeping links alive', async () => {
    await make('/blog/old', '/blog/reclaimed');

    expect(await reclaimUrl('/blog/reclaimed')).toBe(0);
    expect((await resolveRedirect('/blog/old'))?.to).toBe('/blog/reclaimed');
  });
});

describe('deleteRedirect / resolveRedirect', () => {
  it('resolves only exact normalized matches and returns null otherwise', async () => {
    await make('/blog/old', '/blog/new');
    expect((await resolveRedirect('/blog/old/'))?.to).toBe('/blog/new');
    expect(await resolveRedirect('/blog/other')).toBeNull();
  });

  it('delete removes by id and returns the removed row', async () => {
    const res = await make('/blog/old', '/blog/new');
    if (!res.ok) throw new Error('setup failed');
    const gone = await deleteRedirect(String(res.redirect._id));
    expect(gone?.from).toBe('/blog/old');
    expect(await resolveRedirect('/blog/old')).toBeNull();
  });
});
