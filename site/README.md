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

Every install needs the flag — workspace discovery walks up from `site/` to the repo root on
every run, not just the first, so there is no point at which `site/pnpm-lock.yaml` and
`site/node_modules` already existing lets you drop it. Always pass `--ignore-workspace`.

## Deploying to Vercel

1. Import this GitHub repository as a **new** Vercel project (separate from any project you may
   already have for the `next-blogpanel` package itself).
2. Set **Root Directory** to `site/`, and leave **Include source files outside of the Root
   Directory in the Build Step** enabled (it's on by default) — the build reads `../docs` at
   build time, and disabling it breaks the docs pages.
3. Framework preset: **Next.js** (auto-detected).
4. In **Settings → Build and Deployment**, override the **Install Command** to
   `pnpm install --ignore-workspace`. Vercel's default `pnpm install` hits the same silent
   workspace no-op documented above for local installs — `site/` isn't a pnpm-workspace member,
   so without the override Vercel would install nothing and the build would fail.
5. No environment variables are required — leave that section empty.
6. Deploy. Vercel will run the overridden install command and `pnpm build`, both scoped to
   `site/`, and serve the static export.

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
