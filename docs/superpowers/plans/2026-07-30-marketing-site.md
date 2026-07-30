# Marketing Site Implementation Plan (blogpanel.butterblogs.com)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A fully static Next.js marketing site in `site/` that drives `npm install next-blogpanel`, rendering the repo's own docs, deployed to Vercel at blogpanel.butterblogs.com.

**Architecture:** Standalone Next.js App Router app in `site/` with `output: 'export'` — zero backend, zero env vars. The only logic is `site/lib/docs.ts`, which reads `../docs/*.md` at build time. The package is untouched.

**Tech Stack:** Next.js ^15, React ^19, TypeScript ^5, `marked` ^16 + `shiki` ^3 (build-time only), vitest ^3 for the one test file.

**Spec:** `docs/superpowers/specs/2026-07-30-marketing-site-design.md` — read it before starting any task.

## Global Constraints

- Nothing outside `site/` changes except where a task explicitly says so. The package's tests (620), build, lint, and `pnpm-lock.yaml` at the repo root must be byte-identical before and after every task — verify with `git status` before each commit.
- `site/` installs standalone: run installs as `pnpm --dir site install`. The root `pnpm-workspace.yaml` has NO `packages:` key (only `allowBuilds`), so `site/` is not a workspace member; if any install step modifies the ROOT lockfile or node_modules, stop and fix before committing.
- `site/` must never import from `../src` or depend on the `next-blogpanel` package. Its only reach outside its directory is READING `../docs/*.md` and `../assets/og/Inter-SemiBold.ttf` (Task 5 script only).
- Brand tokens, exact values: background `#0f172a`, accent `#2563eb`, font Inter. Site URL constant: `https://blogpanel.butterblogs.com`.
- Gate for every task: `pnpm --dir site build` succeeds (plus `pnpm --dir site test` once Task 2 exists). Commit messages: plain imperative sentences ending with the trailer `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`.
- Never push, never publish, never touch Vercel — deploy is a human step recorded in `site/README.md`.

## File Structure (locked in)

```
site/package.json  next.config.ts  tsconfig.json  vitest.config.ts   (Task 1)
site/app/layout.tsx  site/styles/globals.css                          (Task 1)
site/lib/docs.ts  site/tests/docs.test.ts                             (Task 2)
site/app/docs/page.tsx  site/app/docs/[slug]/page.tsx                 (Task 3)
site/app/page.tsx  site/app/copy-button.tsx                           (Task 4)
site/app/sitemap.ts  site/app/robots.ts  site/public/llms.txt         (Task 5)
site/public/og.png  site/scripts/make-og.mjs  site/README.md          (Task 5)
```

---

### Task 1: The app shell

**Files:**
- Create: `site/package.json`, `site/next.config.ts`, `site/tsconfig.json`, `site/vitest.config.ts`, `site/app/layout.tsx`, `site/app/page.tsx` (placeholder), `site/styles/globals.css`, `site/.gitignore`

**Interfaces:**
- Produces: the layout shell (header nav: Docs, GitHub, npm; footer) and the CSS custom properties every later task's markup uses: `--bg: #0f172a`, `--accent: #2563eb`, `--text: #e2e8f0`, `--muted: #94a3b8`, `--card: #1e293b`, `--border: #334155`. Class names later tasks rely on: `.container`, `.card`, `.btn`, `.btn-primary`, `.code-block`.

- [ ] **Step 1: Create the app skeleton**

`site/package.json`:

```json
{
  "name": "blogpanel-site",
  "private": true,
  "version": "0.0.0",
  "scripts": {
    "dev": "next dev",
    "build": "next build",
    "test": "vitest run"
  },
  "dependencies": {
    "next": "^15.3.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "@types/node": "^22.0.0",
    "@types/react": "^19.0.0",
    "marked": "^16.0.0",
    "shiki": "^3.0.0",
    "typescript": "^5.6.0",
    "vitest": "^3.0.0"
  }
}
```

(`marked`/`shiki` are devDependencies deliberately: they run only at build time inside server components that are statically exported.) If `pnpm --dir site install` reports a peer or version-resolution error with these ranges, adjust to the nearest resolvable majors and record the final versions in your report.

`site/next.config.ts`:

```ts
import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'export',
};

export default config;
```

