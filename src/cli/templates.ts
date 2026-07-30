interface Template {
  path: string;
  content: string;
}

interface TemplateOptions {
  blogPath: string;
  adminPath: string;
  apiPath: string;
  /**
   * Import specifier the setup module uses to reach `next-blogpanel.config.ts`
   * at the project root. `../next-blogpanel.config` when the app directory is
   * `app/`, `../../next-blogpanel.config` when it is `src/app/`.
   */
  configImport?: string;
}

/**
 * Basename (no extension) of the generated module that installs the user's
 * config into the server runtime. It lives directly inside the app directory,
 * so every scaffolded file can reach it with a purely relative import — no
 * `@/*` alias, no knowledge of whether the app lives at `app/` or `src/app/`.
 */
export const SETUP_MODULE = 'next-blogpanel.setup';

/**
 * Relative specifier for the setup module from a file at `templatePath`
 * (which is always relative to the app directory).
 */
export function setupSpecifier(templatePath: string): string {
  const depth = templatePath.split('/').length - 1;
  return depth === 0 ? `./${SETUP_MODULE}` : `${'../'.repeat(depth)}${SETUP_MODULE}`;
}

/** Strips leading and trailing slashes so a URL path can be used as a directory under app/. */
export function toDir(urlPath: string): string {
  return urlPath.replace(/^\/+/, '').replace(/\/+$/, '');
}

/** Normalises a URL path to a single leading slash and no trailing slash. */
export function toUrl(urlPath: string): string {
  return '/' + toDir(urlPath);
}

/**
 * Content for the generated `.env.local.example`.
 *
 * Optional variables are commented out ONLY when leaving them absent is
 * strictly safer than a placeholder — i.e. when a presence/non-empty check
 * elsewhere in the app (like `isR2Configured()`) would otherwise treat the
 * placeholder as real configuration. The five BLOGPANEL_R2_* vars are the
 * case that matters: shipping them uncommented (as this file used to) made
 * a fresh, untouched copy select the Cloudflare R2 storage backend with
 * fake credentials instead of the zero-config GridFS default — breaking
 * every image upload out of the box. Keep that block commented out.
 *
 * BLOGPANEL_SITE_URL/BLOGPANEL_SITE_NAME are the opposite case and must
 * stay UNCOMMENTED. There is no "is this configured" gate reading them —
 * they're spliced directly into absolute URLs in the sitemap (`<loc>`),
 * RSS feed (`<link>`, `<atom:link>`), and JSON-LD structured data
 * (`url`/`item`). Commenting them out doesn't make anything "unconfigured"
 * the way it does for R2 — it makes `BLOGPANEL_SITE_URL` resolve to
 * config.ts's empty-string default, which every one of those generators
 * happily concatenates into a relative URL. A relative `<loc>` in a
 * sitemap or a relative JSON-LD `url` is not almost-right, it's invalid —
 * search engines and RSS readers require absolute URLs — so leaving these
 * commented is strictly worse than a placeholder the user is being asked
 * to replace before deploying.
 */
