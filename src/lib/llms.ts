import type { BlogPost } from './types';
import { renderBlocksToMarkdown } from '../editor/markdown';

export interface LlmsOptions {
  siteName: string;
  siteUrl: string;
  basePath: string;
  summary?: string;
}

export function eligibleForLlms(post: BlogPost): boolean {
  return post.status === 'published' && !post.seo?.noIndex;
}

const postUrl = (post: BlogPost, opts: LlmsOptions) =>
  `${opts.siteUrl.replace(/\/+$/, '')}${opts.basePath}/${post.slug}`;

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
