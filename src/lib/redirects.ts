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

  // No loops: creating X→Y removes any existing Y→X.
  await col.deleteMany({ from: to, to: from });

  // No chains: anything that pointed at `from` now points at `to` directly.
  await col.updateMany({ to: from }, { $set: { to } });

  const doc = {
    from, to,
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