export function getEnvExample(): string {
  return `# Next BlogPanel Configuration
# Copy this to .env.local and fill in your values

# MongoDB Connection (required)
BLOGPANEL_MONGODB_URI=mongodb+srv://user:pass@cluster.mongodb.net/mydb

# Authentication (required — must be at least 32 characters)
BLOGPANEL_API_KEY=your-secure-api-key-must-be-at-least-32-characters-long

# Image storage
# GridFS (stored inside your MongoDB database) is the DEFAULT and needs no
# setup — leave the block below commented out to use it. Uncomment ALL FIVE
# lines to switch the storage backend to Cloudflare R2 instead. They are
# only read as a set: isR2Configured() requires every one of them to be
# present, so partially filling them in has no effect and GridFS keeps
# being used.
# BLOGPANEL_R2_ACCOUNT_ID=your-account-id
# BLOGPANEL_R2_ACCESS_KEY=your-access-key
# BLOGPANEL_R2_SECRET_KEY=your-secret-key
# BLOGPANEL_R2_BUCKET=blog-media
# BLOGPANEL_R2_PUBLIC_URL=https://media.yourdomain.com

# Force a specific storage backend, overriding the automatic choice above.
# Accepts 'gridfs', 'r2', or the name of a provider you registered yourself
# with registerStorageProvider() — see docs/storage.md, "Custom storage
# providers". A name that cannot be resolved fails loudly and names the ones
# that can, rather than quietly falling back. Leave commented out to let the
# automatic choice apply.
# BLOGPANEL_STORAGE=gridfs

# Site info — REQUIRED before you deploy, even though the schema marks
# them optional. The sitemap, RSS feed, and JSON-LD structured data all
# build absolute URLs from BLOGPANEL_SITE_URL. Leaving the placeholder
# below means your sitemap.xml and RSS feed will advertise pages on
# "yourdomain.com" — a domain you don't own — to search engines and
# feed readers. If you comment this out instead, it's worse: it defaults
# to an empty string, so every one of those absolute URLs becomes a bare
# relative path, which is invalid per the sitemap protocol and schema.org.
# Set this to your real domain (no trailing slash) before going live.
BLOGPANEL_SITE_URL=https://yourdomain.com
BLOGPANEL_SITE_NAME="Your Site Name"

# How many days the audit trail (nbk_audit) keeps entries for. Applied as a
# MongoDB TTL index by \`npx next-blogpanel migrate\` — change this, re-run
# migrate, and it resizes the index in place. Set it to 0 to keep every entry
# forever. This is NOT a key in next-blogpanel.config.ts: \`migrate\` runs as
# its own process and cannot read that file, so the environment is the only
# place it can be set. A value that is not a whole number makes \`migrate\`
# stop rather than guess — a TTL index deletes rows permanently.
#
# Set it everywhere \`migrate\` runs, not just where the app runs. A run that
# does not carry this variable never changes an index that already exists —
# it warns and leaves it alone — because an absent variable in a CI job or a
# container is not a request to delete anyone's audit history. The flip side:
# once you have set it, go back to the default by setting 90, not by deleting
# this line. See docs/configuration.md, "Changing the window later".
BLOGPANEL_AUDIT_RETENTION_DAYS=90
`;
}

