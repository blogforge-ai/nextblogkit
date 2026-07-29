import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { renderOgCard, ogCardCacheKey } from '../../src/lib/og-image';

const OPTS = { title: 'How Butter Gets Made: A Deep Dive', siteName: 'Butter Blogs', author: 'Priya', date: 'Jul 29, 2026', background: '#0f172a', accent: '#2563eb' };

describe('renderOgCard', () => {
  it('renders a real 1200×630 PNG (the fontconfig canary — if this fails on a host, see the satori note in og-image.ts)', async () => {
    const buf = await renderOgCard(OPTS);
    expect(buf.length).toBeGreaterThan(5000); // a blank/failed render is tiny
    const meta = await sharp(buf).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(630);
  });

  it('escapes XML-hostile titles', async () => {
    const buf = await renderOgCard({ ...OPTS, title: 'Salt & Butter: <the> "truth"' });
    expect((await sharp(buf).metadata()).width).toBe(1200);
  });
});

describe('ogCardCacheKey', () => {
  it('changes when the title changes and is stable otherwise', () => {
    expect(ogCardCacheKey(OPTS)).toBe(ogCardCacheKey({ ...OPTS }));
    expect(ogCardCacheKey({ ...OPTS, title: 'Different' })).not.toBe(ogCardCacheKey(OPTS));
  });
});
