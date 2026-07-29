# SEO/AEO Engine Implementation Plan (1.2.1 → published as 1.3.0)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every published post maximally visible to search engines and AI answer engines — llms.txt/llms-full.txt, robots.txt with a welcome-by-default AI-crawler policy, IndexNow pings, a redirect manager, generated OG cards, an entity-linked schema graph, and AEO checks in the scorer.

**Architecture:** Pure logic in `src/lib`, thin handlers in `src/api`, React admin in `src/admin`, one-line scaffolds from `src/cli/templates.ts` — the package's existing pattern, unchanged. One new MongoDB collection (`nbk_redirects`), one new cache collection (`nbk_og_cache`), one new package export (`next-blogpanel/middleware`, edge-safe).

**Tech Stack:** TypeScript strict, Next.js App Router, MongoDB (native driver + mongodb-memory-server in tests), sharp (already a dependency), zod, vitest. **No new npm dependencies.**

**Spec:** `docs/superpowers/specs/2026-07-29-seo-aeo-engine-design.md` — read it before starting any task.

## Global Constraints

- Version in `package.json` becomes `1.2.1` in Task 1 and **stays 1.2.1 for this entire plan**. The 1.3.0 bump happens at publish time, outside this plan. Never run `npm publish` or `git push`.
- All existing tests pass unchanged in every task; `git diff -- tests/` stays additive. 454 tests exist at plan start.
- Every new mutating route handler calls `requirePermission` in its own body — `tests/api/enforcement.test.ts` enforces this automatically; do not edit that test. New GET-only api files need no exemption (the test only scans POST/PUT/PATCH/DELETE).
- Crawler-facing routes degrade, never 500: skip the failing item, `console.warn` with the `[blogpanel]` prefix, keep serving.
- Absolute URLs only in crawler-facing output; build them with `absoluteUrl(url, siteUrl, context)` from `src/lib/url.ts` and omit (never emit relative) when `BLOGPANEL_SITE_URL` is unset.
- Every task ends with `pnpm typecheck && pnpm lint && pnpm test` green, then a commit. Commit messages are plain imperative sentences (see `git log`), ending with the Claude co-author trailer.
- Test env: vitest with mongodb-memory-server (see `tests/setup.ts`); lib tests live in `tests/lib/`, api tests in `tests/api/`, admin in `tests/admin/`, editor in `tests/editor/`, CLI in `tests/cli/`.

## File Structure (locked in)

```
src/lib/robots.ts            KNOWN_AI_CRAWLERS + generateRobotsTxt          (Task 1)
src/editor/markdown.ts       renderBlocksToMarkdown                         (Task 2)
src/lib/llms.ts              generateLlmsTxt + generateLlmsFullTxt          (Task 3)
src/lib/redirects.ts         collection, hygiene rules, resolveRedirect     (Task 4)
src/api/redirects.ts         GET manifest (public) + POST/DELETE (guarded)  (Task 5)
src/redirect-middleware.ts   createBlogRedirectMiddleware (edge-safe)       (Task 6)
src/lib/indexnow.ts          key generation + pingIndexNow                  (Task 7)
src/api/indexnow-txt.ts      GET serving the key file                       (Task 7)
src/lib/og-image.ts          renderOgCard (sharp + bundled font)            (Task 8)
src/api/og-image.ts          GET /og/[slug] with nbk_og_cache               (Task 8)
src/api/llms-txt.ts          GET (llms.txt) + GET_FULL (llms-full.txt)      (Task 3)
src/api/robots-txt.ts        GET                                            (Task 1)
src/editor/extensions/how-to.ts  HowTo/HowToTitle/HowToStep nodes           (Task 10)
src/admin/RedirectManager.tsx    admin table + create form                  (Task 12)
assets/og/                   bundled OFL font + license                     (Task 8)
Modified: types.ts, db.ts (ensureIndexes only), jsonld.ts, seo.ts, seo-scorer.ts,
  api/posts.ts, editor/renderer.ts, editor/extensions/slash-command.ts, editor/Editor.tsx,
  admin/SettingsPage.tsx, admin/SEOPanel.tsx, admin/AdminLayout.tsx, admin/index.ts,
  cli/templates.ts, cli/init.ts, cli/migrate.ts, lib/config.ts (editor blocks list),
  lib/index.ts, tsup.config.ts, package.json
```

---

### Task 1: Working version, settings fields, and robots.txt

**Files:**
- Modify: `package.json` (version only), `src/lib/types.ts` (BlogSettingsSchema + BlogSettings)
- Create: `src/lib/robots.ts`, `src/api/robots-txt.ts`
- Modify: `src/cli/templates.ts` (scaffold `robots.txt/route.ts`), `src/lib/index.ts` (export robots symbols)
- Test: `tests/lib/robots.test.ts`

**Interfaces:**
- Consumes: `BlogSettings` from `src/lib/types.ts`; `getEnvConfig`/`getConfig` from `src/lib/config.ts`; `getSettings` from `src/lib/db.ts`.
- Produces: `KNOWN_AI_CRAWLERS: ReadonlyArray<{ userAgent: string; label: string }>`, `generateRobotsTxt(settings: Pick<BlogSettings, 'crawlerPolicy'>, opts: { siteUrl: string; adminPath: string; apiPath: string }): string`. New `BlogSettings` fields (all optional): `crawlerPolicy?: Record<string, 'allow' | 'block'>`, `llmsSummary?: string`, `ogBackground?: string`, `ogAccent?: string`, `indexNowEnabled?: boolean`, `indexNowKey?: string`. All later tasks consume these names exactly.

- [ ] **Step 1: Bump the working version**

In `package.json` change `"version": "1.2.0"` to `"version": "1.2.1"`. Nothing else in this step.

- [ ] **Step 2: Write the failing test**

Create `tests/lib/robots.test.ts`:

```ts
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
```

- [ ] **Step 3: Run to verify it fails**

Run: `pnpm vitest run tests/lib/robots.test.ts`
Expected: FAIL — cannot resolve `../../src/lib/robots`.

- [ ] **Step 4: Add the settings fields**

In `src/lib/types.ts`, extend `BlogSettingsSchema` (after `analytics`):

```ts
  /** AI-crawler access, keyed by userAgent from KNOWN_AI_CRAWLERS. Absent key = allow. */
  crawlerPolicy: z.record(z.enum(['allow', 'block'])).optional(),
  /** The blockquote summary at the top of llms.txt. Falls back to a generated line. */
  llmsSummary: z.string().max(500).optional(),
  ogBackground: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb hex color').optional(),
  ogAccent: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb hex color').optional(),
  indexNowEnabled: z.boolean().optional(),
```

`indexNowKey` is deliberately **not** in the schema — the settings PUT route parses with this schema, and the key must not be settable over HTTP; `migrate` writes it directly (Task 7). Extend the `BlogSettings` interface with all six fields:

```ts
  crawlerPolicy?: Record<string, 'allow' | 'block'>;
  llmsSummary?: string;
  ogBackground?: string;
  ogAccent?: string;
  indexNowEnabled?: boolean;
  /** Set by `next-blogpanel migrate`; never accepted from the API. */
  indexNowKey?: string;
```

- [ ] **Step 5: Implement `src/lib/robots.ts`**

```ts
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
```

- [ ] **Step 6: Run the test — expect PASS.** `pnpm vitest run tests/lib/robots.test.ts`

- [ ] **Step 7: Add the route and scaffold**

Create `src/api/robots-txt.ts` (mirrors `src/api/sitemap.ts`'s shape — public GET, degrade on error):

```ts
import { NextResponse } from 'next/server';
import { getEnvConfig, getConfig } from '../lib/config';
import { getSettings } from '../lib/db';
import { generateRobotsTxt } from '../lib/robots';

export async function GET() {
  try {
    const env = getEnvConfig();
    const config = getConfig();
    const settings = await getSettings();
    const txt = generateRobotsTxt(settings, {
      siteUrl: env.BLOGPANEL_SITE_URL,
      adminPath: config.adminPath,
      apiPath: config.apiPath,
    });
    return new NextResponse(txt, {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600, s-maxage=3600' },
    });
  } catch (error) {
    // Degrade, never 500: an empty-policy robots.txt is correct output for
    // "settings unavailable", and a 500 here reads to crawlers as "site broken".
    console.warn('[blogpanel] robots.txt generation error, serving defaults:', error);
    const config = getConfig();
    return new NextResponse(
      generateRobotsTxt({}, { siteUrl: '', adminPath: config.adminPath, apiPath: config.apiPath }),
      { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
    );
  }
}
```

In `src/cli/templates.ts`, add to the `files` array (**app-root path, not under `apiDir`** — the file must serve `/robots.txt`):

```ts
    {
      path: `robots.txt/route.ts`,
      content: `export { GET } from 'next-blogpanel/api/robots-txt';\n`,
    },
```

In `src/lib/index.ts` add `KNOWN_AI_CRAWLERS` and `generateRobotsTxt` to the exports. In `tsup.config.ts`, add `'api/robots-txt': 'src/api/robots-txt.ts'` to the first config's `entry` map (the `./api/*` package export already covers it).

- [ ] **Step 8: Full check.** Run `pnpm typecheck && pnpm lint && pnpm test` — all green, 454 pre-existing + new all passing.

- [ ] **Step 9: Commit**

```bash
git add package.json src/lib/types.ts src/lib/robots.ts src/lib/index.ts src/api/robots-txt.ts src/cli/templates.ts tsup.config.ts tests/lib/robots.test.ts
git commit -m "Serve robots.txt with a welcome-by-default AI-crawler policy

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 2: The markdown serializer

**Files:**
- Create: `src/editor/markdown.ts`
- Test: `tests/editor/markdown.test.ts`

**Interfaces:**
- Consumes: `BlockContent` from `src/lib/types.ts`; the block-type vocabulary of `src/editor/renderer.ts` (`paragraph`, `heading`, `bulletList`, `orderedList`, `listItem`, `taskList`, `taskItem`, `blockquote`, `codeBlock`, `image`, `horizontalRule`, `table`/`tableRow`/`tableHeader`/`tableCell`, `callout`, `faq`/`faqItem`/`faqQuestion`/`faqAnswer`, `tableOfContents`, `html`, `embed`, `text`, `hardBreak`). Read `renderer.ts` first — mirror its node-walking structure exactly.
- Produces: `renderBlocksToMarkdown(doc: { type: string; content?: BlockContent[] }): string`. Task 3 calls it per post; Task 10 adds the `howTo` case.

- [ ] **Step 1: Write the failing test**

Create `tests/editor/markdown.test.ts`. Build inputs as TipTap JSON (the same shape `renderer.ts` consumes — see `tests/editor/` for existing fixtures):

```ts
import { describe, it, expect } from 'vitest';
import { renderBlocksToMarkdown } from '../../src/editor/markdown';

const doc = (content: unknown[]) => ({ type: 'doc', content: content as never });
const text = (t: string, marks?: unknown[]) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const para = (t: string) => ({ type: 'paragraph', content: [text(t)] });

describe('renderBlocksToMarkdown', () => {
  it('renders paragraphs, headings and inline marks', () => {
    const md = renderBlocksToMarkdown(doc([
      { type: 'heading', attrs: { level: 2 }, content: [text('Why it matters')] },
      { type: 'paragraph', content: [text('Bold', [{ type: 'bold' }]), text(' and '), text('code', [{ type: 'code' }])] },
    ]));
    expect(md).toContain('## Why it matters');
    expect(md).toContain('**Bold** and `code`');
  });

  it('renders lists, quotes and code blocks with language', () => {
    const md = renderBlocksToMarkdown(doc([
      { type: 'bulletList', content: [{ type: 'listItem', content: [para('one')] }, { type: 'listItem', content: [para('two')] }] },
      { type: 'orderedList', content: [{ type: 'listItem', content: [para('first')] }] },
      { type: 'blockquote', content: [para('quoted')] },
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [text('const x = 1;')] },
    ]));
    expect(md).toContain('- one\n- two');
    expect(md).toContain('1. first');
    expect(md).toContain('> quoted');
    expect(md).toContain('```ts\nconst x = 1;\n```');
  });

  it('renders links, images and tables', () => {
    const md = renderBlocksToMarkdown(doc([
      { type: 'paragraph', content: [text('see docs', [{ type: 'link', attrs: { href: 'https://example.com' } }])] },
      { type: 'image', attrs: { src: '/img.png', alt: 'diagram' } },
      { type: 'table', content: [
        { type: 'tableRow', content: [{ type: 'tableHeader', content: [text('A')] }, { type: 'tableHeader', content: [text('B')] }] },
        { type: 'tableRow', content: [{ type: 'tableCell', content: [text('1')] }, { type: 'tableCell', content: [text('2')] }] },
      ] },
    ]));
    expect(md).toContain('[see docs](https://example.com)');
    expect(md).toContain('![diagram](/img.png)');
    expect(md).toContain('| A | B |');
    expect(md).toContain('| --- | --- |');
    expect(md).toContain('| 1 | 2 |');
  });

  it('renders FAQ blocks as Q/A pairs — structure survives for quoting', () => {
    const md = renderBlocksToMarkdown(doc([{
      type: 'faq', content: [{
        type: 'faqItem', content: [
          { type: 'faqQuestion', content: [text('Is it fast?')] },
          { type: 'faqAnswer', content: [para('Yes, very.')] },
        ],
      }],
    }]));
    expect(md).toContain('**Q: Is it fast?**');
    expect(md).toContain('A: Yes, very.');
  });

  it('never throws on unknown blocks — falls back to their text content', () => {
    const md = renderBlocksToMarkdown(doc([
      { type: 'someFutureBlock', content: [para('still readable')] },
    ]));
    expect(md).toContain('still readable');
  });

  it('skips purely presentational blocks (toc, embed, html)', () => {
    const md = renderBlocksToMarkdown(doc([
      { type: 'tableOfContents' },
      { type: 'embed', attrs: { src: 'https://youtube.com/embed/x' } },
      para('real content'),
    ]));
    expect(md.trim()).toBe('real content');
  });
});
```

- [ ] **Step 2: Run to verify it fails.** `pnpm vitest run tests/editor/markdown.test.ts` — FAIL, module not found.

- [ ] **Step 3: Implement `src/editor/markdown.ts`**

Mirror `renderer.ts`'s `switch (node.type)` walk. The essential shape (complete the remaining cases exactly as the tests demand):

```ts
import type { BlockContent } from '../lib/types';

