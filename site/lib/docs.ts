import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { Marked } from 'marked';
import type { Tokens } from 'marked';
import { gfmHeadingId } from 'marked-gfm-heading-id';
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

/**
 * Highlight a fenced code block, degrading to plain-text highlighting when
 * shiki doesn't ship a grammar for the requested language (e.g. `env`).
 * A doc's code fence tag is content, not something we control — an unknown
 * or misspelled tag must never crash the render.
 */
async function highlightCode(text: string, lang: string): Promise<string> {
  try {
    return await codeToHtml(text, { lang: lang || 'text', theme: 'github-dark' });
  } catch {
    return codeToHtml(text, { lang: 'text', theme: 'github-dark' });
  }
}

export async function renderDoc(slug: string): Promise<{ title: string; html: string }> {
  const entries = listDocs();
  const entry = entries.find((d) => d.slug === slug);
  if (!entry) {
    throw new Error(`Unknown doc slug "${slug}" — expected one of: ${entries.map((d) => d.slug).join(', ')}`);
  }

  const source = readFileSync(path.join(DOCS_DIR, `${slug}.md`), 'utf-8');
  const rewritten = rewriteDocLinks(source, entries.map((d) => d.slug));

  // A fresh Marked instance per render — no global singleton to mutate, so
  // repeated calls never accumulate walkTokens hooks (marked.use() composes
  // hooks rather than replacing them, so reusing the shared `marked` export
  // across N renders would leave N stacked hooks doing redundant shiki work).
  //
  // gfmHeadingId() is passed as its own extension argument, ahead of the
  // options object below. It only touches renderer.heading and hooks.preprocess,
  // so it composes cleanly with the renderer.code override and the walkTokens
  // hook that do the shiki highlighting — marked merges extensions by method
  // name rather than replacing one extension with another.
  const renderer = new Marked(gfmHeadingId(), {
    async: true,
    async walkTokens(token) {
      if (token.type === 'code') {
        const t = token as Tokens.Code;
        t.escaped = true;
        t.text = await highlightCode(t.text, t.lang || 'text');
      }
    },
    renderer: {
      code({ text }) {
        return text; // already shiki-highlighted HTML
      },
    },
  });

  const html = await renderer.parse(rewritten);
  return { title: entry.title, html };
}
