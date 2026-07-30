# blogpanel-site

The marketing site for `next-blogpanel` — https://blogpanel.butterblogs.com. A static Next.js
App Router site (`output: 'export'`). It has no database, no API routes, and no environment
variables; it renders the landing page and the product docs (pulled straight from the repo's
`docs/` directory at build time) to plain HTML.

## Local development

Run these from the repo root, not from inside `site/`:

```bash
pnpm --dir site install --ignore-workspace   # site/ is not a pnpm-workspace member, so the
                                              # plain `pnpm --dir site install` is a silent
                                              # no-op — always pass --ignore-workspace here
pnpm --dir site dev                          # http://localhost:3000
pnpm --dir site build                        # static export to site/out/
pnpm --dir site test                         # vitest
```

Subsequent installs (once `site/pnpm-lock.yaml` and `site/node_modules` already exist) can drop
the flag, but `--ignore-workspace` is always safe to include and is the one that's guaranteed to
work.

## Deploying to Vercel

1. Import this GitHub repository as a **new** Vercel project (separate from any project you may
   already have for the `next-blogpanel` package itself).
2. Set **Root Directory** to `site/`.
3. Framework preset: **Next.js** (auto-detected).
4. No environment variables are required — leave that section empty.
5. Deploy. Vercel will run `pnpm install` / `pnpm build` scoped to `site/` and serve the static
   export.

### Domain

1. In the Vercel project, add the custom domain `blogpanel.butterblogs.com`.
2. In butterblogs.com's DNS provider, add:

   ```
   CNAME   blogpanel   cname.vercel-dns.com
   ```

3. Wait for the DNS record to propagate and for Vercel to issue the certificate.

## Regenerating the OG card

`site/public/og.png` is a committed, pre-rendered asset — it is not generated at build or
request time. To regenerate it (e.g. after changing the card's copy or colors), run from the
**repo root**:

```bash
node site/scripts/make-og.mjs
```

This uses the repo root's `sharp` and the bundled brand font at `assets/og/Inter-SemiBold.ttf`,
and overwrites `site/public/og.png`. Commit the regenerated file.