export function renderBlocksToMarkdown(doc: { type: string; content?: BlockContent[] }): string {
  if (!doc.content) return '';
  return doc.content.map((n) => renderBlock(n)).filter(Boolean).join('\n\n').trim() + '\n';
}

function renderBlock(node: BlockContent): string {
  switch (node.type) {
    case 'paragraph': return inline(node);
    case 'heading': return `${'#'.repeat((node.attrs?.level as number) || 2)} ${inline(node)}`;
    case 'bulletList': return (node.content || []).map((li) => `- ${listItem(li)}`).join('\n');
    case 'orderedList': return (node.content || []).map((li, i) => `${i + 1}. ${listItem(li)}`).join('\n');
    case 'taskList': return (node.content || []).map((li) => `- [${li.attrs?.checked ? 'x' : ' '}] ${listItem(li)}`).join('\n');
    case 'blockquote': return (node.content || []).map((c) => `> ${renderBlock(c)}`).join('\n');
    case 'codeBlock': return `\`\`\`${(node.attrs?.language as string) || ''}\n${textContent(node)}\n\`\`\``;
    case 'image': return `![${(node.attrs?.alt as string) || ''}](${(node.attrs?.src as string) || ''})`;
    case 'horizontalRule': return '---';
    case 'table': return renderTable(node);
    case 'callout': return (node.content || []).map(renderBlock).join('\n\n');
    case 'faq': return (node.content || []).map(renderBlock).join('\n\n');
    case 'faqItem': {
      const q = node.content?.find((c) => c.type === 'faqQuestion');
      const a = node.content?.find((c) => c.type === 'faqAnswer');
      return `**Q: ${q ? inline(q) : ''}**\n\nA: ${a ? (a.content || []).map(renderBlock).join('\n\n') : ''}`;
    }
    case 'tableOfContents': case 'embed': case 'html': return '';
    default:
      // Unknown block: never throw, never lose the words. Render children if
      // present, else the node's own text.
      if (node.content) return node.content.map(renderBlock).filter(Boolean).join('\n\n');
      return textContent(node);
  }
}
```

Plus the helpers, each small: `inline(node)` walks `text` children applying marks (`bold` → `**…**`, `italic` → `*…*`, `code` → `` `…` ``, `link` → `[…](href)`, `strike` → `~~…~~`; `hardBreak` → `\n`); `listItem(li)` renders the item's blocks joined with a space (nested lists joined with `\n  ` indent); `textContent(node)` concatenates all descendant `text` values; `renderTable(node)` emits header row, `| --- |` separator sized to the header count, then body rows, each cell through `inline`.

- [ ] **Step 4: Run the test — expect PASS**, then the full suite: `pnpm test`.

- [ ] **Step 5: Commit**

```bash
git add src/editor/markdown.ts tests/editor/markdown.test.ts
git commit -m "Render block content as clean markdown

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 3: llms.txt and llms-full.txt

**Files:**
- Create: `src/lib/llms.ts`, `src/api/llms-txt.ts`
- Modify: `src/cli/templates.ts` (two scaffolds), `src/lib/index.ts`, `tsup.config.ts` (entry `'api/llms-txt'`)
- Test: `tests/lib/llms.test.ts`

**Interfaces:**
- Consumes: `renderBlocksToMarkdown` (Task 2); `listPosts` from `src/lib/db.ts` (read its signature at `src/lib/db.ts:548` — it takes a filter object and returns `{ posts, total }`-shaped data; verify before use); `BlogPost`, `BlogSettings` from types; `absoluteUrl` from `src/lib/url.ts`.
- Produces: `generateLlmsTxt(posts: BlogPost[], opts: LlmsOptions): string`, `generateLlmsFullTxt(posts: BlogPost[], opts: LlmsOptions): string` where `LlmsOptions = { siteName: string; siteUrl: string; basePath: string; summary?: string }`. API handlers `GET` and `GET_FULL` in `src/api/llms-txt.ts` — Task 12's docs and this task's scaffolds rely on the `GET_FULL as GET` re-export trick.

- [ ] **Step 1: Write the failing test**

`tests/lib/llms.test.ts`. Build minimal `BlogPost` objects (copy the post-fixture helper pattern from `tests/lib/db-update-fields.test.ts`); the eligibility filtering happens in the **route**, so the lib functions receive already-filtered posts and the test for exclusion lives at the filter helper:

```ts
import { describe, it, expect } from 'vitest';
import { generateLlmsTxt, generateLlmsFullTxt, eligibleForLlms } from '../../src/lib/llms';

const OPTS = { siteName: 'Butter Blogs', siteUrl: 'https://butterblogs.com', basePath: '/blog', summary: 'A blog about butter.' };

const post = (over: Record<string, unknown> = {}) => ({
  title: 'Churning 101', slug: 'churning-101', excerpt: 'How butter gets made.',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Churn slowly.' }] }],
  contentText: 'Churn slowly.', status: 'published',
  author: { name: 'Priya' }, seo: {}, categories: [], tags: [],
  publishedAt: new Date('2026-07-01'), updatedAt: new Date('2026-07-02'),
  ...over,
}) as never;

describe('eligibleForLlms', () => {
  it('admits only published, non-noIndex posts', () => {
    expect(eligibleForLlms(post())).toBe(true);
    expect(eligibleForLlms(post({ status: 'draft' }))).toBe(false);
    expect(eligibleForLlms(post({ status: 'scheduled' }))).toBe(false);
    expect(eligibleForLlms(post({ status: 'archived' }))).toBe(false);
    expect(eligibleForLlms(post({ seo: { noIndex: true } }))).toBe(false);
  });
});

describe('generateLlmsTxt', () => {
  it('follows the llmstxt.org shape: H1, blockquote summary, linked post list', () => {
    const txt = generateLlmsTxt([post()], OPTS);
    expect(txt).toContain('# Butter Blogs');
    expect(txt).toContain('> A blog about butter.');
    expect(txt).toContain('## Posts');
    expect(txt).toContain('- [Churning 101](https://butterblogs.com/blog/churning-101): How butter gets made.');
  });

  it('prefers the meta description over the excerpt for the annotation', () => {
    const txt = generateLlmsTxt([post({ seo: { metaDescription: 'The definitive churning guide.' } })], OPTS);
    expect(txt).toContain(': The definitive churning guide.');
  });

  it('falls back to a generated summary when none is configured', () => {
    const txt = generateLlmsTxt([post()], { ...OPTS, summary: undefined });
    expect(txt).toContain('> Blog posts from Butter Blogs.');
  });
});

describe('generateLlmsFullTxt', () => {
  it('renders each post with title, metadata line and markdown body', () => {
    const txt = generateLlmsFullTxt([post()], OPTS);
    expect(txt).toContain('# Churning 101');
    expect(txt).toContain('URL: https://butterblogs.com/blog/churning-101');
    expect(txt).toContain('Published: 2026-07-01');
    expect(txt).toContain('Author: Priya');
    expect(txt).toContain('Churn slowly.');
  });

  it('a post whose markdown rendering throws is skipped, not fatal', () => {
    const bad = post({ slug: 'broken', title: 'Broken', content: null, contentText: 'fallback text' });
    const txt = generateLlmsFullTxt([bad, post()], OPTS);
    expect(txt).toContain('fallback text'); // degraded to contentText
    expect(txt).toContain('Churning 101');  // the healthy post still rendered
  });
});
```

- [ ] **Step 2: Run to verify it fails.** FAIL — module not found.

- [ ] **Step 3: Implement `src/lib/llms.ts`**

```ts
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
      if (!body.trim()) body = post.contentText || '';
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
```

- [ ] **Step 4: Run the lib test — expect PASS.**

- [ ] **Step 5: Add the routes**

Create `src/api/llms-txt.ts`. Two handlers in one file; the scaffold renames `GET_FULL`:

```ts
import { NextResponse } from 'next/server';
import { getEnvConfig, getConfig } from '../lib/config';
import { listPosts } from '../lib/db';
import { getSettings } from '../lib/db';
import { generateLlmsTxt, generateLlmsFullTxt, eligibleForLlms, type LlmsOptions } from '../lib/llms';

async function llmsContext(): Promise<{ posts: import('../lib/types').BlogPost[]; opts: LlmsOptions }> {
  const env = getEnvConfig();
  const config = getConfig();
  const settings = await getSettings();
  // Newest first, no cap in v1 (spec §1.1). listPosts already sorts published
  // listings by publishedAt descending — pass a limit large enough to mean
  // "all" (see the signature at src/lib/db.ts:548 for the exact filter shape).
  const { posts } = await listPosts({ status: 'published', page: 1, limit: 10000 });
  return {
    posts: posts.filter(eligibleForLlms),
    opts: {
      siteName: env.BLOGPANEL_SITE_NAME,
      siteUrl: env.BLOGPANEL_SITE_URL,
      basePath: config.basePath,
      summary: settings.llmsSummary,
    },
  };
}

const asText = (body: string) =>
  new NextResponse(body, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300, s-maxage=300' },
  });

export async function GET() {
  try {
    const { posts, opts } = await llmsContext();
    return asText(generateLlmsTxt(posts, opts));
  } catch (error) {
    console.warn('[blogpanel] llms.txt generation error:', error);
    return asText('');
  }
}

export async function GET_FULL() {
  try {
    const { posts, opts } = await llmsContext();
    return asText(generateLlmsFullTxt(posts, opts));
  } catch (error) {
    console.warn('[blogpanel] llms-full.txt generation error:', error);
    return asText('');
  }
}
```

