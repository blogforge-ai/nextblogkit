import { describe, it, expect, afterEach } from 'vitest';
import { getEnvExample } from '../../src/cli/templates';
import { isR2Configured, resetEnvCache } from '../../src/lib/config';

const R2_KEYS = [
  'BLOGPANEL_R2_ACCOUNT_ID',
  'BLOGPANEL_R2_ACCESS_KEY',
  'BLOGPANEL_R2_SECRET_KEY',
  'BLOGPANEL_R2_BUCKET',
  'BLOGPANEL_R2_PUBLIC_URL',
];

/**
 * Mirrors the .env parsing in src/cli/index.ts's loadEnvFile(): skips blank
 * and commented lines, splits on the first '=', strips surrounding quotes.
 * Used here to simulate exactly what `cp .env.local.example .env.local`
 * followed by `next-blogpanel health` (or any other command) would load,
 * with zero edits from the user.
 */
function parseEnvExample(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

describe('.env.local.example generator', () => {
  const originalEnv: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    for (const key of Object.keys(originalEnv)) delete originalEnv[key];
    resetEnvCache();
  });

  it('leaves every Cloudflare R2 variable commented out', () => {
    const content = getEnvExample();
    for (const key of R2_KEYS) {
      expect(content).not.toMatch(new RegExp(`^${key}=`, 'm'));
      expect(content).toMatch(new RegExp(`^# ${key}=`, 'm'));
    }
  });

  it('a fresh, unedited copy does NOT satisfy isR2Configured() — regression guard for the zero-config default', () => {
    // Simulate `cp .env.local.example .env.local` with no edits at all.
    const parsed = parseEnvExample(getEnvExample());
    expect(Object.keys(parsed)).not.toHaveLength(0);

    for (const key of Object.keys(parsed)) {
      if (!(key in originalEnv)) originalEnv[key] = process.env[key];
    }
    Object.assign(process.env, parsed);
    resetEnvCache();

    // This is the exact regression: R2 must never look "configured" from
    // placeholder values alone, or a fresh install silently breaks every
    // image upload by picking R2 with fake credentials instead of GridFS.
    expect(isR2Configured()).toBe(false);
  });

  it('keeps the two genuinely required variables uncommented', () => {
    const content = getEnvExample();
    expect(content).toMatch(/^BLOGPANEL_MONGODB_URI=/m);
    expect(content).toMatch(/^BLOGPANEL_API_KEY=/m);
  });

  it('keeps BLOGPANEL_SITE_URL and BLOGPANEL_SITE_NAME uncommented', () => {
    // Unlike R2, there is no isR2Configured()-style gate reading these — they
    // splice directly into absolute URLs in sitemap.xml (<loc>), the RSS feed
    // (<link>, <atom:link>), and JSON-LD structured data (url/item). Leaving
    // them commented doesn't make anything "unconfigured": it makes
    // BLOGPANEL_SITE_URL fall through to config.ts's '' default, which every
    // one of those generators happily turns into a relative, spec-invalid
    // URL. A placeholder the user is nudged to replace is strictly better
    // than that, so this must stay pinned the other way from the R2 block.
    const content = getEnvExample();
    expect(content).toMatch(/^BLOGPANEL_SITE_URL=/m);
    expect(content).toMatch(/^BLOGPANEL_SITE_NAME=/m);
    expect(content).not.toMatch(/^# BLOGPANEL_SITE_URL=/m);
    expect(content).not.toMatch(/^# BLOGPANEL_SITE_NAME=/m);
  });

  it('a fresh, unedited copy yields a non-empty BLOGPANEL_SITE_URL — regression guard against silently-relative sitemap/RSS/JSON-LD URLs', () => {
    const parsed = parseEnvExample(getEnvExample());
    for (const key of Object.keys(parsed)) {
      if (!(key in originalEnv)) originalEnv[key] = process.env[key];
    }
    Object.assign(process.env, parsed);
    resetEnvCache();

    // If this were empty (e.g. because the line got commented out again),
    // generateSitemap()/generateRSSFeed()/the JSON-LD builders in
    // src/lib/seo.ts would silently emit relative URLs instead of failing
    // loudly — invalid per the sitemap protocol and schema.org.
    expect(process.env.BLOGPANEL_SITE_URL).toBeTruthy();
    expect(process.env.BLOGPANEL_SITE_URL).toMatch(/^https?:\/\//);
  });
});
