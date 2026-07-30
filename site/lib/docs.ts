import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { marked } from 'marked';
import type { Tokens } from 'marked';
import { codeToHtml } from 'shiki';

/** The repo's docs directory — same-repo means this can never drift. */
export const DOCS_DIR = path.resolve(process.cwd(), '..', 'docs');

const GITHUB_DOCS = 'https://github.com/butterblogs/next-blogpanel/blob/main/docs';

export interface DocEntry { slug: string; title: string }

export function listDocs(): DocEntry[] {
  return readdirSync(DOCS_DIR, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => {
      const slug = e.name.replace(/\.md$/, '');
      const source = readFileSync(path.join(DOCS_DIR, e.name), 'utf-8');
      const h1 = source.match(/^#\s+(.+)$/m);
      return { slug, title: h1 ? h1[1].trim() : slug };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * Markdown links ending .md become /docs/<slug> when the slug is known,
 * GitHub blob URLs when not. Absolute URLs and non-.md targets pass through.
 */
export function rewriteDocLinks(markdown: string, knownSlugs: string[]): string {
  return markdown.replace(/\]\(([^)\s]+?\.md)(#[^)]*)?\)/g, (match, target: string, anchor = '') => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return match; // absolute URL — untouched
    const slug = path.basename(target, '.md');
    if (knownSlugs.includes(slug)) return `](/docs/${slug}${anchor})`;
    return `](${GITHUB_DOCS}/${path.basename(target)}${anchor})`;
  });
}

export async function renderDoc(slug: string): Promise<{ title: string; html: string }> {
  const entries = listDocs();
  const entry = entries.find((d) => d.slug === slug);
  if (!entry) {
    throw new Error(`Unknown doc slug "${slug}" — expected one of: ${entries.map((d) => d.slug).join(', ')}`);
  }

  const source = readFileSync(path.join(DOCS_DIR, `${slug}.md`), 'utf-8');
  const rewritten = rewriteDocLinks(source, entries.map((d) => d.slug));

  marked.use({
    async: true,
    async walkTokens(token) {
      if (token.type === 'code') {
        const t = token as Tokens.Code;
        t.escaped = true;
        t.text = await codeToHtml(t.text, {
          lang: t.lang || 'text',
          theme: 'github-dark',
        });
      }
    },
    renderer: {
      code({ text }) {
        return text; // already shiki-highlighted HTML
      },
    },
  });

  const html = await marked.parse(rewritten);
  return { title: entry.title, html };
}