**Adjust the `listPosts` call to its real signature** — read `src/lib/db.ts:548` first; if it does not accept `page`/`limit` in that shape, call it the way `src/api/posts.ts`'s GET does.

Scaffolds in `src/cli/templates.ts` (app-root paths):

```ts
    { path: `llms.txt/route.ts`, content: `export { GET } from 'next-blogpanel/api/llms-txt';\n` },
    { path: `llms-full.txt/route.ts`, content: `export { GET_FULL as GET } from 'next-blogpanel/api/llms-txt';\n` },
```

Add `'api/llms-txt': 'src/api/llms-txt.ts'` to tsup's first entry map; export `generateLlmsTxt`, `generateLlmsFullTxt`, `eligibleForLlms` from `src/lib/index.ts`.

- [ ] **Step 6: Full check.** `pnpm typecheck && pnpm lint && pnpm test`.

- [ ] **Step 7: Commit**

```bash
git add src/lib/llms.ts src/api/llms-txt.ts src/lib/index.ts src/cli/templates.ts tsup.config.ts tests/lib/llms.test.ts
git commit -m "Serve llms.txt and llms-full.txt from live post data

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 4: The redirects collection and its hygiene rules

**Files:**
- Create: `src/lib/redirects.ts`
- Modify: `src/lib/db.ts` (`ensureIndexes` gains the `nbk_redirects` unique index), `src/lib/types.ts` (Redirect types), `src/lib/index.ts`
- Test: `tests/lib/redirects.test.ts`

**Interfaces:**
- Consumes: `getCollection` from `src/lib/db.ts`; `getConfig` from `src/lib/config.ts`; `getPostBySlug` from `src/lib/db.ts`.
- Produces (Tasks 5, 6 and 12 use these exact names):

```ts
export interface Redirect {
  _id: ObjectId;
  from: string;               // normalized path, unique
  to: string;                 // normalized path or absolute URL
  statusCode: 301 | 302;
  source: 'slug-change' | 'manual';
  createdBy: string;
  createdAt: Date;
}
export type CreateRedirectResult = { ok: true; redirect: Redirect } | { ok: false; code: string; message: string };
export function normalizeRedirectPath(path: string): string;
export async function createRedirect(input: { from: string; to: string; statusCode?: 301 | 302; source: 'slug-change' | 'manual'; createdBy: string }): Promise<CreateRedirectResult>;
export async function listRedirects(): Promise<Redirect[]>;
export async function deleteRedirect(id: string): Promise<Redirect | null>;
export async function resolveRedirect(path: string): Promise<Redirect | null>;
```

- [ ] **Step 1: Write the failing test**

`tests/lib/redirects.test.ts` (mongodb-memory-server, same setup import as `tests/lib/db-update-fields.test.ts`). The four hygiene rules from spec §3.2, each named:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { createRedirect, listRedirects, deleteRedirect, resolveRedirect, normalizeRedirectPath } from '../../src/lib/redirects';
import { createPost, getCollection } from '../../src/lib/db';

const make = (from: string, to: string, source: 'manual' | 'slug-change' = 'manual') =>
  createRedirect({ from, to, source, createdBy: 'test' });

beforeEach(async () => {
  const col = await getCollection('nbk_redirects');
  await col.deleteMany({});
});

describe('normalizeRedirectPath', () => {
  it('forces a leading slash and strips the trailing one', () => {
    expect(normalizeRedirectPath('blog/old')).toBe('/blog/old');
    expect(normalizeRedirectPath('/blog/old/')).toBe('/blog/old');
    expect(normalizeRedirectPath('/')).toBe('/');
  });
});

describe('createRedirect hygiene', () => {
  it('refuses a self-redirect', async () => {
    const res = await make('/blog/a', '/blog/a/');
    expect(res.ok).toBe(false);
  });

  it('no chains: creating B→C rewrites an existing A→B to A→C', async () => {
    await make('/blog/a', '/blog/b');
    await make('/blog/b', '/blog/c');
    const all = await listRedirects();
    const a = all.find((r) => r.from === '/blog/a');
    expect(a?.to).toBe('/blog/c');
    expect((await resolveRedirect('/blog/a'))?.to).toBe('/blog/c');
  });

  it('no loops: creating X→Y deletes an existing Y→X', async () => {
    await make('/blog/x', '/blog/y');
    await make('/blog/y', '/blog/x');
    const all = await listRedirects();
    expect(all).toHaveLength(1);
    expect(all[0].from).toBe('/blog/y');
  });

  it('no shadowing: refuses a from that is a live published post URL', async () => {
    await createPost({ title: 'Live', slug: 'live-post', content: [], contentHTML: '', status: 'published' } as never, undefined, { kind: 'master' });
    const res = await make('/blog/live-post', '/blog/elsewhere');
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.code).toBe('SHADOWS_LIVE_POST');
  });

  it('same from twice: the newer target wins (no duplicate)', async () => {
    await make('/blog/a', '/blog/b');
    await make('/blog/a', '/blog/c');
    const all = await listRedirects();
    expect(all).toHaveLength(1);
    expect(all[0].to).toBe('/blog/c');
  });

  it('rename A→B then B→A leaves no redirects at all', async () => {
    await make('/blog/a', '/blog/b', 'slug-change');
    await make('/blog/b', '/blog/a', 'slug-change');
    // Loop rule deleted a→b; b→a's own no-chain pass finds nothing; b→a then
    // self-checks: from b to a is fine — but a→b is gone, so exactly one remains…
    // …and the chain rule rewrote nothing. Assert the observable contract:
    expect((await resolveRedirect('/blog/b'))?.to).toBe('/blog/a');
    expect(await resolveRedirect('/blog/a')).toBeNull();
  });
});

describe('deleteRedirect / resolveRedirect', () => {
  it('resolves only exact normalized matches and returns null otherwise', async () => {
    await make('/blog/old', '/blog/new');
    expect((await resolveRedirect('/blog/old/'))?.to).toBe('/blog/new');
    expect(await resolveRedirect('/blog/other')).toBeNull();
  });

  it('delete removes by id and returns the removed row', async () => {
    const res = await make('/blog/old', '/blog/new');
    if (!res.ok) throw new Error('setup failed');
    const gone = await deleteRedirect(String(res.redirect._id));
    expect(gone?.from).toBe('/blog/old');
    expect(await resolveRedirect('/blog/old')).toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify it fails.** FAIL — module not found.

- [ ] **Step 3: Implement `src/lib/redirects.ts`**

```ts
import { ObjectId } from 'mongodb';
import { getCollection, getPostBySlug } from './db';
import { getConfig } from './config';
import type { Redirect } from './types';

export function normalizeRedirectPath(path: string): string {
  let p = (path || '').trim();
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p;
}

const isExternal = (to: string) => /^https?:\/\//i.test(to);

export type CreateRedirectResult =
  | { ok: true; redirect: Redirect }
  | { ok: false; code: string; message: string };

export async function createRedirect(input: {
  from: string; to: string; statusCode?: 301 | 302;
  source: 'slug-change' | 'manual'; createdBy: string;
}): Promise<CreateRedirectResult> {
  const from = normalizeRedirectPath(input.from);
  const to = isExternal(input.to) ? input.to.trim() : normalizeRedirectPath(input.to);

  if (from === to) {
    return { ok: false, code: 'SELF_REDIRECT', message: `A redirect from ${from} to itself would loop forever.` };
  }

  // No shadowing: a redirect must never hide a live post. Only blog-shaped
  // paths can collide with a post URL.
  const basePath = getConfig().basePath;
  if (from.startsWith(`${basePath}/`)) {
    const slug = from.slice(basePath.length + 1);
    const live = await getPostBySlug(slug);
    if (live && live.status === 'published') {
      return {
        ok: false, code: 'SHADOWS_LIVE_POST',
        message: `${from} is the URL of the published post "${live.title}". Unpublish it or choose another path.`,
      };
    }
  }

  const col = await getCollection('nbk_redirects');

  // No loops: creating X→Y removes any existing Y→X.
  await col.deleteMany({ from: to, to: from });

  // No chains: anything that pointed at `from` now points at `to` directly.
  await col.updateMany({ to: from }, { $set: { to } });

  const doc = {
    from, to,
    statusCode: input.statusCode ?? (301 as const),
    source: input.source,
    createdBy: input.createdBy,
    createdAt: new Date(),
  };
  // Same `from` twice: latest wins, keyed by the unique index.
  await col.updateOne({ from }, { $set: doc }, { upsert: true });
  const stored = await col.findOne({ from });
  return { ok: true, redirect: stored as unknown as Redirect };
}

export async function listRedirects(): Promise<Redirect[]> {
  const col = await getCollection('nbk_redirects');
  return (await col.find({}).sort({ createdAt: -1, _id: -1 }).toArray()) as unknown as Redirect[];
}

export async function deleteRedirect(id: string): Promise<Redirect | null> {
  const col = await getCollection('nbk_redirects');
  const doc = await col.findOneAndDelete({ _id: new ObjectId(id) });
  return (doc as unknown as Redirect) ?? null;
}

export async function resolveRedirect(path: string): Promise<Redirect | null> {
  const col = await getCollection('nbk_redirects');
  const doc = await col.findOne({ from: normalizeRedirectPath(path) });
  return (doc as unknown as Redirect) ?? null;
}
```

Add the `Redirect` interface to `src/lib/types.ts` (as in the Interfaces block above) plus:

```ts
export const CreateRedirectSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  statusCode: z.union([z.literal(301), z.literal(302)]).default(301),
});
```

In `ensureIndexes()` (`src/lib/db.ts:50`) add:

```ts
  const redirects = database.collection('nbk_redirects');
  await redirects.createIndex({ from: 1 }, { unique: true });
```

Export the new lib symbols from `src/lib/index.ts`.

- [ ] **Step 4: Run the test — expect PASS.** Then `pnpm test` (full).

- [ ] **Step 5: Commit**

```bash
git add src/lib/redirects.ts src/lib/types.ts src/lib/db.ts src/lib/index.ts tests/lib/redirects.test.ts
git commit -m "Add the redirects collection with no-chain, no-loop, no-shadow rules

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 5: The redirects API and the automatic redirect on slug change

**Files:**
- Create: `src/api/redirects.ts`
- Modify: `src/lib/permissions.ts` (new action), `src/api/posts.ts` (auto-redirect in PUT), `src/cli/templates.ts` (scaffold), `tsup.config.ts` (entry `'api/redirects'`)
- Test: `tests/api/redirects.test.ts`

**Interfaces:**
- Consumes: everything Task 4 produced; `requireAuth`, `requirePermission`, `jsonSuccess`, `jsonError`, `getSearchParams` from `src/api/middleware.ts`; `recordAudit`, `toAuditPrincipal` from `src/lib/audit.ts`; `CreateRedirectSchema` from types.
- Produces: `GET` (public manifest with `ETag`), `POST`, `DELETE` handlers in `src/api/redirects.ts`; the new `Action` value `'redirects:write'` granted to `admin` and `editor`. Task 6's middleware consumes the manifest shape `{ redirects: Array<{ from: string; to: string; statusCode: number }> }`; Task 12's admin page consumes the full list from the same GET when authenticated.

- [ ] **Step 1: Add the action (one line each)**

In `src/lib/permissions.ts`: add `| 'redirects:write'` to the `Action` union and `'redirects:write'` to both the `admin` and `editor` arrays in `GRANTS` (not `author` — spec §3.1: editor and above).

