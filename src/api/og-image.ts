import { NextResponse } from 'next/server';
import { Binary } from 'mongodb';
import { getPostBySlug, getSettings, getCollection } from '../lib/db';
import { getEnvConfig } from '../lib/config';
import { renderOgCard, ogCardCacheKey, OG_DEFAULT_BACKGROUND, OG_DEFAULT_ACCENT } from '../lib/og-image';

export async function GET(_request: Request, context: { params: { slug: string } | Promise<{ slug: string }> }) {
  try {
    const { slug } = await context.params;
    const post = await getPostBySlug(slug);
    if (!post || post.status !== 'published') return new NextResponse(null, { status: 404 });

    const env = getEnvConfig();
    const settings = await getSettings();
    const opts = {
      title: post.title,
      siteName: env.BLOGPANEL_SITE_NAME,
      author: post.author?.name,
      date: post.publishedAt?.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }),
      background: settings.ogBackground || OG_DEFAULT_BACKGROUND,
      accent: settings.ogAccent || OG_DEFAULT_ACCENT,
    };
    const key = ogCardCacheKey(opts);

    const cache = await getCollection('nbk_og_cache');
    const hit = await cache.findOne({ _id: slug } as never);
    let png: Buffer;
    if (hit && hit.key === key) {
      png = Buffer.from((hit.png as Binary).buffer);
    } else {
      png = await renderOgCard(opts);
      await cache.updateOne({ _id: slug } as never, { $set: { key, png: new Binary(png), at: new Date() } }, { upsert: true });
    }
    return new NextResponse(new Uint8Array(png), {
      status: 200,
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400, s-maxage=86400, immutable' },
    });
  } catch (error) {
    // Degrade: a missing card must not 500 — fall back to the default OG
    // image if one is configured, else 404. Crawlers treat both correctly.
    console.warn('[blogpanel] OG card render failed:', error);
    try {
      const settings = await getSettings();
      if (settings.defaultOgImage) return NextResponse.redirect(settings.defaultOgImage, 302);
    } catch { /* fall through */ }
    return new NextResponse(null, { status: 404 });
  }
}
