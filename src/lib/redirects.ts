import { ObjectId } from 'mongodb';
import { getCollection, getPostBySlug } from './db';
import { getConfig } from './config';
import type { Redirect } from './types';

export function normalizeRedirectPath(path: string): string {
  let p = (path || '').trim();
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p;
}

const isExternal = (to: string) => /^https?:\/\//i.test(to);

export type CreateRedirectResult =
  | { ok: true; redirect: Redirect }
  | { ok: false; code: string; message: string };

export async function createRedirect(input: {
  from: string; to: string; statusCode?: 301 | 302;
  source: 'slug-change' | 'manual'; createdBy: string;
}): Promise<CreateRedirectResult> {
  const from = normalizeRedirectPath(input.from);
  const to = isExternal(input.to) ? input.to.trim() : normalizeRedirectPath(input.to);

  if (from === to) {
    return { ok: false, code: 'SELF_REDIRECT', message: `A redirect from ${from} to itself would loop forever.` };
  }

  // No shadowing: a redirect must never hide a live post. Only blog-shaped
  // paths can collide with a post URL.
  const basePath = getConfig().basePath;
  if (from.startsWith(`${basePath}/`)) {
    const slug = from.slice(basePath.length + 1);
    const live = await getPostBySlug(slug);
    if (live && live.status === 'published') {
      return {
        ok: false, code: 'SHADOWS_LIVE_POST',
        message: `${from} is the URL of the published post "${live.title}". Unpublish it or choose another path.`,
      };
    }
  }

  const col = await getCollection('nbk_redirects');

  // No loops: creating X→Y removes any existing Y→X. This runs *before* the
  // target is resolved below, and the order is the whole behaviour of a rename
  // back to a previous slug: with Y→X deleted first, X→Y is stored as asked.
  // Resolving first instead would follow Y→X and refuse X→Y as a self-redirect,
  // leaving the post's old URL pointing at a slug it no longer uses.
  await col.deleteMany({ from: to, to: from });

  // No chains, in either creation order. The rule below only rewrites rows that
  // point *at* the new `from`; a redirect created before the one it targets
  // needs the mirror image — creating A→B while B→C exists stored A→B→C, and a
  // visitor following A was redirected twice. Resolve the target through the
  // table once and store where it actually ends up. One hop is enough: this
  // rule plus the one below are what keep the table free of longer chains.
  const onward = (await col.findOne({ from: to })) as { to?: string } | null;
  const target = typeof onward?.to === 'string' ? onward.to : to;

  // Both rules above, re-run against the resolved target — a path neither of
  // them has seen. Every row this function writes satisfies both already, so
  // reaching either line means the table holds something this function did not
  // put there: a row inserted straight into MongoDB, or one left by an older
  // version. That is exactly when trusting a stored target is dangerous, so
  // the target gets checked rather than assumed: `target === from` is a loop,
  // and a `target`→`from` row is one the chain rewrite below would otherwise
  // turn into a row pointing at itself.
  if (from === target) {
    return {
      ok: false, code: 'SELF_REDIRECT',
      message: `${to} already redirects to ${from}, so a redirect from ${from} to ${to} would loop forever.`,
    };
  }
  await col.deleteMany({ from: target, to: from });

  // No chains: anything that pointed at `from` now points at the target directly.
  await col.updateMany({ to: from }, { $set: { to: target } });

  const doc = {
    from,
    to: target,
    statusCode: input.statusCode ?? (301 as const),
    source: input.source,
    createdBy: input.createdBy,
    createdAt: new Date(),
  };
  // Same `from` twice: latest wins, keyed by the unique index.
  await col.updateOne({ from }, { $set: doc }, { upsert: true });
  const stored = await col.findOne({ from });
  return { ok: true, redirect: stored as unknown as Redirect };
}

/**
 * Removes any redirect sitting *at* `path`, so a live page owns its own URL.
 * Returns how many rows were removed.
 *
 * The counterpart to the no-shadow rule in `createRedirect()`, which only runs
 * when a redirect is created and therefore only guards one of the two orders
 * these events arrive in. A redirect whose `from` is a post's URL can be
 * perfectly legal when it is written — the post is still a draft, or the URL
 * was left behind by a different post's rename — and become a redirect away
 * from live content the moment something is published there. Whatever the
 * scaffolded middleware and blog catch-all find at that path wins over the
 * post, so publishing has to take the URL back.
 *
 * Only rows whose `from` matches are touched. Rows pointing *to* `path` are
 * exactly the ones keeping old inbound links working and must survive.
 */
export async function reclaimUrl(path: string): Promise<number> {
  const col = await getCollection('nbk_redirects');
  const res = await col.deleteMany({ from: normalizeRedirectPath(path) });
  return res.deletedCount ?? 0;
}

export async function listRedirects(): Promise<Redirect[]> {
  const col = await getCollection('nbk_redirects');
  return (await col.find({}).sort({ createdAt: -1, _id: -1 }).toArray()) as unknown as Redirect[];
}

export async function deleteRedirect(id: string): Promise<Redirect | null> {
  const col = await getCollection('nbk_redirects');
  const doc = await col.findOneAndDelete({ _id: new ObjectId(id) });
  return (doc as unknown as Redirect) ?? null;
}

export async function resolveRedirect(path: string): Promise<Redirect | null> {
  const col = await getCollection('nbk_redirects');
  const doc = await col.findOne({ from: normalizeRedirectPath(path) });
  return (doc as unknown as Redirect) ?? null;
}