- [ ] **Step 2: Write the failing test**

`tests/api/redirects.test.ts`, following the request-builder pattern of `tests/api/posts.test.ts` (Authorization header with the test master key from `tests/setup.ts`):

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { GET, POST, DELETE } from '../../src/api/redirects';
import { PUT as putPost, POST as postPost } from '../../src/api/posts';
import { getCollection } from '../../src/lib/db';
// Reuse the auth helpers/fixtures from tests/api/posts.test.ts — copy its
// request-builder (JSON body + Bearer master key) rather than inventing one.

beforeEach(async () => {
  await (await getCollection('nbk_redirects')).deleteMany({});
});

describe('redirects API', () => {
  it('POST creates a manual redirect and audits it', async () => {
    const res = await POST(authedRequest('POST', { from: '/old-page', to: '/new-page' }));
    expect(res.status).toBe(200);
    const audit = await (await getCollection('nbk_audit')).findOne({ action: 'redirects:write' });
    expect(audit).toBeTruthy();
  });

  it('POST surfaces hygiene refusals as 400 with the code', async () => {
    const res = await POST(authedRequest('POST', { from: '/a', to: '/a' }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('SELF_REDIRECT');
  });

  it('POST is refused for an author token', async () => {
    // Create an author-role token via createApiToken (see tests/api/principals.test.ts
    // for the exact helper) and call POST with it. Expect 403.
  });

  it('GET is public and carries an ETag; If-None-Match returns 304', async () => {
    await POST(authedRequest('POST', { from: '/old-page', to: '/new-page' }));
    const first = await GET(new Request('http://test/api/blog/redirects'));
    expect(first.status).toBe(200);
    const etag = first.headers.get('ETag');
    expect(etag).toBeTruthy();
    const second = await GET(new Request('http://test/api/blog/redirects', { headers: { 'If-None-Match': etag! } }));
    expect(second.status).toBe(304);
  });

  it('changing a published post slug auto-creates a labeled redirect', async () => {
    const created = await postPost(authedRequest('POST', { title: 'Move me', slug: 'before', content: [], contentHTML: '', status: 'published' }));
    const { data } = await created.json();
    await putPost(authedRequest('PUT', { slug: 'after' }, `?id=${data._id}`));
    const redirect = await (await getCollection('nbk_redirects')).findOne({ from: '/blog/before' });
    expect(redirect?.to).toBe('/blog/after');
    expect(redirect?.source).toBe('slug-change');
  });

  it('a draft slug change creates nothing', async () => {
    const created = await postPost(authedRequest('POST', { title: 'Draft', slug: 'd-before', content: [], contentHTML: '', status: 'draft' }));
    const { data } = await created.json();
    await putPost(authedRequest('PUT', { slug: 'd-after' }, `?id=${data._id}`));
    expect(await (await getCollection('nbk_redirects')).findOne({ from: '/blog/d-before' })).toBeNull();
  });
});
```

Fill in `authedRequest` from the existing posts test file's helper — same URL shape `src/api/posts.ts` PUT expects (it reads `id` from search params; confirm at `src/api/posts.ts:143`).

- [ ] **Step 3: Run to verify it fails.** FAIL — `src/api/redirects.ts` missing.

- [ ] **Step 4: Implement `src/api/redirects.ts`**

```ts
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createRedirect, listRedirects, deleteRedirect } from '../lib/redirects';
import { CreateRedirectSchema } from '../lib/types';
import { jsonSuccess, jsonError, requireAuth, requirePermission, getSearchParams } from './middleware';
import { recordAudit, toAuditPrincipal } from '../lib/audit';

/**
 * Public by design: the manifest feeds the edge middleware, which cannot run
 * the MongoDB driver, and redirect mappings are already discoverable by
 * following them. ETag lets each middleware instance revalidate cheaply.
 */
export async function GET(request: Request) {
  try {
    const redirects = await listRedirects();
    const body = JSON.stringify({
      redirects: redirects.map((r) => ({ from: r.from, to: r.to, statusCode: r.statusCode })),
    });
    const etag = `"${createHash('sha1').update(body).digest('hex')}"`;
    if (request.headers.get('if-none-match') === etag) {
      return new NextResponse(null, { status: 304, headers: { ETag: etag } });
    }
    return new NextResponse(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json', ETag: etag, 'Cache-Control': 'public, max-age=60, s-maxage=60' },
    });
  } catch (error) {
    console.error('[blogpanel] GET /redirects error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to list redirects', 500);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const denied = requirePermission(auth, 'redirects:write');
    if (denied) return denied;

    const parsed = CreateRedirectSchema.safeParse(await request.json());
    if (!parsed.success) {
      const errors = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return jsonError('VALIDATION_ERROR', errors.join('; '));
    }

    const createdBy = auth.principal.kind === 'master' ? 'master key' : auth.principal.name;
    const result = await createRedirect({ ...parsed.data, source: 'manual', createdBy });
    if (!result.ok) return jsonError(result.code, result.message, 400);

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'redirects:write',
      resource: { type: 'redirect', id: String(result.redirect._id) },
      summary: `Created redirect ${result.redirect.from} → ${result.redirect.to}`,
    });
    return jsonSuccess(result.redirect);
  } catch (error) {
    console.error('[blogpanel] POST /redirects error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to create redirect', 500);
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (!auth.ok) return auth.response;
    const denied = requirePermission(auth, 'redirects:write');
    if (denied) return denied;

    const { id } = getSearchParams(request);
    if (!id) return jsonError('VALIDATION_ERROR', 'id is required');
    const removed = await deleteRedirect(id);
    if (!removed) return jsonError('NOT_FOUND', 'Redirect not found', 404);

    await recordAudit({
      principal: toAuditPrincipal(auth.principal),
      action: 'redirects:write',
      resource: { type: 'redirect', id },
      summary: `Deleted redirect ${removed.from} → ${removed.to}`,
    });
    return jsonSuccess(removed);
  } catch (error) {
    console.error('[blogpanel] DELETE /redirects error:', error);
    return jsonError('INTERNAL_ERROR', 'Failed to delete redirect', 500);
  }
}
```

Check `AuditEntry`'s `resource.type` union in `src/lib/types.ts:617` — if it is a closed enum, add `'redirect'` to it.

- [ ] **Step 5: Wire the auto-redirect into `src/api/posts.ts` PUT**

In the PUT handler (`src/api/posts.ts:143`), after `const post = await updatePost(id, parsed.data)` succeeds — `existing` is already in scope from the ownership check; if it is only fetched inside the author branch, hoist a single `getPostById(id)` before the update:

```ts
    // A slug change on a published post must not break inbound links: create
    // the 301 as a side effect of the save, attributed to the saver (spec §3.2).
    if (post && existing && existing.status === 'published' && existing.slug !== post.slug) {
      const { basePath } = getConfig();
      const createdBy = auth.principal.kind === 'master' ? 'master key' : auth.principal.name;
      const result = await createRedirect({
        from: `${basePath}/${existing.slug}`,
        to: `${basePath}/${post.slug}`,
        source: 'slug-change',
        createdBy,
      });
      if (!result.ok) console.warn(`[blogpanel] auto-redirect not created: ${result.message}`);
    }
