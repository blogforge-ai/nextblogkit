import type { BlogPost } from './types';
import { renderBlocksToMarkdown } from '../editor/markdown';
import { absoluteUrl } from './url';

export interface LlmsOptions {
  siteName: string;
  siteUrl: string;
  basePath: string;
  summary?: string;
}

export function eligibleForLlms(post: BlogPost): boolean {
  return post.status === 'published' && !post.seo?.noIndex;
}

/**
 * Unlike og:image/JSON-LD/RSS, a missing `BLOGPANEL_SITE_URL` cannot make this
 * link disappear — llms.txt has nothing to fall back to but the link itself,
 * so a relative path is still emitted. What it must not do is emit that
 * silently: `absoluteUrl()` warns once per process (via the same guard
 * sitemap/rss rely on) when `siteUrl` is empty, and returns `undefined` in
 * that case, so the relative path below is the deliberate fallback, not the
 * default.
 */
const postUrl = (post: BlogPost, opts: LlmsOptions) => {
  const relative = `${opts.basePath}/${post.slug}`;
  return absoluteUrl(relative, opts.siteUrl, 'an llms.txt post link') ?? relative;
};

export function generateLlmsTxt(posts: BlogPost[], opts: LlmsOptions): string {
  const summary = opts.summary?.trim() || `Blog posts from ${opts.siteName}.`;
  const lines = [`# ${opts.siteName}`, '', `> ${summary}`, '', '## Posts', ''];
  for (const post of posts) {
    const note = post.seo?.metaDescription || post.excerpt || '';
    lines.push(`- [${post.title}](${postUrl(post, opts)})${note ? `: ${note}` : ''}`);
  }
  return lines.join('\n') + '\n';
}

export function generateLlmsFullTxt(posts: BlogPost[], opts: LlmsOptions): string {
  const sections: string[] = [];
  for (const post of posts) {
    let body: string;
    try {
      body = renderBlocksToMarkdown({ type: 'doc', content: post.content });
      if (!body.trim()) {
        // Same degrade as the catch below, but a different signal: nothing
        // threw, the blocks just produced no markdown. An operator should
        // hear about either — a silently empty body is how a post vanishes
        // from AI answers with no diagnostic.
        console.warn(`[blogpanel] llms-full.txt: markdown rendered empty for "${post.slug}", using plain text`);
        body = post.contentText || '';
      }
    } catch (err) {
      // Degrade, never fail the whole file for one post.
      console.warn(`[blogpanel] llms-full.txt: markdown render failed for "${post.slug}", using plain text:`, err);
      body = post.contentText || '';
    }
    const meta = [
      `URL: ${postUrl(post, opts)}`,
      post.publishedAt ? `Published: ${post.publishedAt.toISOString().slice(0, 10)}` : null,
      post.author?.name ? `Author: ${post.author.name}` : null,
    ].filter(Boolean).join('\n');
    sections.push(`# ${post.title}\n\n${meta}\n\n${body.trim()}`);
  }
  return sections.join('\n\n---\n\n') + '\n';
}