`site/tsconfig.json` — Next's standard shape (`"jsx": "preserve"`, `"moduleResolution": "bundler"`, `"strict": true`, include `app`, `lib`, `next-env.d.ts`; `next build` will amend it on first run — accept its edits). `site/vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['tests/**/*.test.ts'] },
});
```

`site/.gitignore`: `node_modules/`, `.next/`, `out/`, `next-env.d.ts`.

- [ ] **Step 2: Layout and global CSS**

`site/app/layout.tsx`:

```tsx
import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import '../styles/globals.css';

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  metadataBase: new URL('https://blogpanel.butterblogs.com'),
  title: { default: 'Next BlogPanel — a drop-in blog engine for Next.js', template: '%s — Next BlogPanel' },
  description:
    'A complete, drop-in blog engine for Next.js — admin panel, block editor, SEO/AEO engine, and media, all backed by your own MongoDB.',
  openGraph: { images: ['/og.png'], siteName: 'Next BlogPanel' },
  twitter: { card: 'summary_large_image', images: ['/og.png'] },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={inter.className}>
        <header className="site-header">
          <div className="container header-inner">
            <a href="/" className="logo">Next <span>BlogPanel</span></a>
            <nav>
              <a href="/docs">Docs</a>
              <a href="https://github.com/butterblogs/next-blogpanel">GitHub</a>
              <a href="https://www.npmjs.com/package/next-blogpanel">npm</a>
            </nav>
          </div>
        </header>
        <main>{children}</main>
        <footer className="site-footer">
          <div className="container">
            <p>
              MIT licensed. Built by <a href="https://butterblogs.com">ButterBlogs</a>.{' '}
              <a href="https://github.com/butterblogs/next-blogpanel">GitHub</a> ·{' '}
              <a href="https://www.npmjs.com/package/next-blogpanel">npm</a>
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
```

`site/styles/globals.css` — the full brand stylesheet. Root tokens exactly:

```css
:root {
  --bg: #0f172a;
  --accent: #2563eb;
  --accent-hover: #1d4ed8;
  --text: #e2e8f0;
  --muted: #94a3b8;
  --card: #1e293b;
  --border: #334155;
}
```

Then: reset (`* { box-sizing: border-box; margin: 0; }`), `body { background: var(--bg); color: var(--text); }`, `.container { max-width: 72rem; margin: 0 auto; padding: 0 1.5rem; }`, header/footer bars with `border-bottom/top: 1px solid var(--border)`, link styles (`--muted`, hover `--text`; logo `span` in `--accent`), `.card { background: var(--card); border: 1px solid var(--border); border-radius: 0.75rem; padding: 1.5rem; }`, `.btn`/`.btn-primary` (accent background, white text, radius 0.5rem), `.code-block { background: #0b1120; border: 1px solid var(--border); border-radius: 0.5rem; padding: 1rem; overflow-x: auto; font-family: ui-monospace, monospace; }`, and a single `@media (max-width: 768px)` collapsing multi-column grids to one column. Write real CSS for each — no framework.

`site/app/page.tsx` placeholder for this task only (Task 4 replaces it):

```tsx
export default function Home() {
  return <div className="container"><h1>Next BlogPanel</h1></div>;
}
```

- [ ] **Step 3: Install and build**

Run: `pnpm --dir site install && pnpm --dir site build`
Expected: install creates `site/pnpm-lock.yaml` and `site/node_modules`; build succeeds with `out/` produced. Then run `git status --porcelain` — it must show ONLY `site/` paths and no change to the root `pnpm-lock.yaml`. If the root lockfile changed, the workspace assumption broke: stop, investigate (`pnpm --dir site install --ignore-workspace` is the escape hatch), and record what you did.

- [ ] **Step 4: Commit**

```bash
git add site/
git commit -m "Scaffold the static marketing site shell

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 2: The docs library

**Files:**
- Create: `site/lib/docs.ts`
- Test: `site/tests/docs.test.ts`

**Interfaces:**
- Produces (Task 3 imports these exact names from `../lib/docs`):

```ts
export interface DocEntry { slug: string; title: string }
export function listDocs(): DocEntry[];                      // sorted by title
export async function renderDoc(slug: string): Promise<{ title: string; html: string }>;
export function rewriteDocLinks(markdown: string, knownSlugs: string[]): string;  // exported for testing
export const DOCS_DIR: string;                               // resolved ../docs relative to site/
```

- [ ] **Step 1: Write the failing test**

`site/tests/docs.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { listDocs, renderDoc, rewriteDocLinks } from '../lib/docs';

describe('listDocs', () => {
  it('lists the six product docs and excludes the superpowers/ subdirectory', () => {
    const slugs = listDocs().map((d) => d.slug);
    for (const expected of ['api', 'components', 'configuration', 'storage', 'theming', 'migrating-from-nextblogkit']) {
      expect(slugs).toContain(expected);
    }
    expect(slugs.some((s) => s.includes('superpowers'))).toBe(false);
    expect(slugs.some((s) => s.endsWith('.md'))).toBe(false);
  });

  it('takes titles from each file H1', () => {
    const api = listDocs().find((d) => d.slug === 'api');
    expect(api?.title).toBe('API');
  });
});

describe('rewriteDocLinks', () => {
  const known = ['storage', 'configuration'];

  it('rewrites known .md links to site routes', () => {
    expect(rewriteDocLinks('see [Storage](storage.md)', known)).toBe('see [Storage](/docs/storage)');
    expect(rewriteDocLinks('see [Storage](./storage.md)', known)).toBe('see [Storage](/docs/storage)');
    expect(rewriteDocLinks('see [Storage](docs/storage.md)', known)).toBe('see [Storage](/docs/storage)');
  });

  it('preserves anchors and sends unknown .md files to GitHub', () => {
    expect(rewriteDocLinks('[R2](storage.md#r2)', known)).toBe('[R2](/docs/storage#r2)');
    expect(rewriteDocLinks('[X](internal-notes.md)', known)).toBe(
      '[X](https://github.com/butterblogs/next-blogpanel/blob/main/docs/internal-notes.md)'
    );
  });

  it('leaves absolute and non-md links alone', () => {
    const s = '[a](https://example.com/x.md) and [b](/blog) and ![img](shot.png)';
    expect(rewriteDocLinks(s, known)).toBe(s);
  });
});

describe('renderDoc', () => {
  it('renders a real doc to HTML with highlighted code', async () => {
    const { title, html } = await renderDoc('configuration');
    expect(title).toBe('Configuration');
    expect(html).toContain('<h2');
    expect(html).toContain('shiki');            // shiki marks its <pre> with a class
  });

  it('throws loudly for an unknown slug — the build must fail, not ship a blank page', async () => {
    await expect(renderDoc('nope')).rejects.toThrow(/nope/);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --dir site test`
Expected: FAIL — cannot resolve `../lib/docs`.

- [ ] **Step 3: Implement `site/lib/docs.ts`**

```ts
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { marked } from 'marked';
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
        const t = token as { type: 'code'; lang?: string; text: string; escaped?: boolean };
        t.escaped = true;
        (t as unknown as { text: string }).text = await codeToHtml(t.text, {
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
```

Note: `marked`'s plugin API shifted across majors — if `walkTokens`/renderer signatures differ in the installed version, adapt to that version's documented async-highlight pattern; the TESTS are the contract (highlighted `<pre>` with a shiki class, headings rendered, links rewritten), not this exact snippet.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --dir site test`
Expected: PASS (8 tests). Also confirm `pnpm --dir site build` still passes and `git status` shows only `site/` changes.

- [ ] **Step 5: Commit**

```bash
git add site/lib/docs.ts site/tests/docs.test.ts
git commit -m "Read and render the repo docs for the site

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 3: The docs pages

**Files:**
- Create: `site/app/docs/page.tsx`, `site/app/docs/[slug]/page.tsx`
- Modify: `site/styles/globals.css` (prose styles)

**Interfaces:**
- Consumes: `listDocs`, `renderDoc` from `../../lib/docs` (Task 2's exact signatures).

- [ ] **Step 1: The docs index**

`site/app/docs/page.tsx`:

```tsx
import type { Metadata } from 'next';
import { listDocs } from '../../lib/docs';

export const metadata: Metadata = {
  title: 'Documentation',
  description: 'Guides and reference for next-blogpanel: configuration, API, components, storage, theming, and migration.',
};

export default function DocsIndex() {
  return (
    <div className="container docs-index">
      <h1>Documentation</h1>
      <p className="lede">Everything ships from the same repo as the package, so these pages are always current.</p>
      <ul className="doc-list">
        {listDocs().map((doc) => (
          <li key={doc.slug} className="card">
            <a href={`/docs/${doc.slug}`}>{doc.title}</a>
          </li>
        ))}
      </ul>
    </div>
  );
}
```

- [ ] **Step 2: The doc page**

`site/app/docs/[slug]/page.tsx`:

```tsx
import type { Metadata } from 'next';
import { listDocs, renderDoc } from '../../../lib/docs';

export function generateStaticParams() {
  return listDocs().map((doc) => ({ slug: doc.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const title = listDocs().find((d) => d.slug === slug)?.title ?? slug;
  return { title, description: `${title} — next-blogpanel documentation.` };
}

export default async function DocPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { title, html } = await renderDoc(slug);
  return (
    <div className="container doc-page">
      <nav className="doc-breadcrumb"><a href="/docs">Docs</a> / {title}</nav>
      <article className="prose" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
```

(`dangerouslySetInnerHTML` is safe here: the HTML comes from the repo's own docs, trusted content rendered at build time.)

- [ ] **Step 3: Prose styles**

Append to `globals.css` a `.prose` block: heading sizes/margins, `p`/`li` line-height 1.7 in `--text`, links in `--accent`, `code` inline chips (`--card` background, radius), `pre` full-bleed scrollable (shiki emits its own background — give it padding, radius, and `overflow-x: auto`), `table` with `--border` cell borders, `blockquote` with an accent left border. Also `.doc-list` as a responsive grid of cards and `.doc-breadcrumb` in `--muted`.

- [ ] **Step 4: Build and eyeball**

Run: `pnpm --dir site build`
Expected: PASS with `out/docs/<slug>.html` (or `<slug>/index.html`) generated for all six docs. Grep one for sanity: `grep -l "shiki" site/out/docs/*/index.html 2>/dev/null || grep -l "shiki" site/out/docs/*.html` — at least one match (highlighted code shipped).

- [ ] **Step 5: Commit**

```bash
git add site/app/docs site/styles/globals.css
git commit -m "Serve the docs as static pages

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 4: The landing page

**Files:**
- Create: `site/app/copy-button.tsx`
- Modify: `site/app/page.tsx` (replace the placeholder), `site/styles/globals.css` (landing sections)

**Interfaces:**
- Consumes: layout classes from Task 1. Produces nothing later tasks need.

- [ ] **Step 1: The copy button (the one client component)**

`site/app/copy-button.tsx`:

```tsx
'use client';

import { useState } from 'react';

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="copy-btn"
      aria-label="Copy to clipboard"
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      {copied ? 'Copied!' : 'Copy'}
    </button>
  );
}
```

- [ ] **Step 2: The landing page — this copy verbatim**

`site/app/page.tsx` — structure and exact copy (JSX wrapping is yours; the words are not):

- **Hero**: h1 `A complete, drop-in blog engine for Next.js.` Sub-line: `Admin panel, block editor, SEO and AEO built in — backed by your own MongoDB. No hosted service, no accounts, no lock-in.` Install row: `.code-block` containing `npm install next-blogpanel` + `<CopyButton text="npm install next-blogpanel" />`. CTAs: `.btn-primary` "Get started" → `#quick-start`; `.btn` "Read the docs" → `/docs`.
- **Feature grid** (`<section className="features">`, six `.card`s, each h3 + one paragraph):
  1. `Block editor & admin panel` — `TipTap editor with slash commands, image uploads and How-To/FAQ blocks, plus a full admin: posts, media, categories, redirects, tokens, audit log.`
  2. `SEO that scores itself` — `Meta tags, Open Graph, Twitter cards, a linked JSON-LD entity graph, sitemap, RSS — and a 24-check scorer that grades every post before you publish.`
  3. `Built for AI answers` — `llms.txt and llms-full.txt list every published post instantly, IndexNow pings search engines on publish, and AI crawlers are welcome by default (block any bot from Settings).`
  4. `URLs that never break` — `Renaming a published post creates a 301 automatically, with no-chain, no-loop, no-shadowing rules enforced server-side — plus a manual redirect manager.`
  5. `Roles & audit` — `Tokens are admin, editor or author; authors touch only their own posts. Every change is recorded with who and when, with configurable retention.`
  6. `Your data, your storage` — `MongoDB for content, GridFS for images with zero setup, Cloudflare R2 when you want a CDN, and a public StorageProvider API for anything else.`
- **Quick-start** (`<section id="quick-start">`, four numbered steps, each a `.code-block`):
  1. `npm install next-blogpanel`
  2. `npx next-blogpanel init`
  3. `.env.local`:
     ```
     BLOGPANEL_MONGODB_URI=mongodb+srv://...
     BLOGPANEL_API_KEY=a-secret-of-at-least-32-characters
     BLOGPANEL_SITE_URL=https://yourdomain.com
     BLOGPANEL_SITE_NAME="Your Site"
     ```
  4. `npm run dev` — closing line: `Your blog is at /blog and the admin panel is at /admin/blog.`
- Landing metadata: the layout default already covers it; no per-page metadata export needed here.

- [ ] **Step 3: Landing styles**

Append to `globals.css`: `.hero` (generous vertical padding, centered, h1 clamp 2.25–3.5rem), `.install-row` (flex, code block + copy button), `.features` grid (`repeat(3, 1fr)`, 1fr under 768px), `.quick-start` list with step numbering in `--accent`, `.copy-btn` (accent border, small).

- [ ] **Step 4: Build**

Run: `pnpm --dir site build && pnpm --dir site test`
Expected: both PASS; `git status` shows only `site/`.

- [ ] **Step 5: Commit**

```bash
git add site/app site/styles/globals.css
git commit -m "Build the landing page

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 5: The site's own SEO/AEO surface, the OG card, and the deploy runbook

**Files:**
- Create: `site/app/sitemap.ts`, `site/app/robots.ts`, `site/public/llms.txt`, `site/scripts/make-og.mjs`, `site/public/og.png` (generated), `site/README.md`
- Modify: `site/app/page.tsx` (JSON-LD script)

**Interfaces:**
- Consumes: `listDocs` from `../lib/docs`; the repo's `assets/og/Inter-SemiBold.ttf` and root `node_modules/sharp` (script only, run from the repo root).

- [ ] **Step 1: sitemap and robots**

`site/app/sitemap.ts`:

```ts
import type { MetadataRoute } from 'next';
import { listDocs } from '../lib/docs';

export const dynamic = 'force-static';

const BASE = 'https://blogpanel.butterblogs.com';

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: BASE, priority: 1 },
    { url: `${BASE}/docs`, priority: 0.8 },
    ...listDocs().map((doc) => ({ url: `${BASE}/docs/${doc.slug}`, priority: 0.6 })),
  ];
}
```

`site/app/robots.ts`:

```ts
import type { MetadataRoute } from 'next';

export const dynamic = 'force-static';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/' },
    sitemap: 'https://blogpanel.butterblogs.com/sitemap.xml',
  };
}
```

- [ ] **Step 2: JSON-LD on the landing page**

In `site/app/page.tsx` add one script emitting a `@graph` of two nodes:

```tsx
const jsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebSite',
      '@id': 'https://blogpanel.butterblogs.com#website',
      url: 'https://blogpanel.butterblogs.com',
      name: 'Next BlogPanel',
    },
    {
      '@type': 'SoftwareApplication',
      name: 'next-blogpanel',
      description: 'A complete, drop-in blog engine for Next.js — admin panel, block editor, SEO/AEO engine, and media, backed by your own MongoDB.',
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'Node.js 18+',
      license: 'https://opensource.org/licenses/MIT',
      installUrl: 'https://www.npmjs.com/package/next-blogpanel',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    },
  ],
};
// in the returned JSX:
<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
```

- [ ] **Step 3: llms.txt**

`site/public/llms.txt` (static, llmstxt.org shape):

```
# Next BlogPanel

> A complete, drop-in blog engine for Next.js: admin panel, block editor, SEO and AEO engine (llms.txt, IndexNow, OG cards, JSON-LD entity graph), redirects, roles and audit — all backed by the user's own MongoDB. MIT licensed, installed as the npm package `next-blogpanel`.

## Docs

- [Configuration](https://blogpanel.butterblogs.com/docs/configuration): every option and environment variable
- [API](https://blogpanel.butterblogs.com/docs/api): route handlers, permissions, redirects, crawler surface
- [Components](https://blogpanel.butterblogs.com/docs/components): page-level and atomic React components
- [Storage](https://blogpanel.butterblogs.com/docs/storage): GridFS default, Cloudflare R2, custom providers
- [Theming](https://blogpanel.butterblogs.com/docs/theming): CSS variables and dark mode
- [Migrating from nextblogkit](https://blogpanel.butterblogs.com/docs/migrating-from-nextblogkit): upgrade path

## Install

- [npm package](https://www.npmjs.com/package/next-blogpanel)
- [GitHub repository](https://github.com/butterblogs/next-blogpanel)
```

- [ ] **Step 4: The OG card**

`site/scripts/make-og.mjs` — run FROM THE REPO ROOT (`node site/scripts/make-og.mjs`) so it can use the root's `sharp` and the bundled brand font; it writes `site/public/og.png` once, committed as an asset:

```js
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const fontDir = path.resolve('assets/og');
const conf = path.join(mkdtempSync(path.join(tmpdir(), 'og-')), 'fonts.conf');
writeFileSync(conf, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${fontDir}</dir><cachedir>${tmpdir()}/og-cache</cachedir></fontconfig>`);
process.env.FONTCONFIG_FILE = conf;

const svg = `<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg">
  <rect width="1200" height="630" fill="#0f172a"/>
  <rect width="1200" height="8" fill="#2563eb"/>
  <text x="80" y="150" font-family="Inter" font-size="30" font-weight="600" fill="#2563eb">NEXT BLOGPANEL</text>
  <text x="80" y="280" font-family="Inter" font-size="68" font-weight="600" fill="#ffffff">A complete, drop-in</text>
  <text x="80" y="360" font-family="Inter" font-size="68" font-weight="600" fill="#ffffff">blog engine for Next.js</text>
  <text x="80" y="470" font-family="Inter" font-size="30" fill="#94a3b8">npm install next-blogpanel</text>
</svg>`;

const png = await sharp(Buffer.from(svg)).png().toBuffer();
writeFileSync('site/public/og.png', png);
console.log(`wrote site/public/og.png (${png.length} bytes)`);
```

Run it, confirm the PNG is non-trivial (`> 10000` bytes) and visually correct (open it), commit the PNG and the script both.

- [ ] **Step 5: The deploy runbook**

`site/README.md`: what this is (the marketing site, static, no env vars); local commands (`pnpm --dir site install/dev/build/test` from the repo root); Vercel setup — import the GitHub repo as a new project, set **Root Directory `site/`**, framework preset Next.js, no environment variables; domain — in Vercel add `blogpanel.butterblogs.com`, then in butterblogs.com's DNS add `CNAME blogpanel → cname.vercel-dns.com`; note that the OG card is regenerated with `node site/scripts/make-og.mjs` from the repo root.

- [ ] **Step 6: Final verification**

Run: `pnpm --dir site test && pnpm --dir site build`
Expected: PASS; `site/out/` contains `sitemap.xml`, `robots.txt`, `llms.txt`, `og.png`, `index.html`, `docs/` pages. Then the package-untouched proof: `git status --porcelain` shows only `site/` paths, and from the repo root `pnpm test 2>&1 | tail -2` still reports 620 passing (nothing outside `site/` changed, so this is a formality — run it once here at the end, not per task).

- [ ] **Step 7: Commit**

```bash
git add site/
git commit -m "Give the site its own SEO surface and deploy runbook

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

## Self-Review

**Spec coverage:** §1 structure → Task 1 (shell) + file map. §2 landing → Task 4 with verbatim copy. §3 docs pipeline → Task 2 (exact contract + tests) and Task 3 (pages). §4 look → Tasks 1/3/4 CSS with exact tokens. §5 SEO/AEO → Task 5 (metadata done in Task 1's layout; sitemap/robots/JSON-LD/llms.txt/og.png in Task 5). §6 wiring → Task 1 Step 3 (standalone install verified against the root lockfile; the spec's "workspace exclusion" turned out to be unnecessary — `pnpm-workspace.yaml` has no `packages:` key, so `site/` is not a member; the verification step is the guard) + Task 5's runbook. §7 error/testing → Task 2's throw-on-unknown-slug test + every task's build gate.

**Placeholder scan:** clean. Two "adapt if the installed version differs" notes (package versions, marked plugin API) name the contract that governs the adaptation — deliberate flexibility, not placeholders.

**Type consistency:** `DocEntry`/`listDocs`/`renderDoc`/`rewriteDocLinks`/`DOCS_DIR` defined once (Task 2), consumed in Tasks 3 and 5 with the same names. CSS class names introduced in Task 1 are the ones Tasks 3-4 use. The site URL constant appears identically in layout, sitemap, robots, JSON-LD, and llms.txt.
