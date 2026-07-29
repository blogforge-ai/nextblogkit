import type { BlogSettings } from './types';

/**
 * Every AI crawler the Settings UI offers a toggle for. One place, so a new
 * bot is a one-line addition; settings store only overrides keyed by
 * userAgent, so extending this list changes no stored data.
 */
export const KNOWN_AI_CRAWLERS: ReadonlyArray<{ userAgent: string; label: string }> = [
  { userAgent: 'GPTBot', label: 'OpenAI — ChatGPT training & answers' },
  { userAgent: 'ClaudeBot', label: 'Anthropic — Claude training' },
  { userAgent: 'Claude-User', label: 'Anthropic — Claude on-demand fetches' },
  { userAgent: 'PerplexityBot', label: 'Perplexity' },
  { userAgent: 'Google-Extended', label: 'Google — Gemini training' },
  { userAgent: 'CCBot', label: 'Common Crawl' },
  { userAgent: 'Bytespider', label: 'ByteDance' },
  { userAgent: 'Amazonbot', label: 'Amazon' },
  { userAgent: 'meta-externalagent', label: 'Meta — AI training' },
];

const dir = (p: string) => (p.endsWith('/') ? p : `${p}/`);

export function generateRobotsTxt(
  settings: Pick<BlogSettings, 'crawlerPolicy'>,
  opts: { siteUrl: string; adminPath: string; apiPath: string }
): string {
  const lines: string[] = ['User-agent: *'];

  // Allow before Disallow: precedence is longest-match for major crawlers,
  // but emitting the carve-outs first also reads correctly to the naive
  // top-down parsers some smaller bots still use.
  lines.push(`Allow: ${dir(opts.apiPath)}og/`);
  lines.push(`Allow: ${dir(opts.apiPath)}media/file/`);
  lines.push(`Disallow: ${dir(opts.adminPath)}`);
  lines.push(`Disallow: ${dir(opts.apiPath)}`);

  // Welcome by default: only a bot explicitly blocked gets a stanza.
  for (const bot of KNOWN_AI_CRAWLERS) {
    if (settings.crawlerPolicy?.[bot.userAgent] === 'block') {
      lines.push('', `User-agent: ${bot.userAgent}`, 'Disallow: /');
    }
  }

  const base = (opts.siteUrl || '').trim().replace(/\/+$/, '');
  if (base) lines.push('', `Sitemap: ${base}${opts.apiPath}/sitemap.xml`);

  return lines.join('\n') + '\n';
}
