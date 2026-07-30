# blogpanel.butterblogs.com — The Marketing Site

**Date:** 2026-07-30
**Status:** Approved, ready for implementation planning
**Lives in:** `site/` in this repo. Deploys to Vercel (free tier), served at `blogpanel.butterblogs.com`.

## Summary

A small, fully static marketing site whose one job is driving `npm install next-blogpanel`. Built as a standalone Next.js App Router app in `site/` — deliberately **not** using next-blogpanel itself (no MongoDB, no admin, no env vars, nothing to operate), and deliberately minimal: one landing page plus the repo's existing docs rendered on-site. Shipped once, updated when needed.

Decided during brainstorm: same repo (not a separate one); no dogfooding; subdomain `blogpanel.butterblogs.com`; Vercel free tier; goal is npm installs (not stars, not lead-gen); docs rendered on-site (not linked to GitHub).

## Goals

1. A visitor understands what next-blogpanel is and has the install command in their clipboard within ten seconds.
2. The repo's `docs/*.md` are readable on-site and can never drift from the repo — every build reads the current files.
3. The site's own SEO/AEO is visibly good: correct metadata, OG card, sitemap, robots, JSON-LD, and an `llms.txt` — a site marketing an AEO engine must practice it.
4. Zero operational surface: no database, no environment variables, no runtime dependencies. `next build` is the whole lifecycle.
5. The package is completely unaffected: its tests, build, publish contents and CI cost do not change.

## Non-goals

- **No blog, no changelog page** — dogfooding was considered and rejected as disproportionate effort for v1.
- **No MDX, CMS, search, analytics, or dark-mode toggle** — the site ships dark; additions come with future content.
- **No custom OG-image generation** — one hand-made static card.
- **No separate repo** — accepted trade-off: site commits land in package history; mitigated by the site being pushed in one go and rarely touched.

---

## 1. Structure

`site/` is a standalone Next.js (App Router, TypeScript) app, **excluded from the pnpm workspace** so it never links package source and `pnpm install` at the repo root never touches it. Its only build-time content dependency is reading `../docs/*.md` from the repo.

```
site/
├── package.json          # own deps: next, react, marked, shiki — nothing from the workspace
├── next.config.ts        # output: 'export' (fully static)
├── app/
│   ├── layout.tsx        # brand shell: header (logo, Docs, GitHub, npm), footer
│   ├── page.tsx          # landing page
│   ├── docs/
│   │   ├── page.tsx      # docs index
│   │   └── [slug]/page.tsx
│   ├── sitemap.ts        # Next convention
│   └── robots.ts         # Next convention
├── lib/docs.ts           # the only real logic (see §3)
├── styles/globals.css    # one hand-written stylesheet
├── public/
│   ├── og.png            # hand-made 1200×630 card
│   └── llms.txt          # static; product summary + docs links
└── README.md             # deploy + DNS steps
```

## 2. The landing page

Sections, top to bottom:

1. **Hero** — name, one-line pitch ("A complete, drop-in blog engine for Next.js"), the install command `npm install next-blogpanel` with a copy button, two CTAs: "Get started" (anchor to quick-start) and "Read the docs" (`/docs`).
2. **Feature grid** — six cards from 1.3.0's headline features: block editor + admin panel; the SEO/AEO engine (llms.txt, OG cards, schema entity graph); redirect manager; roles, ownership & audit; MongoDB/GridFS + R2 media; IndexNow + sitemap + RSS.
3. **Quick-start** — four numbered steps with code blocks: install → `npx next-blogpanel init` → `.env.local` values → `npm run dev`, ending with "your admin is at /admin/blog".
4. **Footer** — GitHub repo, npm package, butterblogs.com, MIT license.

Copy tone: developer-to-developer, concrete, no marketing fluff. All copy is authored in the implementation plan, not invented at build time.

## 3. The docs pipeline (`site/lib/docs.ts`)

- `listDocs(): { slug, title }[]` — reads `../docs/*.md` (the six product docs: api, components, configuration, storage, theming, migrating-from-nextblogkit; explicitly excluding the `superpowers/` subdirectory), slug = filename minus `.md`, title = first `# H1` line (filename fallback).
- `renderDoc(slug): { title, html }` — markdown → HTML via `marked`, code blocks highlighted at build time via `shiki` (dark theme matching the site), and cross-references rewritten: any link ending `.md` that matches a known doc becomes `/docs/<slug>`; unknown `.md` links point at the GitHub blob URL.
- `generateStaticParams` uses `listDocs()`; a missing file fails `next build` loudly — that is the drift alarm.

## 4. Look & feel

Product brand tokens: background `#0f172a`, accent `#2563eb`, Inter (self-hosted via `next/font`), the same palette 1.3.0's generated OG cards use — site and product social cards read as one brand. One `globals.css`, responsive (single column under 768px), no CSS framework.

## 5. The site's own SEO/AEO

- Per-page `metadata` exports (title template `%s — Next BlogPanel`, descriptions per page).
- `public/og.png` referenced as the OG/Twitter card site-wide.
- `app/sitemap.ts` (landing + docs pages), `app/robots.ts` (allow all, sitemap reference).
- JSON-LD on the landing page: `SoftwareApplication` (name, description, `applicationCategory: DeveloperApplication`, license MIT, `installUrl` npm) + `WebSite`.
- `public/llms.txt`: llmstxt.org-shaped summary of the product with absolute links to the docs pages.

## 6. Repo and deploy wiring

- `pnpm-workspace.yaml` gains an exclusion for `site/` (verify current file shape first; add `'!site'` or equivalent).
- The npm `files` allowlist (`dist`, `README.md`, `LICENSE`, `assets`) already keeps `site/` out of the tarball — no change needed, asserted in the plan.
- Vercel: one project, root directory `site/`, framework preset Next.js, no env vars. DNS: `CNAME blogpanel → cname.vercel-dns.com` added by the owner in butterblogs.com DNS; domain attached in Vercel. Both steps recorded in `site/README.md`.
- Package `pnpm test`/`pnpm build`/lint configs are untouched; the site is built only by Vercel (or `pnpm --dir site build` locally).

## 7. Error handling and testing

There is no runtime to fail: every page is static. Failure surface is the build, and the build must fail loudly rather than ship a wrong site — missing doc file, unparseable H1, broken slug all abort `next build` via thrown errors in `lib/docs.ts`.

Tests, scaled to the stakes: one small vitest file inside `site/` covering `lib/docs.ts` (slug listing excludes `superpowers/`, H1 title extraction with fallback, `.md` link rewriting known/unknown cases), run with `pnpm --dir site test`. The gate for any site change is that plus `pnpm --dir site build`. The package's own 620-test suite is untouched.
