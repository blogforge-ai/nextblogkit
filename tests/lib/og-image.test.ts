import { describe, it, expect, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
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

describe('ensureFontConfigured', () => {
  it('honors a FONTCONFIG_FILE the consuming app already set, rather than overwriting it (docs/api.md OG section)', async () => {
    // A fresh module instance is required: `fontConfigured` is set once per
    // process and the earlier describe block above has already flipped it,
    // so re-importing the already-loaded module would just hit its early
    // return and prove nothing about the pre-existing-env-var branch.
    const previous = process.env.FONTCONFIG_FILE;
    const sentinel = path.join(tmpdir(), 'nbp-test-preexisting-fonts.conf');
    writeFileSync(
      sentinel,
      '<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig></fontconfig>'
    );
    process.env.FONTCONFIG_FILE = sentinel;

    vi.resetModules();
    try {
      const fresh = await import('../../src/lib/og-image');
      await fresh.renderOgCard(OPTS);
      // The module must not have replaced the app's own fontconfig file with
      // its own — the whole point of respecting an existing value.
      expect(process.env.FONTCONFIG_FILE).toBe(sentinel);
    } finally {
      if (previous === undefined) delete process.env.FONTCONFIG_FILE;
      else process.env.FONTCONFIG_FILE = previous;
      vi.resetModules();
    }
  });
});
