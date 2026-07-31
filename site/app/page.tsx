import { CopyButton } from './copy-button';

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
      description:
        'A complete, drop-in blog engine for Next.js — admin panel, block editor, SEO/AEO engine, and media, backed by your own MongoDB.',
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'Node.js 18+',
      license: 'https://opensource.org/licenses/MIT',
      installUrl: 'https://www.npmjs.com/package/next-blogpanel',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    },
  ],
};

export default function Home() {
  return (
    <div className="container">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      {/* Hero Section */}
      <section className="hero">
        <h1>A complete, drop-in blog engine for Next.js.</h1>
        <p>
          Admin panel, block editor, SEO and AEO built in — backed by your own MongoDB. No hosted
          service, no accounts, no lock-in.
        </p>

        <div className="install-row">
          <code className="code-block">npm install next-blogpanel</code>
          <CopyButton text="npm install next-blogpanel" />
        </div>

        <div style={{ display: 'flex', gap: '1rem', marginTop: '2rem' }}>
          <a href="#quick-start" className="btn btn-primary">
            Get started
          </a>
          <a href="/docs" className="btn">
            Read the docs
          </a>
        </div>
      </section>

      {/* Features Section */}
      <section className="features">
        <article className="card">
          <h3>Block editor & admin panel</h3>
          <p>
            TipTap editor with slash commands, image uploads and How-To/FAQ blocks, plus a full
            admin: posts, media, categories, redirects, tokens, audit log.
          </p>
        </article>

        <article className="card">
          <h3>Static pages, instant updates</h3>
          <p>
            Blog pages are statically rendered and cached, with pagination at clean paths like
            /blog/page/2. The admin API revalidates affected pages the instant anything changes —
            live before the response returns — with a 5-minute safety net behind it.
          </p>
        </article>

        <article className="card">
          <h3>Thirteen page layouts</h3>
          <p>
            Nine blog-listing layouts (grid, list, magazine, minimal, masonry, split, newspaper,
            mosaic, timeline) and four post layouts (classic, centered, split-header, minimal),
            picked visually from Settings → Appearance. The choice applies site-wide and goes live
            the moment you save.
          </p>
        </article>

        <article className="card">
          <h3>SEO that scores itself</h3>
          <p>
            Meta tags, Open Graph, Twitter cards, a linked JSON-LD entity graph, sitemap, RSS —
            and a 24-check scorer that grades every post before you publish.
          </p>
        </article>

        <article className="card">
          <h3>Built for AI answers</h3>
          <p>
            llms.txt and llms-full.txt list every published post instantly, IndexNow pings search
            engines on publish, and AI crawlers are welcome by default (block any bot from
            Settings).
          </p>
        </article>

        <article className="card">
          <h3>URLs that never break</h3>
          <p>
            Renaming a published post creates a 301 automatically, with no-chain, no-loop,
            no-shadowing rules enforced server-side — plus a manual redirect manager.
          </p>
        </article>

        <article className="card">
          <h3>Accounts & audit</h3>
          <p>
            Team members sign in with email and password, not a shared API key — each as admin,
            editor or author. Deactivate someone and every session they hold is revoked instantly.
            Every change is still recorded with who and when, with configurable retention.
          </p>
        </article>

        <article className="card">
          <h3>Your data, your storage</h3>
          <p>
            MongoDB for content, GridFS for images with zero setup, Cloudflare R2 when you want a
            CDN, and a public StorageProvider API for anything else.
          </p>
        </article>
      </section>

      {/* Quick Start Section */}
      <section id="quick-start" className="quick-start">
        <h2>Quick start</h2>
        <ol>
          <li>
            <div className="code-block">npm install next-blogpanel</div>
          </li>
          <li>
            <div className="code-block">npx next-blogpanel init</div>
          </li>
          <li>
            <div className="code-block">
              {`BLOGPANEL_MONGODB_URI=mongodb+srv://...
BLOGPANEL_API_KEY=a-secret-of-at-least-32-characters
BLOGPANEL_SITE_URL=https://yourdomain.com
BLOGPANEL_SITE_NAME="Your Site"`}
            </div>
          </li>
          <li>
            <div className="code-block">npm run dev</div>
            <p>Your blog is at /blog and the admin panel is at /admin/blog.</p>
          </li>
        </ol>
      </section>
    </div>
  );
}