export function getTemplates(options: TemplateOptions): Template[] {
  const blogDir = toDir(options.blogPath);
  const adminDir = toDir(options.adminPath);
  const apiDir = toDir(options.apiPath);
  const blogUrl = toUrl(options.blogPath);
  const adminUrl = toUrl(options.adminPath);
  const apiUrl = toUrl(options.apiPath);
  const configImport = options.configImport || '../next-blogpanel.config';

  // Lives inside the app directory so every scaffolded file below can reach it
  // with a plain relative import, and so it sits next to the code that needs
  // it rather than at the project root where it looks optional.
  const setup: Template = {
    path: `${SETUP_MODULE}.ts`,
    content: `// Generated by \`next-blogpanel init\`. Do not delete.
//
// This module hands your next-blogpanel.config.ts to the server at runtime.
// Nothing else reads that file: without this import chain the package would
// silently run on its built-in defaults, and \`apiPath\` in particular would be
// wrong in URLs that get written permanently into the database.
//
// Every scaffolded route handler, layout and page imports this module. That
// looks redundant, and on a single server it is — but Next.js instantiates
// server modules per route entry, so a value installed while handling one
// route is not guaranteed to be visible to the module instance serving
// another. setConfig() stores the config on globalThis, which every bundle in
// the process shares, and importing this module everywhere guarantees some
// entry point has installed it before any request is served, whichever route
// gets hit first.
//
// If you add your own route handler or server component that calls
// next-blogpanel APIs, import this module at the top of it too:
//
//   import '<relative path>/${SETUP_MODULE}';
import { setConfig } from 'next-blogpanel';
import config from '${configImport}';

setConfig(config);

// ---- Custom storage backend (optional) ----
//
// GridFS is the default and needs nothing here. Cloudflare R2 is selected by
// its five environment variables and needs nothing here either.
//
// To store uploads somewhere else — Vercel Blob, Supabase Storage, Backblaze
// B2, ImageKit, UploadThing, S3, anything — implement the StorageProvider
// interface and register the instance below, then set BLOGPANEL_STORAGE to
// the same name your provider reports.
//
// This module is the right home for it: registration has to happen before any
// request is served, and every scaffolded route imports this file, so
// whichever route a request lands on first has already run it.
//
// The name matters more than it looks. It is written to \`provider\` on every
// media document and read back to decide which backend to ask when that item
// is deleted. Keep it stable, and never reuse it for a different backend —
// see docs/storage.md, "Custom storage providers".
//
// import { registerStorageProvider } from 'next-blogpanel';
// import { MyStorageProvider } from '../lib/my-storage-provider';
//
// registerStorageProvider(new MyStorageProvider());
`,
  };

  const files: Template[] = [
    // ---- Blog Pages ----
    {
      path: `${blogDir}/layout.tsx`,
      content: `import 'next-blogpanel/styles/blog.css';

export default function BlogLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
`,
    },
    {
      path: `${blogDir}/page.tsx`,
      content: `import { BlogCard, BlogSearch, Pagination, CategoryList } from 'next-blogpanel/components';
import { listPosts, listCategories, getSettings, coerceListingVariant, getEnvConfig, webSiteNode, organizationNode } from 'next-blogpanel/lib';

// Regenerate at most every 5 minutes; the admin API revalidates affected
// pages instantly on every change, so this is only a safety net for edits
// made directly in the database. Tune freely — this file is yours.
export const revalidate = 300;

export default async function Blog() {
  const page = 1;

  // getSettings() is read at regeneration time, not per view — the admin's
  // listingVariant choice takes effect on the next regeneration, which the
  // settings-changed event triggers instantly.
  const [{ posts, total }, categories, settings] = await Promise.all([
    listPosts({
      page,
      limit: 10,
      status: 'published',
      sortBy: 'publishedAt',
      sortOrder: 'desc',
    }),
    listCategories(),
    getSettings(),
  ]);

  const totalPages = Math.ceil(total / 10);
  const listingVariant = coerceListingVariant(settings.listingVariant);

  // The site as a schema.org entity, plus the Organization it names as
  // publisher. The WebSite node carries the sitelinks SearchAction pointing at
  // this page's search box, which is what tells a search engine a query box
  // exists here. Emitted only with BLOGPANEL_SITE_URL set: every @id in the
  // graph is built on it, and a bare '#website' fragment resolves against
  // whatever document reads it rather than identifying this site.
  const { BLOGPANEL_SITE_URL: siteUrl, BLOGPANEL_SITE_NAME: siteName } = getEnvConfig();
  const siteGraph = siteUrl
    ? {
        '@context': 'https://schema.org',
        '@graph': [
          webSiteNode(siteName, siteUrl, '${blogUrl}'),
          organizationNode(siteName, siteUrl),
        ],
      }
    : null;

  return (
    <div className="nbp-blog-list">
      {siteGraph && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(siteGraph) }}
        />
      )}

      <div className="nbp-blog-header">
        <BlogSearch apiPath="${apiUrl}" />
      </div>

      <div className="nbp-blog-layout">
        <div className="nbp-blog-main">
          {posts.length === 0 ? (
            <div className="nbp-empty-state">
              <p>No posts found.</p>
            </div>
          ) : (
            <div className={\`nbp-posts-\${listingVariant}\`}>
              {posts.map((post, index) => (
                <BlogCard
                  key={String(post._id || post.slug)}
                  post={JSON.parse(JSON.stringify(post))}
                  categories={JSON.parse(JSON.stringify(categories))}
                  basePath="${blogUrl}"
                  layout={listingVariant === 'list' || listingVariant === 'split' ? 'horizontal' : 'vertical'}
                  hideImage={
                    listingVariant === 'minimal' ||
                    listingVariant === 'timeline' ||
                    (listingVariant === 'newspaper' && index > 0)
                  }
                />
              ))}
            </div>
          )}

          {totalPages > 1 && (
            <Pagination
              currentPage={page}
              totalPages={totalPages}
              pageHref={(p) => (p === 1 ? '${blogUrl}' : \`${blogUrl}/page/\${p}\`)}
            />
          )}
        </div>

        {categories.length > 0 && (
          <aside className="nbp-blog-sidebar">
            <CategoryList
              categories={JSON.parse(JSON.stringify(categories))}
              basePath="${blogUrl}"
            />
          </aside>
        )}
      </div>
    </div>
  );
}
`,
    },
    {
      path: `${blogDir}/page/[n]/page.tsx`,
      content: `import { BlogCard, BlogSearch, Pagination, CategoryList } from 'next-blogpanel/components';
import { listPosts, listCategories, getSettings, coerceListingVariant } from 'next-blogpanel/lib';
import { notFound, redirect } from 'next/navigation';

// Regenerate at most every 5 minutes; the admin API revalidates affected
// pages instantly on every change, so this is only a safety net for edits
// made directly in the database. Tune freely — this file is yours.
export const revalidate = 300;
export const dynamicParams = true;

export async function generateStaticParams() {
  const { total } = await listPosts({ page: 1, limit: 1, status: 'published' });
  const pages = Math.max(1, Math.ceil(total / 10));
  // Page 1 lives at the listing route itself, so params start at 2.
  return Array.from({ length: Math.max(0, pages - 1) }, (_, i) => ({ n: String(i + 2) }));
}

export default async function BlogPage({ params }: { params: Promise<{ n: string }> }) {
  const { n } = await params;
  const page = parseInt(n, 10);
  if (!Number.isInteger(page) || page < 2) redirect('${blogUrl}');
  // parseInt() stops at the first non-digit and ignores leading zeros, so
  // '2abc' and '02' both parse to 2 — three URLs rendering one page, with no
  // canonical between them. Only the spelling that round-trips is this page's
  // URL; everything else redirects to it.
  if (String(page) !== n) redirect(\`${blogUrl}/page/\${page}\`);

  // getSettings() is read at regeneration time, not per view — see the
  // listing page's comment for why.
  const [{ posts, total }, categories, settings] = await Promise.all([
    listPosts({ page, limit: 10, status: 'published', sortBy: 'publishedAt', sortOrder: 'desc' }),
    listCategories(),
    getSettings(),
  ]);
  if (posts.length === 0) notFound();

  const totalPages = Math.ceil(total / 10);
  const listingVariant = coerceListingVariant(settings.listingVariant);

  return (
    <div className="nbp-blog-list">
      <div className="nbp-blog-header">
        <BlogSearch apiPath="${apiUrl}" />
      </div>

      <div className="nbp-blog-layout">
        <div className="nbp-blog-main">
          <div className={\`nbp-posts-\${listingVariant}\`}>
            {posts.map((post, index) => (
              <BlogCard
                key={String(post._id || post.slug)}
                post={JSON.parse(JSON.stringify(post))}
                categories={JSON.parse(JSON.stringify(categories))}
                basePath="${blogUrl}"
                layout={listingVariant === 'list' || listingVariant === 'split' ? 'horizontal' : 'vertical'}
                hideImage={
                  listingVariant === 'minimal' ||
                  listingVariant === 'timeline' ||
                  (listingVariant === 'newspaper' && index > 0)
                }
              />
            ))}
          </div>

          <Pagination
            currentPage={page}
            totalPages={totalPages}
            pageHref={(p) => (p === 1 ? '${blogUrl}' : \`${blogUrl}/page/\${p}\`)}
          />
        </div>

        {categories.length > 0 && (
          <aside className="nbp-blog-sidebar">
            <CategoryList
              categories={JSON.parse(JSON.stringify(categories))}
              basePath="${blogUrl}"
            />
          </aside>
        )}
      </div>
    </div>
  );
}
`,
    },
    {
      path: `${blogDir}/[slug]/page.tsx`,
      content: `import { AuthorCard, BreadcrumbNav, ShareButtons, ReadingProgressBar, BlogCard } from 'next-blogpanel/components';
import { getPostBySlug, listPosts, listCategories, categoryLabel, generateMetaTags, resolveRedirect, getEnvConfig, generateStructuredData, articleEntityNodes, getSettings, coercePostVariant } from 'next-blogpanel/lib';
import { redirect, permanentRedirect } from 'next/navigation';
import type { Metadata } from 'next';

// Regenerate at most every 5 minutes; the admin API revalidates affected
// pages instantly on every change, so this is only a safety net for edits
// made directly in the database. Tune freely — this file is yours.
export const revalidate = 300;
export const dynamicParams = true;

export async function generateStaticParams() {
  const { posts } = await listPosts({ status: 'published', page: 1, limit: 10000 });
  return posts.map((post) => ({ slug: post.slug }));
}

interface Props {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const post = await getPostBySlug(slug);
  if (!post) return { title: 'Post Not Found' };
  const meta = generateMetaTags(post);
  return {
    title: meta.title,
    description: meta.description,
    openGraph: meta.openGraph,
    twitter: meta.twitter,
    alternates: { canonical: meta.canonical },
  };
}

export default async function BlogPost({ params }: Props) {
  const { slug } = await params;
  const post = await getPostBySlug(slug);

  if (!post) {
    const hit = await resolveRedirect(\`${blogUrl}/\${slug}\`);
    // Serve the status code that was stored. Next's redirect() is a 307, so
    // using it for everything would turn every 301 in the table — including
    // every slug-change redirect — into a temporary move, and search engines
    // would keep the old URL indexed and never transfer its ranking.
    if (hit) {
      if (hit.statusCode === 302) redirect(hit.to);
      else permanentRedirect(hit.to);
    }
    return <div className="nbp-not-found">Post not found</div>;
  }

  // post.categories holds category SLUGS. categoryLabel() turns each one back
  // into the category's name for display; without the catalogue it falls back
  // to a humanised slug. Drop this and your badges read "ai-search-discovery".
  //
  // getSettings() is read alongside it rather than as its own serial await —
  // both are regeneration-time reads (this page only rebuilds on
  // revalidate/settings-changed, never per view), so there's nothing to gain
  // by awaiting them one after the other.
  const [categoriesRaw, settings] = await Promise.all([listCategories(), getSettings()]);
  const categories = JSON.parse(JSON.stringify(categoriesRaw));
  const postVariant = coercePostVariant(settings.postVariant);
  // Mirrors BlogPostPage's POST_VARIANT_PRESETS (src/components/BlogPostPage.tsx),
  // trimmed to the knobs this hand-written template actually has conditionals
  // for. The real 'centered' preset also sets tocPosition: 'top' — this
  // template never renders a table of contents at all, so there is nothing to
  // reposition; 'centered' gets only the wrapper class below, which is what
  // lets the CSS narrow the content column.
  const POST_VARIANT_PRESET: Record<
    string,
    { hideCover?: boolean; showShareButtons?: boolean; showRelatedPosts?: boolean }
  > = {
    classic: {},
    centered: {},
    'split-header': {},
    minimal: { hideCover: true, showShareButtons: false, showRelatedPosts: false },
  };
  const preset = POST_VARIANT_PRESET[postVariant] ?? {};

  let relatedPosts: any[] = [];
  if (post.categories?.length) {
    const { posts } = await listPosts({
      status: 'published',
      category: post.categories[0],
      limit: 4,
    });
    relatedPosts = posts
      .filter((p) => String(p._id) !== String(post._id))
      .slice(0, 3);
  }

  const date = post.publishedAt
    ? new Date(post.publishedAt).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : '';

  // What the postVariant preset can honestly change here: whether the cover
  // renders, whether ShareButtons renders, and whether the related-posts
  // section renders. The wrapper class below (nbp-post--\${postVariant}) is
  // what drives every other visual difference (centered's narrow column,
  // etc.) through CSS alone.
  const showCover = Boolean(post.coverImage?.url) && !preset.hideCover;
  const showShareButtons = preset.showShareButtons ?? true;
  const showRelatedPosts = (preset.showRelatedPosts ?? true) && relatedPosts.length > 0;

  // The BlogPosting for this post, plus the Person and Organization nodes its
  // author/publisher properties reference — articleEntityNodes() builds exactly
  // those two, from the same helpers, so the references cannot dangle.
  // generateStructuredData() reads BLOGPANEL_SITE_URL/SITE_NAME itself; they
  // are read again here because the entity nodes are built from them directly.
  // Emitted only with BLOGPANEL_SITE_URL set, for the same reason as the
  // listing page's graph: the @ids are built on it.
  const { BLOGPANEL_SITE_URL: siteUrl, BLOGPANEL_SITE_NAME: siteName } = getEnvConfig();
  const articleGraph = siteUrl
    ? {
        '@context': 'https://schema.org',
        '@graph': [
          generateStructuredData(post),
          ...articleEntityNodes(post, siteName, siteUrl),
        ],
      }
    : null;

  // Built once and placed by the split-header conditional below, rather than
  // duplicated across both branches — mirrors BlogPostPage's own
  // headerBlock/coverBlock, which exist for the same reason.
  const headerBlock = (
    <header className="nbp-post-header">
      {post.categories?.length > 0 && (
        <div className="nbp-post-categories">
          {post.categories.map((cat: string) => (
            <a key={cat} href={\`${blogUrl}/category/\${cat}\`} className="nbp-post-category">
              {categoryLabel(cat, categories)}
            </a>
          ))}
        </div>
      )}
      <h1 className="nbp-post-title">{post.title}</h1>
      <div className="nbp-post-meta">
        <span className="nbp-post-author">{post.author?.name}</span>
        {date && (
          <>
            <span className="nbp-post-sep">&middot;</span>
            <time className="nbp-post-date">{date}</time>
          </>
        )}
        <span className="nbp-post-sep">&middot;</span>
        <span className="nbp-post-reading-time">{post.readingTime} min read</span>
      </div>
    </header>
  );

  const coverBlock = showCover && (
    <div className="nbp-post-cover">
      <img src={post.coverImage.url} alt={post.coverImage.alt || post.title} />
    </div>
  );

  return (
    <article className={\`nbp-post nbp-post--\${postVariant}\`}>
      {articleGraph && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(articleGraph) }}
        />
      )}

      <ReadingProgressBar />

      <BreadcrumbNav
        items={[
          { label: 'Home', href: '/' },
          { label: 'Blog', href: '${blogUrl}' },
          ...(post.categories?.[0]
            ? [{ label: categoryLabel(post.categories[0], categories), href: \`${blogUrl}/category/\${post.categories[0]}\` }]
            : []),
          { label: post.title },
        ]}
      />

      {postVariant === 'split-header' ? (
        <div className="nbp-post-header-split">
          {headerBlock}
          {coverBlock}
        </div>
      ) : (
        <>
          {headerBlock}
          {coverBlock}
        </>
      )}

      <div
        className="nbp-post-content"
        dangerouslySetInnerHTML={{ __html: post.contentHTML || '' }}
      />

      {showShareButtons && (
        <ShareButtons url={\`${blogUrl}/\${slug}\`} title={post.title} />
      )}

      {post.author && <AuthorCard author={post.author} />}

      {showRelatedPosts && (
        <section className="nbp-related">
          <h2 className="nbp-related-title">Related Posts</h2>
          <div className="nbp-related-grid">
            {relatedPosts.map((p) => (
              <BlogCard key={String(p._id)} post={JSON.parse(JSON.stringify(p))} categories={categories} basePath="${blogUrl}" />
            ))}
          </div>
        </section>
      )}
    </article>
  );
}
`,
    },
    {
      path: `${blogDir}/category/[slug]/page.tsx`,
      content: `import { BlogCard, BlogSearch, Pagination, CategoryList } from 'next-blogpanel/components';
import { listPosts, listCategories, getSettings, coerceListingVariant } from 'next-blogpanel/lib';

// Regenerate at most every 5 minutes; the admin API revalidates affected
// pages instantly on every change, so this is only a safety net for edits
// made directly in the database. Tune freely — this file is yours.
export const revalidate = 300;
export const dynamicParams = true;

export async function generateStaticParams() {
  const categories = await listCategories();
  return categories.map((c) => ({ slug: c.slug }));
}

interface Props {
  params: Promise<{ slug: string }>;
}

export default async function CategoryPage({ params }: Props) {
  const { slug } = await params;
  const page = 1;

  // getSettings() is read at regeneration time, not per view — see the
  // listing page's comment for why.
  const [{ posts, total }, categories, settings] = await Promise.all([
    listPosts({
      page,
      limit: 10,
      status: 'published',
      category: slug,
      sortBy: 'publishedAt',
      sortOrder: 'desc',
    }),
    listCategories(),
    getSettings(),
  ]);

  const totalPages = Math.ceil(total / 10);
  const listingVariant = coerceListingVariant(settings.listingVariant);

  return (
    <div className="nbp-blog-list">
      <div className="nbp-blog-header">
        <BlogSearch apiPath="${apiUrl}" />
      </div>

      <div className="nbp-blog-layout">
        <div className="nbp-blog-main">
          {posts.length === 0 ? (
            <div className="nbp-empty-state">
              <p>No posts found in this category.</p>
            </div>
          ) : (
            <div className={\`nbp-posts-\${listingVariant}\`}>
              {posts.map((post, index) => (
                <BlogCard
                  key={String(post._id || post.slug)}
                  post={JSON.parse(JSON.stringify(post))}
                  categories={JSON.parse(JSON.stringify(categories))}
                  basePath="${blogUrl}"
                  layout={listingVariant === 'list' || listingVariant === 'split' ? 'horizontal' : 'vertical'}
                  hideImage={
                    listingVariant === 'minimal' ||
                    listingVariant === 'timeline' ||
                    (listingVariant === 'newspaper' && index > 0)
                  }
                />
              ))}
            </div>
          )}

          {totalPages > 1 && (
            <Pagination
              currentPage={page}
              totalPages={totalPages}
              pageHref={(p) => (p === 1 ? \`${blogUrl}/category/\${slug}\` : \`${blogUrl}/category/\${slug}/page/\${p}\`)}
            />
          )}
        </div>

        {categories.length > 0 && (
          <aside className="nbp-blog-sidebar">
            <CategoryList
              categories={JSON.parse(JSON.stringify(categories))}
              activeCategory={slug}
              basePath="${blogUrl}"
            />
          </aside>
        )}
      </div>
    </div>
  );
}
`,
    },
    {
      path: `${blogDir}/category/[slug]/page/[n]/page.tsx`,
      content: `import { BlogCard, BlogSearch, Pagination, CategoryList } from 'next-blogpanel/components';
import { listPosts, listCategories, getSettings, coerceListingVariant } from 'next-blogpanel/lib';
import { notFound, redirect } from 'next/navigation';

// Regenerate at most every 5 minutes; the admin API revalidates affected
// pages instantly on every change, so this is only a safety net for edits
// made directly in the database. Tune freely — this file is yours.
export const revalidate = 300;
export const dynamicParams = true;

export async function generateStaticParams() {
  // Pagination depth per category isn't knowable cheaply at build time;
  // dynamicParams renders these on first request and caches them.
  return [];
}

export default async function CategoryPageN({ params }: { params: Promise<{ slug: string; n: string }> }) {
  const { slug, n } = await params;
  const page = parseInt(n, 10);
  if (!Number.isInteger(page) || page < 2) redirect(\`${blogUrl}/category/\${slug}\`);
  // '2abc' and '02' both parse to 2 — see the listing pagination page for why
  // only the round-tripping spelling is allowed to render.
  if (String(page) !== n) redirect(\`${blogUrl}/category/\${slug}/page/\${page}\`);

  // getSettings() is read at regeneration time, not per view — see the
  // listing page's comment for why.
  const [{ posts, total }, categories, settings] = await Promise.all([
    listPosts({ page, limit: 10, status: 'published', category: slug, sortBy: 'publishedAt', sortOrder: 'desc' }),
    listCategories(),
    getSettings(),
  ]);
  if (posts.length === 0) notFound();

  const totalPages = Math.ceil(total / 10);
  const listingVariant = coerceListingVariant(settings.listingVariant);

  return (
    <div className="nbp-blog-list">
      <div className="nbp-blog-header">
        <BlogSearch apiPath="${apiUrl}" />
      </div>

      <div className="nbp-blog-layout">
        <div className="nbp-blog-main">
          <div className={\`nbp-posts-\${listingVariant}\`}>
            {posts.map((post, index) => (
              <BlogCard
                key={String(post._id || post.slug)}
                post={JSON.parse(JSON.stringify(post))}
                categories={JSON.parse(JSON.stringify(categories))}
                basePath="${blogUrl}"
                layout={listingVariant === 'list' || listingVariant === 'split' ? 'horizontal' : 'vertical'}
                hideImage={
                  listingVariant === 'minimal' ||
                  listingVariant === 'timeline' ||
                  (listingVariant === 'newspaper' && index > 0)
                }
              />
            ))}
          </div>

          <Pagination
            currentPage={page}
            totalPages={totalPages}
            pageHref={(p) => (p === 1 ? \`${blogUrl}/category/\${slug}\` : \`${blogUrl}/category/\${slug}/page/\${p}\`)}
          />
        </div>

        {categories.length > 0 && (
          <aside className="nbp-blog-sidebar">
            <CategoryList
              categories={JSON.parse(JSON.stringify(categories))}
              activeCategory={slug}
              basePath="${blogUrl}"
            />
          </aside>
        )}
      </div>
    </div>
  );
}
`,
    },

    // ---- Admin Pages ----
    {
      path: `${adminDir}/layout.tsx`,
      content: `import { AdminLayout } from 'next-blogpanel/admin';
import 'next-blogpanel/styles/admin.css';

export default function AdminBlogLayout({ children }: { children: React.ReactNode }) {
  return (
    <AdminLayout adminPath="${adminUrl}" apiPath="${apiUrl}" basePath="${blogUrl}">
      {children}
    </AdminLayout>
  );
}
`,
    },
    {
      path: `${adminDir}/page.tsx`,
      content: `import { Dashboard } from 'next-blogpanel/admin';

export default function AdminDashboard() {
  return <Dashboard />;
}
`,
    },
    {
      path: `${adminDir}/posts/page.tsx`,
      content: `import { PostList } from 'next-blogpanel/admin';

export default function AdminPosts() {
  return <PostList />;
}
`,
    },
    {
      path: `${adminDir}/new/page.tsx`,
      content: `import { PostEditor } from 'next-blogpanel/admin';

export default function NewPost() {
  return <PostEditor />;
}
`,
    },
    {
      path: `${adminDir}/[id]/edit/page.tsx`,
      content: `import { PostEditor } from 'next-blogpanel/admin';

interface Props {
  params: Promise<{ id: string }>;
}

export default async function EditPost({ params }: Props) {
  const { id } = await params;
  return <PostEditor postId={id} />;
}
`,
    },
    {
      path: `${adminDir}/media/page.tsx`,
      content: `import { MediaLibrary } from 'next-blogpanel/admin';

export default function AdminMedia() {
  return <MediaLibrary />;
}
`,
    },
    {
      path: `${adminDir}/categories/page.tsx`,
      content: `import { CategoryManager } from 'next-blogpanel/admin';

export default function AdminCategories() {
  return <CategoryManager />;
}
`,
    },
    {
      path: `${adminDir}/settings/page.tsx`,
      content: `import { SettingsPage } from 'next-blogpanel/admin';

export default function AdminSettings() {
  return <SettingsPage />;
}
`,
    },
    {
      path: `${adminDir}/redirects/page.tsx`,
      content: `import { RedirectManager } from 'next-blogpanel/admin';

export default function AdminRedirects() {
  return <RedirectManager />;
}
`,
    },
    {
      path: `${adminDir}/audit/page.tsx`,
      content: `import { AuditLog } from 'next-blogpanel/admin';

export default function AdminAudit() {
  return <AuditLog />;
}
`,
    },
    {
      path: `${adminDir}/users/page.tsx`,
      content: `import { UserManager } from 'next-blogpanel/admin';

export default function AdminUsers() {
  return <UserManager />;
}
`,
    },
    {
      path: `${adminDir}/profile/page.tsx`,
      content: `import { ProfilePage } from 'next-blogpanel/admin';

export default function AdminProfile() {
  return <ProfilePage />;
}
`,
    },

    // ---- API Routes ----
    {
      path: `${apiDir}/posts/route.ts`,
      content: `export { GET, POST, PUT, DELETE } from 'next-blogpanel/api/posts';
`,
    },
    {
      path: `${apiDir}/media/route.ts`,
      content: `export { GET, POST, DELETE } from 'next-blogpanel/api/media';
`,
    },
    {
      path: `${apiDir}/media/file/[...key]/route.ts`,
      content: `export { GET } from 'next-blogpanel/api/media-file';
`,
    },
    {
      path: `${apiDir}/categories/route.ts`,
      content: `export { GET, POST, PUT, DELETE } from 'next-blogpanel/api/categories';
`,
    },
    {
      path: `${apiDir}/settings/route.ts`,
      content: `export { GET, PUT } from 'next-blogpanel/api/settings';
`,
    },
    {
      path: `${apiDir}/tokens/route.ts`,
      content: `export { GET, POST, DELETE } from 'next-blogpanel/api/tokens';
`,
    },
    {
      path: `${apiDir}/auth/[action]/route.ts`,
      content: `export { GET, POST } from 'next-blogpanel/api/auth';
`,
    },
    {
      path: `${apiDir}/audit/route.ts`,
      content: `export { GET } from 'next-blogpanel/api/audit';
`,
    },
    {
      path: `${apiDir}/redirects/route.ts`,
      content: `export { GET, POST, DELETE } from 'next-blogpanel/api/redirects';
`,
    },
    {
      path: `${apiDir}/users/route.ts`,
      content: `export { GET, POST, PUT } from 'next-blogpanel/api/users';
`,
    },
    {
      path: `${apiDir}/sitemap.xml/route.ts`,
      content: `export { GET } from 'next-blogpanel/api/sitemap';
`,
    },
    {
      path: `${apiDir}/rss.xml/route.ts`,
      content: `export { GET } from 'next-blogpanel/api/rss';
`,
    },
    {
      path: `${apiDir}/indexnow.txt/route.ts`,
      content: `export { GET } from 'next-blogpanel/api/indexnow-txt';\n`,
    },
    {
      path: `${apiDir}/og/[slug]/route.ts`,
      content: `export { GET } from 'next-blogpanel/api/og-image';\n`,
    },
    {
      path: `robots.txt/route.ts`,
      content: `export { GET } from 'next-blogpanel/api/robots-txt';\n`,
    },
    {
      path: `llms.txt/route.ts`,
      content: `export { GET } from 'next-blogpanel/api/llms-txt';\n`,
    },
    {
      path: `llms-full.txt/route.ts`,
      content: `export { GET_FULL as GET } from 'next-blogpanel/api/llms-txt';\n`,
    },
  ];

  return [
    setup,
    ...files.map((file) => ({
      ...file,
      content: `import '${setupSpecifier(file.path)}';\n${file.content}`,
    })),
  ];
}