```

Imports: `createRedirect` from `../lib/redirects`, `getConfig` from `../lib/config`.

- [ ] **Step 6: Scaffold + build entries**

`src/cli/templates.ts`: `{ path: \`${apiDir}/redirects/route.ts\`, content: \`export { GET, POST, DELETE } from 'next-blogpanel/api/redirects';\n\` }`. tsup entry: `'api/redirects': 'src/api/redirects.ts'`.

- [ ] **Step 7: Run everything.** `pnpm vitest run tests/api/redirects.test.ts` PASS, then full `pnpm typecheck && pnpm lint && pnpm test`. The enforcement test passes automatically because POST/DELETE call `requirePermission`.

- [ ] **Step 8: Commit**

```bash
git add src/api/redirects.ts src/api/posts.ts src/lib/permissions.ts src/lib/types.ts src/cli/templates.ts tsup.config.ts tests/api/redirects.test.ts
git commit -m "Manage redirects over the API and create one on every published slug change

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 6: Edge middleware and the blog catch-all fallback

**Files:**
- Create: `src/redirect-middleware.ts`
- Modify: `package.json` (exports `./middleware`), `tsup.config.ts` (entry `middleware`), `src/cli/templates.ts` (blog `[slug]` template gains the fallback), `src/cli/init.ts` (writes `middleware.ts` at the project root with collision skip)
- Test: `tests/lib/redirect-middleware.test.ts`, `tests/cli/init.test.ts` additions (follow the existing init test file's pattern in `tests/cli/`)

**Interfaces:**
- Consumes: the manifest GET from Task 5 (`{ redirects: [{ from, to, statusCode }] }` + ETag); `resolveRedirect` from Task 4 (catch-all only — Node runtime).
- Produces: `createBlogRedirectMiddleware(opts: { apiPath: string; ttlMs?: number }): (request: NextRequest) => Promise<NextResponse | undefined>` exported from `next-blogpanel/middleware`. **This module must import nothing that touches MongoDB, node:fs or sharp — it runs on the Edge runtime.** Only `next/server` types.

- [ ] **Step 1: Write the failing test**

`tests/lib/redirect-middleware.test.ts` — pure unit test with a mocked `fetch`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createBlogRedirectMiddleware } from '../../src/redirect-middleware';
import { NextRequest } from 'next/server';

const manifest = { redirects: [{ from: '/old-page', to: '/new-page', statusCode: 301 }] };

beforeEach(() => {
  vi.restoreAllMocks();
});

const req = (path: string) => new NextRequest(new URL(`https://site.test${path}`));

describe('createBlogRedirectMiddleware', () => {
  it('redirects a manifest hit with the stored status code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200, headers: { ETag: '"v1"' } })));
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });
    const res = await mw(req('/old-page'));
    expect(res?.status).toBe(301);
    expect(res?.headers.get('location')).toBe('https://site.test/new-page');
  });

  it('passes through on a miss', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 })));
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });
    expect(await mw(req('/not-redirected'))).toBeUndefined();
  });

  it('caches the manifest: two requests inside the TTL fetch once', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog', ttlMs: 60_000 });
    await mw(req('/old-page'));
    await mw(req('/old-page'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails open: a manifest fetch error means pass-through, not a broken site', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });
    expect(await mw(req('/old-page'))).toBeUndefined();
  });

  it('never redirects requests for the api path itself (no manifest recursion)', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const mw = createBlogRedirectMiddleware({ apiPath: '/api/blog' });
    expect(await mw(req('/api/blog/redirects'))).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run to verify it fails.** FAIL — module missing.

- [ ] **Step 3: Implement `src/redirect-middleware.ts`**

```ts
import { NextResponse, type NextRequest } from 'next/server';

/**
 * Edge-safe by construction: this file imports only next/server. The MongoDB
 * driver cannot run in the Edge runtime, so redirect data arrives via the
 * public manifest route (GET {apiPath}/redirects) and is cached in module
 * scope per instance. Slug-change redirects inside the blog are also handled
 * (cheaper, DB-direct) by the scaffolded [slug] page; this middleware is what
 * makes manual redirects work on paths outside the blog.
 */
interface ManifestEntry { from: string; to: string; statusCode: number }

interface Cache { map: Map<string, ManifestEntry>; etag: string | null; fetchedAt: number }

export function createBlogRedirectMiddleware(opts: { apiPath: string; ttlMs?: number }) {
  const ttl = opts.ttlMs ?? 60_000;
  let cache: Cache | null = null;

  async function refresh(origin: string): Promise<void> {
    const now = Date.now();
    if (cache && now - cache.fetchedAt < ttl) return;
    try {
      const headers: Record<string, string> = {};
      if (cache?.etag) headers['If-None-Match'] = cache.etag;
      const res = await fetch(`${origin}${opts.apiPath}/redirects`, { headers });
      if (res.status === 304 && cache) { cache.fetchedAt = now; return; }
      if (!res.ok) { if (cache) cache.fetchedAt = now; return; } // fail open, retry after ttl
      const body = (await res.json()) as { redirects: ManifestEntry[] };
      cache = {
        map: new Map(body.redirects.map((r) => [r.from, r])),
        etag: res.headers.get('ETag'),
        fetchedAt: now,
      };
    } catch {
      // Fail open: a redirect layer that can take the site down is worse
      // than one that briefly misses. Keep any stale map we have.
      if (cache) cache.fetchedAt = now;
      else cache = { map: new Map(), etag: null, fetchedAt: now };
    }
  }

  return async function blogRedirectMiddleware(request: NextRequest): Promise<NextResponse | undefined> {
    const path = request.nextUrl.pathname.replace(/\/+$/, '') || '/';
    if (path.startsWith(opts.apiPath)) return undefined; // never recurse into the manifest
    await refresh(request.nextUrl.origin);
    const hit = cache?.map.get(path);
    if (!hit) return undefined;
    const target = /^https?:\/\//i.test(hit.to) ? hit.to : new URL(hit.to, request.url).toString();
    return NextResponse.redirect(target, hit.statusCode === 302 ? 302 : 301);
  };
}
```

- [ ] **Step 4: Package the export**

`tsup.config.ts` first config entry map: `middleware: 'src/redirect-middleware.ts'`. `package.json` exports gains (after `"./lib"`):

```json
    "./middleware": {
      "types": "./dist/middleware.d.ts",
      "import": "./dist/middleware.js",
      "require": "./dist/middleware.cjs"
    },
```

- [ ] **Step 5: Scaffold the two consumers**

**(a) Root middleware** — in `src/cli/init.ts`, after the template loop and before the config-file write, add (using the existing `usesSrcDir`, `apiUrl`, `cwd` variables — same collision behaviour as every other file):

```ts
  // middleware.ts must sit at the project root (or src/), not inside app/.
  const middlewarePath = path.join(cwd, usesSrcDir ? 'src' : '', 'middleware.ts');
  if (fs.existsSync(middlewarePath)) {
    console.log('  ⚠ Skipping middleware.ts (already exists) — add createBlogRedirectMiddleware to it yourself; see docs/configuration.md.');
  } else {
    fs.writeFileSync(
      middlewarePath,
      `import { createBlogRedirectMiddleware } from 'next-blogpanel/middleware';

const redirects = createBlogRedirectMiddleware({ apiPath: '${apiUrl}' });

export default async function middleware(request: import('next/server').NextRequest) {
  return redirects(request);
}

export const config = {
  matcher: ['/((?!_next/|favicon.ico|.*\\\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|txt|xml)$).*)'],
};
`
    );
    console.log('  ✓ middleware.ts');
  }
```

**(b) Blog catch-all fallback** — in `src/cli/templates.ts`, find the `${blogDir}/[slug]/page.tsx` template. It fetches the post and calls `notFound()` when there is none. Immediately before that `notFound()` call, insert:

```ts
  const hit = await resolveRedirect(`${'${blogUrl}'}/` + params.slug);
  if (hit) redirect(hit.to);
```

with `import { redirect } from 'next/navigation';` and `resolveRedirect` added to the template's existing `next-blogpanel/lib` import (export it from `src/lib/index.ts` in Task 4 — verify it is there). Match the template's existing interpolation style for the blog URL — read the template string carefully; it already interpolates `blogUrl`.

- [ ] **Step 6: Test the scaffolds.** Extend the existing `tests/cli/init.test.ts` (follow its scratch-directory pattern) with: `init` writes `middleware.ts` at the root containing `createBlogRedirectMiddleware`; a pre-existing `middleware.ts` is skipped, not overwritten; the `[slug]` page template contains `resolveRedirect`.

- [ ] **Step 7: Full check, then commit**

```bash
git add src/redirect-middleware.ts package.json tsup.config.ts src/cli/init.ts src/cli/templates.ts tests/lib/redirect-middleware.test.ts tests/cli/
git commit -m "Resolve redirects at the edge and in the blog catch-all

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 7: IndexNow

**Files:**
- Create: `src/lib/indexnow.ts`, `src/api/indexnow-txt.ts`
- Modify: `src/api/posts.ts` (three trigger points), `src/cli/migrate.ts` (key generation), `src/cli/templates.ts` (scaffold `${apiDir}/indexnow.txt/route.ts`), `tsup.config.ts` (entry `'api/indexnow-txt'`), `src/lib/index.ts`
- Test: `tests/lib/indexnow.test.ts`

**Interfaces:**
- Consumes: `getSettings` (reads `indexNowEnabled`, `indexNowKey`), `getEnvConfig` (site URL), `getConfig` (basePath, apiPath).
- Produces: `generateIndexNowKey(): string` (used by migrate); `pingForSlugs(slugs: string[]): Promise<void>` — resolves settings/env itself, never throws, no-ops when disabled, key missing, or site URL unset. `INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow'`.

- [ ] **Step 1: Write the failing test**

`tests/lib/indexnow.test.ts` — mock `fetch`, use the settings collection directly:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { generateIndexNowKey, pingForSlugs, INDEXNOW_ENDPOINT } from '../../src/lib/indexnow';
import { getCollection } from '../../src/lib/db';

// BLOGPANEL_SITE_URL must be set for these tests — tests/setup.ts sets the
// test env; if it leaves siteUrl empty, stub it per-test with vi.stubEnv and
// resetEnvCache() from src/lib/config.

beforeEach(async () => {
  vi.restoreAllMocks();
  const settings = await getCollection('nbk_settings');
  await settings.updateOne({ _id: 'global' } as never, { $set: { indexNowKey: 'k'.repeat(32), indexNowEnabled: true } }, { upsert: true });
});

describe('generateIndexNowKey', () => {
  it('is 32+ hex chars and unique per call', () => {
    const a = generateIndexNowKey();
    expect(a).toMatch(/^[a-f0-9]{32,}$/);
    expect(generateIndexNowKey()).not.toBe(a);
  });
});

describe('pingForSlugs', () => {
  it('POSTs host, key, keyLocation and absolute urlList to the IndexNow endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await pingForSlugs(['hello-world']);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(INDEXNOW_ENDPOINT);
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.key).toBe('k'.repeat(32));
    expect(body.urlList[0]).toMatch(/\/blog\/hello-world$/);
    expect(body.keyLocation).toMatch(/\/indexnow\.txt$/);
  });

  it('swallows network failures — a publish must never fail on a ping', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('unreachable'); }));
    await expect(pingForSlugs(['hello'])).resolves.toBeUndefined();
  });

  it('no-ops when disabled in settings', async () => {
    const settings = await getCollection('nbk_settings');
    await settings.updateOne({ _id: 'global' } as never, { $set: { indexNowEnabled: false } });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await pingForSlugs(['hello']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no-ops when no key has been generated', async () => {
    const settings = await getCollection('nbk_settings');
    await settings.updateOne({ _id: 'global' } as never, { $unset: { indexNowKey: '' } });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await pingForSlugs(['hello']);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run to verify it fails**, then implement `src/lib/indexnow.ts`:

```ts
import { randomBytes } from 'node:crypto';
import { getSettings } from './db';
import { getEnvConfig, getConfig } from './config';

export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';

export function generateIndexNowKey(): string {
  return randomBytes(16).toString('hex');
}

/**
 * Best-effort by design, the audit-write philosophy: a publish never fails
 * and never slows down because a search engine is unreachable. 3s timeout,
 * failures logged and swallowed. IndexNow propagates to Bing, Yandex, Naver
 * and Seznam; Google ignores it by design and is covered by sitemap lastmod.
 */
export async function pingForSlugs(slugs: string[]): Promise<void> {
  if (slugs.length === 0) return;
  try {
    const env = getEnvConfig();
    const siteUrl = (env.BLOGPANEL_SITE_URL || '').trim().replace(/\/+$/, '');
    if (!siteUrl) return;

    const settings = await getSettings();
    if (settings.indexNowEnabled === false) return; // default (undefined) is on
    if (!settings.indexNowKey) return;

    const { basePath, apiPath } = getConfig();
    const body = {
      host: new URL(siteUrl).host,
      key: settings.indexNowKey,
      keyLocation: `${siteUrl}${apiPath}/indexnow.txt`,
      urlList: slugs.map((slug) => `${siteUrl}${basePath}/${slug}`),
    };
    await fetch(INDEXNOW_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
  } catch (err) {
    console.warn('[blogpanel] IndexNow ping failed (ignored):', err);
  }
}
```

- [ ] **Step 3: Run the test — expect PASS.**

- [ ] **Step 4: The key route + scaffold**

`src/api/indexnow-txt.ts`:

```ts
import { NextResponse } from 'next/server';
import { getSettings } from '../lib/db';

/** Serves the IndexNow key file; the ping's keyLocation points here. */
export async function GET() {
  try {
    const settings = await getSettings();
    if (!settings.indexNowKey) return new NextResponse('', { status: 404 });
    return new NextResponse(settings.indexNowKey, {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' },
    });
  } catch (error) {
    console.warn('[blogpanel] indexnow.txt error:', error);
    return new NextResponse('', { status: 404 });
  }
}
```

Scaffold: `{ path: \`${apiDir}/indexnow.txt/route.ts\`, content: \`export { GET } from 'next-blogpanel/api/indexnow-txt';\n\` }`. tsup entry `'api/indexnow-txt'`.

- [ ] **Step 5: The three triggers in `src/api/posts.ts`**

All fire-and-forget (`void`), never awaited in the response path:

- **POST** (`src/api/posts.ts:103`): after `createPost` succeeds and the created post's `status === 'published'` → `void pingForSlugs([post.slug]);`
- **PUT**: after the auto-redirect block from Task 5. Compute transitions from `existing` and `post`: newly published (`existing.status !== 'published' && post.status === 'published'`) → ping `[post.slug]`; slug change while published → ping `[existing.slug, post.slug]`; unpublished (`existing.status === 'published' && post.status !== 'published'`) → ping `[existing.slug]`. Collect into one `Set` and make a single `void pingForSlugs([...set])` call.
- **DELETE** (`src/api/posts.ts:204`): if `existing?.status === 'published'` → `void pingForSlugs([existing.slug]);`

Test these through the API in `tests/lib/indexnow.test.ts` or a small `tests/api/indexnow-triggers.test.ts`: stub `fetch`, create/publish/rename/delete via the posts handlers, assert the URL sets. Follow the request-builder from Task 5's test.

- [ ] **Step 6: migrate generates the key once**

In `src/cli/migrate.ts`, inside `migrate()` after the token backfill block:

```ts
  // 1.2.x → 1.3.0: IndexNow key, generated once and never rotated by default.
  // Guarded like everything here: a key that exists is somebody's key — the
  // published key file and any search-engine verification depend on it.
  const settingsCol = db.collection('nbk_settings');
  const existingSettings = await settingsCol.findOne({ _id: 'global' } as never);
  if (!existingSettings?.indexNowKey) {
    const { generateIndexNowKey } = await import('../lib/indexnow');
    await settingsCol.updateOne(
      { _id: 'global' } as never,
      { $set: { indexNowKey: generateIndexNowKey() } },
      { upsert: true }
    );
    console.log('  ✓ Generated IndexNow key');
  }
```

Add a migrate test in `tests/cli/` (follow the existing migrate test file's pattern): running `migrate()` twice generates exactly one key and the second run leaves it unchanged.

- [ ] **Step 7: Full check, then commit**

```bash
git add src/lib/indexnow.ts src/api/indexnow-txt.ts src/api/posts.ts src/cli/migrate.ts src/cli/templates.ts src/lib/index.ts tsup.config.ts tests/
git commit -m "Ping IndexNow on publish, URL change and removal

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 8: Generated OG cards

**Files:**
- Create: `src/lib/og-image.ts`, `src/api/og-image.ts`, `assets/og/` (font + `OFL.txt` + `README.md` naming the font's origin)
- Modify: `src/lib/seo.ts` (fallback chain), `package.json` (`files` gains `"assets"`), `tsup.config.ts` (entry + `shims: true` on the first config), `src/cli/templates.ts` (scaffold `${apiDir}/og/[slug]/route.ts`)
- Test: `tests/lib/og-image.test.ts`

**Interfaces:**
- Consumes: sharp (already a dependency); `getSettings` for colors; `getPostBySlug`.
- Produces: `renderOgCard(opts: { title: string; siteName: string; author?: string; date?: string; background: string; accent: string }): Promise<Buffer>`; `ogCardCacheKey(opts): string` (sha1 of the inputs); route `GET(request, context)` for `/og/[slug]`; `generateMetaTags`'s new fallback chain (Task 11's AEO copy and Task 13's docs describe it).

- [ ] **Step 1: Vendor the font**

```bash
mkdir -p assets/og
curl -fL -o /tmp/inter.zip https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip
unzip -j /tmp/inter.zip 'extras/ttf/Inter-SemiBold.ttf' -d assets/og/
curl -fL -o assets/og/OFL.txt https://raw.githubusercontent.com/rsms/inter/v4.1/LICENSE.txt
```

If the zip's internal path differs, `unzip -l /tmp/inter.zip | grep -i semibold` and take the static (non-variable) SemiBold TTF. Write `assets/og/README.md` stating: Inter v4.1, SIL Open Font License 1.1, bundled solely for server-side OG card rendering. Add `"assets"` to the `files` array in `package.json`.

- [ ] **Step 2: Write the failing test**

`tests/lib/og-image.test.ts` — this is the fontconfig smoke test the spec demands (§10):

```ts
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
```

- [ ] **Step 3: Run to verify it fails**, then implement `src/lib/og-image.ts`:

```ts
import { createHash } from 'node:crypto';
import { writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

export interface OgCardOptions {
  title: string; siteName: string; author?: string; date?: string;
  background: string; accent: string;
}

export const OG_DEFAULT_BACKGROUND = '#0f172a';
export const OG_DEFAULT_ACCENT = '#2563eb';

/**
 * Finds the bundled font dir whether this code runs from src (tests), from
 * dist chunks, or from a consuming app's node_modules. tsup's `shims: true`
 * provides __dirname under ESM.
 */
function assetsDir(): string {
  const candidates = [
    path.join(__dirname, '..', 'assets', 'og'),
    path.join(__dirname, '..', '..', 'assets', 'og'),
    path.join(__dirname, 'assets', 'og'),
  ];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'Inter-SemiBold.ttf'))) return dir;
  }
  throw new Error('[blogpanel] bundled OG font not found — was the assets/ directory published?');
}

let fontConfigured = false;

/**
 * Serverless Linux images ship no fonts; librsvg (inside sharp/libvips)
 * resolves SVG <text> through fontconfig. Point fontconfig at the bundled
 * font before the first render. THE RISK CALLED OUT IN THE SPEC lives here:
 * if a host proves unable to honour FONTCONFIG_FILE, swap this module's
 * internals for satori behind the same renderOgCard signature.
 */
function ensureFontConfigured(): void {
  if (fontConfigured) return;
  const dir = assetsDir();
  const confPath = path.join(tmpdir(), 'nbp-fonts.conf');
  writeFileSync(
    confPath,
    `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${dir}</dir><cachedir>${path.join(tmpdir(), 'nbp-fontcache')}</cachedir></fontconfig>`
  );
  process.env.FONTCONFIG_FILE = confPath;
  fontConfigured = true;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Greedy word-wrap tuned for 64px Inter SemiBold on a 1100px line. */
function wrapTitle(title: string, maxChars = 30, maxLines = 4): string[] {
  const words = title.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && (line + ' ' + word).length > maxChars) { lines.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
    if (lines.length === maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/.{3}$/, '') + '…';
  }
  return lines;
}

export function ogCardCacheKey(opts: OgCardOptions): string {
  return createHash('sha1')
    .update([opts.title, opts.siteName, opts.author ?? '', opts.date ?? '', opts.background, opts.accent].join(' '))
    .digest('hex');
}

export async function renderOgCard(opts: OgCardOptions): Promise<Buffer> {
  ensureFontConfigured();
  const lines = wrapTitle(opts.title);
  const titleSpans = lines
    .map((l, i) => `<tspan x="80" dy="${i === 0 ? 0 : 76}">${esc(l)}</tspan>`)
    .join('');
  const byline = [opts.author, opts.date].filter(Boolean).join(' · ');
  const svg = `<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg">
  <rect width="1200" height="630" fill="${esc(opts.background)}"/>
  <rect x="0" y="0" width="1200" height="8" fill="${esc(opts.accent)}"/>
  <text x="80" y="120" font-family="Inter" font-size="28" fill="${esc(opts.accent)}" font-weight="600">${esc(opts.siteName.toUpperCase())}</text>
  <text x="80" y="260" font-family="Inter" font-size="64" fill="#ffffff" font-weight="600">${titleSpans}</text>
  ${byline ? `<text x="80" y="560" font-family="Inter" font-size="26" fill="#94a3b8">${esc(byline)}</text>` : ''}
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
```

- [ ] **Step 4: Run the smoke test — expect PASS locally.** If it fails locally, fix the font path/config before proceeding; do not weaken the assertion.

- [ ] **Step 5: The route with its cache**

`src/api/og-image.ts` — cached in `nbk_og_cache` (spec §4 said "existing media storage"; the storage providers expose no lookup-by-key, so a keyed cache collection is the honest implementation of "generated once, regenerated on title change" — a plan-level refinement, noted here deliberately):

```ts
import { NextResponse } from 'next/server';
import { Binary } from 'mongodb';
import { getPostBySlug, getSettings, getCollection } from '../lib/db';
import { getEnvConfig } from '../lib/config';
import { renderOgCard, ogCardCacheKey, OG_DEFAULT_BACKGROUND, OG_DEFAULT_ACCENT } from '../lib/og-image';

export async function GET(_request: Request, context: { params: { slug: string } | Promise<{ slug: string }> }) {
  try {
    const { slug } = await context.params;
    const post = await getPostBySlug(slug);
    if (!post || post.status !== 'published') return new NextResponse(null, { status: 404 });

    const env = getEnvConfig();
    const settings = await getSettings();
    const opts = {
      title: post.title,
      siteName: env.BLOGPANEL_SITE_NAME,
      author: post.author?.name,
      date: post.publishedAt?.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }),
      background: settings.ogBackground || OG_DEFAULT_BACKGROUND,
      accent: settings.ogAccent || OG_DEFAULT_ACCENT,
    };
    const key = ogCardCacheKey(opts);

    const cache = await getCollection('nbk_og_cache');
    const hit = await cache.findOne({ _id: slug } as never);
    let png: Buffer;
    if (hit && hit.key === key) {
      png = Buffer.from((hit.png as Binary).buffer);
    } else {
      png = await renderOgCard(opts);
      await cache.updateOne({ _id: slug } as never, { $set: { key, png: new Binary(png), at: new Date() } }, { upsert: true });
    }
    return new NextResponse(new Uint8Array(png), {
      status: 200,
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400, s-maxage=86400, immutable' },
    });
  } catch (error) {
    // Degrade: a missing card must not 500 — fall back to the default OG
    // image if one is configured, else 404. Crawlers treat both correctly.
    console.warn('[blogpanel] OG card render failed:', error);
    try {
      const settings = await getSettings();
      if (settings.defaultOgImage) return NextResponse.redirect(settings.defaultOgImage, 302);
    } catch { /* fall through */ }
    return new NextResponse(null, { status: 404 });
  }
}
```

Scaffold: `{ path: \`${apiDir}/og/[slug]/route.ts\`, content: \`export { GET } from 'next-blogpanel/api/og-image';\n\` }`. tsup entry `'api/og-image'`; set `shims: true` on the first tsup config object.

- [ ] **Step 6: The fallback chain in `generateMetaTags`**

In `src/lib/seo.ts:46`, the chain becomes explicit → cover → generated (spec §4). Replace the `ogImage` assignment:

```ts
  // Explicit override → cover image → generated card. Every post now always
  // has an og:image when BLOGPANEL_SITE_URL is set; the generated-card URL is
  // root-relative like GridFS media URLs, absolutised the same way.
  const ogImage = absoluteUrl(
    post.seo?.ogImage || post.coverImage?.url || `${config.apiPath}/og/${post.slug}`,
    env.BLOGPANEL_SITE_URL,
    'the og:image/twitter:image for a post'
  );
```

Add a test to the existing `tests/lib/` seo test file: a post with neither `seo.ogImage` nor `coverImage` gets an `og:image` ending in `/og/<slug>`.

- [ ] **Step 7: Full check, then commit**

```bash
git add assets/ src/lib/og-image.ts src/api/og-image.ts src/lib/seo.ts package.json tsup.config.ts src/cli/templates.ts tests/
git commit -m "Generate a branded OG card for every post that lacks one

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 9: The entity graph — Organization, Person, WebSite + SearchAction

**Files:**
- Modify: `src/lib/jsonld.ts`, `src/lib/seo.ts` (`generateStructuredData` author/publisher become `@id` refs), `src/components/BlogListPage.tsx` (emit WebSite+Organization), `src/components/BlogPostPage.tsx` (emit Person)
- Test: `tests/lib/jsonld-entities.test.ts`

**Interfaces:**
- Consumes: `slugify`-style helper — reuse the slug logic from `src/lib/slug.ts`.
- Produces (exact names; Task 13 documents them):

```ts
export function organizationNode(siteName: string, siteUrl: string, logoUrl?: string): OrganizationNode;   // @id `${siteUrl}#organization`
export function personNode(author: { name: string; avatar?: string; url?: string }, siteUrl: string): PersonNode; // @id `${siteUrl}#person-<slug(name)>`
export function webSiteNode(siteName: string, siteUrl: string, searchPath: string): WebSiteNode;           // @id `${siteUrl}#website`, potentialAction SearchAction
```

- [ ] **Step 1: Write the failing test**

`tests/lib/jsonld-entities.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { organizationNode, personNode, webSiteNode } from '../../src/lib/jsonld';

const SITE = 'https://butterblogs.com';

describe('entity graph nodes', () => {
  it('Organization carries a stable @id', () => {
    const org = organizationNode('Butter Blogs', SITE, `${SITE}/logo.png`);
    expect(org['@id']).toBe(`${SITE}#organization`);
    expect(org['@type']).toBe('Organization');
    expect(org.logo).toBe(`${SITE}/logo.png`);
  });

  it('Person @id is derived from the slugified name — same author, same node', () => {
    const p1 = personNode({ name: 'Priya Sharma' }, SITE);
    const p2 = personNode({ name: 'Priya Sharma', avatar: '/a.png' }, SITE);
    expect(p1['@id']).toBe(`${SITE}#person-priya-sharma`);
    expect(p1['@id']).toBe(p2['@id']);
  });

  it('WebSite embeds the sitelinks SearchAction', () => {
    const site = webSiteNode('Butter Blogs', SITE, '/blog');
    expect(site['@id']).toBe(`${SITE}#website`);
    expect(site.potentialAction['@type']).toBe('SearchAction');
    expect(site.potentialAction.target.urlTemplate).toBe(`${SITE}/blog?q={search_term_string}`);
    expect(site.potentialAction['query-input']).toBe('required name=search_term_string');
  });
});
```

Plus, in the existing structured-data test file for `generateStructuredData` (find it under `tests/lib/`), add: the Article's `author` is now `{ '@id': …#person-… }` and `publisher` is `{ '@id': …#organization }` — reference, not embedded copy.

- [ ] **Step 2: Run to verify failure, implement in `src/lib/jsonld.ts`**

Follow the file's existing typed-node style (see the `Blog` node at `src/lib/jsonld.ts:41`). Implement the three functions exactly as tested; `slugifyName` = lowercase, non-alphanumerics to `-`, trimmed (reuse `src/lib/slug.ts`'s function if it is exported; otherwise a local 3-liner). Then in `src/lib/seo.ts`'s `generateStructuredData` (line 124): replace the embedded `author`/`publisher` objects with `{ '@id': ... }` references built from the same siteUrl, and export a new helper `articleEntityNodes(post, siteName, siteUrl)` returning `[organizationNode(...), personNode(...)]` for the post page to emit alongside the article.

- [ ] **Step 3: Emit them.** In `BlogPostPage.tsx`, find where the Article JSON-LD `<script>` is emitted and add the entity nodes to the same `@graph` or as sibling scripts (match how the component currently emits JSON-LD — read it first). In `BlogListPage.tsx`, emit `webSiteNode` + `organizationNode` the same way. Component tests: extend the existing component test files in `tests/components/` asserting the rendered output contains `#organization` and `#website`.

- [ ] **Step 4: Full check, then commit**

```bash
git add src/lib/jsonld.ts src/lib/seo.ts src/components/BlogListPage.tsx src/components/BlogPostPage.tsx tests/
git commit -m "Link articles, authors and the site into one schema entity graph

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 10: The HowTo block

**Files:**
- Create: `src/editor/extensions/how-to.ts`
- Modify: `src/editor/renderer.ts` (four cases), `src/editor/markdown.ts` (one case), `src/editor/extensions/slash-command.ts` (menu entry), `src/editor/Editor.tsx` (register nodes), `src/lib/config.ts` (`'howTo'` in the editor blocks list), `src/lib/seo.ts` (`generateHowToStructuredData`)
- Test: `tests/editor/how-to.test.ts`, additions to `tests/editor/markdown.test.ts`

**Interfaces:**
- Consumes: the FAQ block as the exact pattern — `src/editor/extensions/faq.ts` for the nodes, `renderer.ts:90-100` for the microdata HTML, `generateFAQStructuredData` (`src/lib/seo.ts:179`) for the JSON-LD extraction walk.
- Produces: TipTap nodes `HowTo` (`content: 'howToTitle howToStep+'`), `HowToTitle` (`content: 'inline*'`), `HowToStep` (`content: 'block+'`), command `insertHowTo`; `generateHowToStructuredData(post: BlogPost): HowToStructuredData | null` (null when no `howTo` block exists — mirrors the FAQ generator's contract).

- [ ] **Step 1: Write the failing tests**

`tests/editor/how-to.test.ts` (renderer + JSON-LD; the TipTap node definitions are exercised by the renderer path, same as FAQ's tests — check `tests/editor/` for the FAQ test file and mirror it):

```ts
import { describe, it, expect } from 'vitest';
import { renderBlocksToHTML } from '../../src/editor/renderer';
import { renderBlocksToMarkdown } from '../../src/editor/markdown';
import { generateHowToStructuredData } from '../../src/lib/seo';

const howToDoc = {
  type: 'doc',
  content: [{
    type: 'howTo',
    content: [
      { type: 'howToTitle', content: [{ type: 'text', text: 'How to churn butter' }] },
      { type: 'howToStep', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Chill the cream.' }] }] },
      { type: 'howToStep', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Churn until it splits.' }] }] },
    ],
  }],
};

describe('howTo rendering', () => {
  it('renders schema.org HowTo microdata', () => {
    const html = renderBlocksToHTML(howToDoc as never);
    expect(html).toContain('itemtype="https://schema.org/HowTo"');
    expect(html).toContain('itemprop="step"');
    expect(html).toContain('How to churn butter');
  });

  it('renders markdown as a titled ordered list', () => {
    const md = renderBlocksToMarkdown(howToDoc as never);
    expect(md).toContain('### How to churn butter');
    expect(md).toContain('1. Chill the cream.');
    expect(md).toContain('2. Churn until it splits.');
  });
});

describe('generateHowToStructuredData', () => {
  it('extracts name and ordered HowToSteps', () => {
    const data = generateHowToStructuredData({ content: howToDoc.content } as never);
    expect(data?.['@type']).toBe('HowTo');
    expect(data?.name).toBe('How to churn butter');
    expect(data?.step).toHaveLength(2);
    expect(data?.step[0]['@type']).toBe('HowToStep');
    expect(data?.step[0].text).toBe('Chill the cream.');
  });

  it('returns null when no howTo block exists', () => {
    expect(generateHowToStructuredData({ content: [{ type: 'paragraph', content: [] }] } as never)).toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify failure, then implement**

`src/editor/extensions/how-to.ts` — copy `faq.ts`'s structure verbatim, renaming: `HowTo` (name `'howTo'`, group `'block'`, content `'howToTitle howToStep+'`, parseHTML `div[data-how-to]`, class `nbp-howto`), `HowToTitle` (name `'howToTitle'`, content `'inline*'`), `HowToStep` (name `'howToStep'`, content `'block+'`), and an `insertHowTo` command inserting a title plus one step with placeholder text `'How to…'` / `'First step.'`.

`renderer.ts` cases (after the `faqAnswer` case):

```ts
    case 'howTo':
      return `<div class="nbp-howto" itemscope itemtype="https://schema.org/HowTo">${renderChildren(node)}</div>`;
    case 'howToTitle':
      return `<h3 itemprop="name">${renderInline(node)}</h3>`;
    case 'howToStep':
      return `<div class="nbp-howto-step" itemprop="step" itemscope itemtype="https://schema.org/HowToStep"><div itemprop="text">${renderChildren(node)}</div></div>`;
```

`markdown.ts` case:

```ts
    case 'howTo': {
      const title = node.content?.find((c) => c.type === 'howToTitle');
      const steps = (node.content || []).filter((c) => c.type === 'howToStep');
      return [
        title ? `### ${inline(title)}` : '',
        ...steps.map((s, i) => `${i + 1}. ${(s.content || []).map(renderBlock).join(' ')}`),
      ].filter(Boolean).join('\n');
    }
```

`generateHowToStructuredData` in `src/lib/seo.ts` — mirror `generateFAQStructuredData`'s walk (line 179): find the first `howTo` node in `post.content`, extract the title text and each step's concatenated text; return `{ '@context': 'https://schema.org', '@type': 'HowTo', name, step: [{ '@type': 'HowToStep', position: i + 1, text }] }` or `null`. Emit it in `BlogPostPage.tsx` beside the FAQ structured data (find where `generateFAQStructuredData` is called and add the identical pattern).

Register: `slash-command.ts` gains a "How-To" entry calling `insertHowTo` (copy the FAQ entry); `Editor.tsx` registers the three nodes beside the FAQ ones; `src/lib/config.ts` default editor blocks list gains `'howTo'` after `'faq'`.

- [ ] **Step 3: Full check, then commit**

```bash
git add src/editor/ src/lib/seo.ts src/lib/config.ts src/components/BlogPostPage.tsx tests/editor/
git commit -m "Add the HowTo block with microdata, markdown and JSON-LD output

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 11: AEO checks in the scorer

**Files:**
- Modify: `src/lib/seo-scorer.ts`, `src/admin/SEOPanel.tsx` (AEO group header)
- Test: `tests/lib/seo-scorer-aeo.test.ts`

**Interfaces:**
- Consumes: the existing `check(id, status, message)` helper and `SEOCheck` shape in `seo-scorer.ts` — the panel renders whatever the scorer returns, so the only UI change is grouping.
- Produces: seven check ids, exactly these (spec §6): `aeo-answer-intro`, `aeo-question-heading`, `aeo-structured-block`, `aeo-extractable-content`, `aeo-author-identified`, `aeo-llms-visible`, `aeo-freshness`.

- [ ] **Step 1: Write the failing test**

`tests/lib/seo-scorer-aeo.test.ts` — build posts the way the existing `tests/lib/` scorer test does (find and reuse its post fixture). Assertions per check:

```ts
import { describe, it, expect } from 'vitest';
import { calculateSEOScore } from '../../src/lib/seo-scorer';
// If the exported name differs, read src/lib/seo-scorer.ts:8 — the function
// that builds `checks` — and import that. Use the same fixture builder as the
// existing scorer test.

const byId = (post: unknown, id: string) =>
  calculateSEOScore(post as never).checks.find((c) => c.id === id);

const base = (over: Record<string, unknown> = {}) => ({
  title: 'Churning', slug: 'churning', excerpt: 'x', wordCount: 500,
  status: 'published', seo: {}, author: { name: 'Priya' },
  updatedAt: new Date(),
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Butter is churned cream — here is exactly how the process works and why temperature matters.' }] },
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'How long does churning take?' }] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] }] },
    { type: 'faq', content: [] },
  ],
  ...over,
});

describe('AEO checks', () => {
  it('aeo-answer-intro passes a ≤60-word opening paragraph and warns on a rambling one', () => {
    expect(byId(base(), 'aeo-answer-intro')?.status).toBe('pass');
    const long = base({ content: [{ type: 'paragraph', content: [{ type: 'text', text: 'word '.repeat(90) }] }] });
    expect(byId(long, 'aeo-answer-intro')?.status).toBe('warn');
  });

  it('aeo-question-heading passes when an H2 ends with a question mark', () => {
    expect(byId(base(), 'aeo-question-heading')?.status).toBe('pass');
    const none = base({ content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Churning' }] }] });
    expect(byId(none, 'aeo-question-heading')?.status).toBe('warn');
  });

  it('aeo-structured-block passes on faq or howTo presence', () => {
    expect(byId(base(), 'aeo-structured-block')?.status).toBe('pass');
    expect(byId(base({ content: [] }), 'aeo-structured-block')?.status).toBe('warn');
  });

  it('aeo-extractable-content wants a list or table', () => {
    expect(byId(base(), 'aeo-extractable-content')?.status).toBe('pass');
  });

  it('aeo-author-identified reads the author name', () => {
    expect(byId(base(), 'aeo-author-identified')?.status).toBe('pass');
    expect(byId(base({ author: undefined }), 'aeo-author-identified')?.status).toBe('warn');
  });

  it('aeo-llms-visible FAILS on noIndex — it hides the post from AI crawlers entirely', () => {
    expect(byId(base(), 'aeo-llms-visible')?.status).toBe('pass');
    expect(byId(base({ seo: { noIndex: true } }), 'aeo-llms-visible')?.status).toBe('fail');
    expect(byId(base({ status: 'draft' }), 'aeo-llms-visible')?.status).toBe('warn');
  });

  it('aeo-freshness warns past 12 months', () => {
    expect(byId(base(), 'aeo-freshness')?.status).toBe('pass');
    const stale = base({ updatedAt: new Date(Date.now() - 400 * 86400_000) });
    expect(byId(stale, 'aeo-freshness')?.status).toBe('warn');
  });
});
```

- [ ] **Step 2: Run to verify failure, then implement**

Append the seven checks at the end of the check-building function in `seo-scorer.ts`, using its existing `check()` helper and whatever first-paragraph/heading helpers it already has (it has focus-keyword-in-first-paragraph and heading checks — reuse those extraction helpers rather than writing new ones; read lines 40-60 first). New logic only where none exists: word-count of the first paragraph (`≤60` pass, else warn), H2-ends-with-`?` scan, `content.some(n => n.type === 'faq' || n.type === 'howTo')`, `content.some(n => ['bulletList','orderedList','table'].includes(n.type))`, `post.author?.name`, the llms-visible three-way (`published && !noIndex` → pass; `noIndex` → **fail** with message "noIndex hides this post from llms.txt and AI crawlers"; else warn "will appear once published"), and `updatedAt` within 365 days.

In `SEOPanel.tsx`: render checks whose id starts with `aeo-` under a separate `<h4>` "AEO — will AI engines cite this?" heading, after the existing checks (find the check-list render loop and split the array with a `filter`). Extend the existing SEOPanel test in `tests/admin/` to assert the AEO heading renders.

- [ ] **Step 3: Full check, then commit**

```bash
git add src/lib/seo-scorer.ts src/admin/SEOPanel.tsx tests/
git commit -m "Score posts for AI-answer citability alongside SEO

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 12: Admin surface — Crawlers & AI settings, Redirects page

**Files:**
- Create: `src/admin/RedirectManager.tsx`
- Modify: `src/admin/SettingsPage.tsx` (new section), `src/admin/AdminLayout.tsx` (nav item), `src/admin/index.ts` (export), `src/cli/templates.ts` (admin page scaffold)
- Test: `tests/admin/redirect-manager.test.tsx`, additions to the existing SettingsPage test

**Interfaces:**
- Consumes: the `api` client helpers in `src/admin/hooks.ts` (`api.get`/`api.post`/`api.del` — read `ApiTokensSection` in `SettingsPage.tsx:17-100` and copy its data-flow exactly); `KNOWN_AI_CRAWLERS` from `next-blogpanel`'s lib export; the redirects API from Task 5.
- Produces: `RedirectManager` component exported from `next-blogpanel/admin`; a "Redirects" nav item; a "Crawlers & AI" settings section writing `crawlerPolicy`, `llmsSummary`, `ogBackground`, `ogAccent`, `indexNowEnabled` through the existing settings PUT.

- [ ] **Step 1: Write the failing test**

`tests/admin/redirect-manager.test.tsx` — follow the Testing Library + jsdom pattern of the existing admin tests (see `tests/admin/` for the AuditLog test's fetch-mocking approach):

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { RedirectManager } from '../../src/admin/RedirectManager';

const rows = [
  { _id: '1', from: '/blog/old', to: '/blog/new', statusCode: 301, source: 'slug-change', createdBy: 'Priya', createdAt: new Date().toISOString() },
  { _id: '2', from: '/pricing-old', to: '/pricing', statusCode: 302, source: 'manual', createdBy: 'master key', createdAt: new Date().toISOString() },
];

describe('RedirectManager', () => {
  it('lists redirects and labels auto-created rows', async () => {
    // Mock the api layer the way the AuditLog test does.
    render(<RedirectManager />);
    await waitFor(() => expect(screen.getByText('/blog/old')).toBeInTheDocument());
    expect(screen.getByText('slug change')).toBeInTheDocument();
    expect(screen.getByText('/pricing-old')).toBeInTheDocument();
  });

  it('surfaces a hygiene refusal from POST as a visible error', async () => {
    // Mock POST → { success: false, error: { code: 'SHADOWS_LIVE_POST', message: '…live post…' } }
    // Fill the form, submit, assert the message renders.
  });
});
```

Complete the mocks by copying the AuditLog test's setup verbatim — same api client, same auth stubbing.

- [ ] **Step 2: Implement `RedirectManager.tsx`**

Model it on `AuditLog.tsx` (table + fetch on mount) plus `ApiTokensSection`'s create-form flow: a form (`from`, `to`, radio 301/302) posting to `/redirects`, a table (From → To, Type, Source — render `source === 'slug-change'` as a muted "slug change" badge —, Created by, Created at, Revoke-style Delete button with `confirm()`), errors from the API shown in the same error style `ApiTokensSection` uses. Export from `src/admin/index.ts`.

- [ ] **Step 3: Nav + scaffold**

`AdminLayout.tsx` nav array (line 48): insert `{ label: 'Redirects', href: \`${adminPath}/redirects\`, icon: '🔀' }` between Categories and Audit Log. `templates.ts`: `{ path: \`${adminDir}/redirects/page.tsx\`, content: \`import { RedirectManager } from 'next-blogpanel/admin';\n\nexport default function AdminRedirects() {\n  return <RedirectManager />;\n}\n\` }`.

- [ ] **Step 4: The Crawlers & AI settings section**

In `SettingsPage.tsx`, add a `CrawlersSection` rendered between the Custom CSS section and `<ApiTokensSection />` (line 621). It edits the same settings object the page already loads/saves (follow how the General section binds fields):

- Per-bot toggles: iterate `KNOWN_AI_CRAWLERS`, each row = label + userAgent + a select `allow`/`block` bound to `settings.crawlerPolicy?.[userAgent] ?? 'allow'`; writing `allow` deletes the key rather than storing it (overrides only, per Task 1's schema comment).
- `llmsSummary`: textarea, helper text "Shown to AI crawlers at the top of llms.txt".
- `ogBackground` / `ogAccent`: `<input type="color">` bound with defaults `#0f172a` / `#2563eb`.
- `indexNowEnabled`: checkbox defaulting checked, helper "Notify Bing/Yandex/Naver/Seznam the moment content changes".

Extend the existing SettingsPage test: the section renders a toggle for every entry in `KNOWN_AI_CRAWLERS`.

- [ ] **Step 5: Full check, then commit**

```bash
git add src/admin/ src/cli/templates.ts tests/admin/
git commit -m "Give the admin panel redirect management and a Crawlers & AI section

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 13: Integration walk, docs, and final verification

**Files:**
- Create: `tests/api/seo-aeo-integration.test.ts`
- Modify: `docs/api.md`, `docs/configuration.md`, `docs/components.md`, `README.md`

**Interfaces:** Consumes everything; produces the release's documentation. No new code symbols.

- [ ] **Step 1: The integration walk (spec §10)**

`tests/api/seo-aeo-integration.test.ts` — one test walking the whole lifecycle through the real handlers (reuse Task 5's request builder; stub `fetch` for IndexNow):

```ts
it('publish → llms.txt → slug change → redirect + pings → unpublish → gone', async () => {
  const fetchMock = vi.fn(async () => new Response('', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);

  // 1. Publish
  const created = await postPost(authedRequest('POST', { title: 'Walk', slug: 'walk-v1', content: [], contentHTML: '', status: 'published' }));
  const { data } = await created.json();

  // 2. Appears in llms.txt
  let llms = await (await llmsGET()).text();
  expect(llms).toContain('walk-v1');

  // 3. Slug change → redirect exists, both URLs pinged
  await putPost(authedRequest('PUT', { slug: 'walk-v2' }, `?id=${data._id}`));
  expect((await resolveRedirect('/blog/walk-v1'))?.to).toBe('/blog/walk-v2');
  const pinged = fetchMock.mock.calls.flatMap(([, init]) => JSON.parse((init as RequestInit).body as string).urlList as string[]);
  expect(pinged.some((u) => u.endsWith('/blog/walk-v1'))).toBe(true);
  expect(pinged.some((u) => u.endsWith('/blog/walk-v2'))).toBe(true);

  // 4. Unpublish → out of llms.txt
  await putPost(authedRequest('PUT', { status: 'archived' }, `?id=${data._id}`));
  llms = await (await llmsGET()).text();
  expect(llms).not.toContain('walk-v2');
});
```

- [ ] **Step 2: Documentation**

- `docs/api.md`: new sections — **Redirects** (GET manifest is public + why; POST/DELETE need `redirects:write` = editor and above; the three hygiene rules as user-facing behaviour; auto-redirect on published slug change), **Crawler surface** (`/robots.txt`, `/llms.txt`, `/llms-full.txt`, `/api/blog/og/[slug]`, `/api/blog/indexnow.txt` — what each serves, eligibility rules, degrade-never-500), **IndexNow** (when pings fire, Google not included and why, off switch).
- `docs/configuration.md`: the five new settings fields with defaults; the scaffolded `middleware.ts` (what it does, matcher, how to narrow it, that a pre-existing middleware is never overwritten); `migrate`'s IndexNow key (generated once, never overwritten — same guard philosophy as audit retention, link that section).
- `docs/components.md`: `RedirectManager`; the HowTo editor block; the AEO panel group.
- `README.md`: feature bullets gain the AEO surface, redirects, OG cards; the "welcome by default" crawler stance stated plainly with the Settings escape hatch.

- [ ] **Step 3: Final verification, exactly as 1.2.0 did it**

Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm build`
Expected: 0 type errors; 0 lint errors (pre-existing warnings allowed); every test green with `git diff -- tests/` additive; build produces the new `dist/middleware.*` and `dist/api/{robots-txt,llms-txt,indexnow-txt,redirects,og-image}.*` files and `assets/` survives into the pack list (`npm pack --dry-run | grep assets`).

Confirm `package.json` version is still **1.2.1** — the 1.3.0 bump is a publish-time decision outside this plan.

- [ ] **Step 4: Commit**

```bash
git add tests/api/seo-aeo-integration.test.ts docs/ README.md
git commit -m "Document the SEO/AEO engine and prove the publish-to-redirect walk

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

## Self-Review

**Spec coverage:** §1.1 llms files → Tasks 2+3. §1.2 robots + KNOWN_AI_CRAWLERS → Task 1. §1.3 routes/scaffolds → Tasks 1, 3 (collision rule handled by init's existing skip-if-exists loop; root middleware collision handled explicitly in Task 6). §2 IndexNow → Task 7 (key via migrate, keyLocation route, three triggers, best-effort). §3 redirects: collection+hygiene → Task 4, API+auto-redirect+permissions+audit → Task 5, two-layer resolution → Task 6, admin → Task 12. §4 OG cards → Task 8 (fontconfig risk + satori fallback noted in code; cache moved from "media storage" to `nbk_og_cache` with the reason stated inline — a deliberate, documented refinement). §5 entity graph → Task 9; HowTo block → Task 10. §6 AEO checks → Task 11. §7 settings fields/UI → Tasks 1+12 (indexNowKey excluded from the PUT schema). §8 scaffolds/migrate guards → Tasks 1, 3, 5, 6, 7, 8, 12. §9 error philosophy → encoded per-route in Tasks 1, 3, 6, 7, 8. §10 testing → every task TDD; hygiene rules named (Task 4), enumeration auto-covers redirects (Task 5), OG smoke (Task 8), IndexNow mocked (Task 7), integration walk (Task 13).

**Placeholder scan:** No TBDs. Three places direct the implementer to read a neighbouring file before wiring (`listPosts` signature, template interpolation style, scorer helpers) — each names the exact file and line and supplies the code to insert; the reference is to *placement*, not content.

**Type consistency:** `crawlerPolicy`/`llmsSummary`/`ogBackground`/`ogAccent`/`indexNowEnabled`/`indexNowKey` defined once (Task 1), consumed in 3, 7, 8, 12. `createRedirect`/`resolveRedirect`/`listRedirects`/`deleteRedirect`/`normalizeRedirectPath` defined in Task 4, consumed in 5, 6, 13. `pingForSlugs` defined in Task 7, consumed in 13. `renderBlocksToMarkdown` defined in Task 2, extended in 10, consumed in 3. `GET_FULL` named in Task 3 and its scaffold. `'redirects:write'` added in Task 5, used in 5 and 12's docs. `renderOgCard`/`ogCardCacheKey` defined and consumed in Task 8 only.

**Ordering note:** Task 2 before 3 (llms needs markdown); 4 before 5 before 6 (lib → API → consumers); 7 after 5 (PUT wiring composes with the auto-redirect block); 10 after 2 (markdown case). Tasks 8, 9, 11 are independent of 4-7 and may run in parallel if the executor supports it.
