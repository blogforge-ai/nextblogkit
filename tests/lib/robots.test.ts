import { describe, it, expect } from 'vitest';
import { generateRobotsTxt, KNOWN_AI_CRAWLERS } from '../../src/lib/robots';

const OPTS = { siteUrl: 'https://example.com', adminPath: '/admin/blog', apiPath: '/api/blog' };

describe('generateRobotsTxt', () => {
  it('allows everything by default and disallows only admin and api', () => {
    const txt = generateRobotsTxt({}, OPTS);
    expect(txt).toContain('User-agent: *');
    expect(txt).toContain('Disallow: /admin/blog/');
    expect(txt).toContain('Disallow: /api/blog/');
    // Welcome by default: no AI bot gets its own stanza unless blocked.
    for (const bot of KNOWN_AI_CRAWLERS) {
      expect(txt).not.toContain(`User-agent: ${bot.userAgent}`);
    }
  });

  it('carves out the public asset routes so social/image crawlers can fetch og:image and media', () => {
    const txt = generateRobotsTxt({}, OPTS);
    expect(txt).toContain('Allow: /api/blog/og/');
    expect(txt).toContain('Allow: /api/blog/media/file/');
    // Allow lines must precede the Disallow they carve out of.
    expect(txt.indexOf('Allow: /api/blog/og/')).toBeLessThan(txt.indexOf('Disallow: /api/blog/'));
  });

  it('emits a Disallow: / stanza for each blocked bot', () => {
    const txt = generateRobotsTxt({ crawlerPolicy: { GPTBot: 'block', CCBot: 'block' } }, OPTS);
    expect(txt).toContain('User-agent: GPTBot\nDisallow: /');
    expect(txt).toContain('User-agent: CCBot\nDisallow: /');
    expect(txt).not.toContain('User-agent: ClaudeBot');
  });

  it('an explicit allow entry produces no stanza (allow is the default)', () => {
    const txt = generateRobotsTxt({ crawlerPolicy: { GPTBot: 'allow' } }, OPTS);
    expect(txt).not.toContain('User-agent: GPTBot');
  });

  it('references the sitemap absolutely, and omits the line when siteUrl is empty', () => {
    expect(generateRobotsTxt({}, OPTS)).toContain('Sitemap: https://example.com/api/blog/sitemap.xml');
    expect(generateRobotsTxt({}, { ...OPTS, siteUrl: '' })).not.toContain('Sitemap:');
  });

  it('KNOWN_AI_CRAWLERS covers the majors', () => {
    const agents = KNOWN_AI_CRAWLERS.map((b) => b.userAgent);
    for (const expected of ['GPTBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended', 'CCBot']) {
      expect(agents).toContain(expected);
    }
  });
});
