import React from 'react';
import { TableOfContentsComponent } from './TableOfContents';
import { ShareButtons } from './ShareButtons';
import { AuthorCard } from './AuthorCard';
import { ReadingProgressBar } from './ReadingProgressBar';
import { BreadcrumbNav } from './BreadcrumbNav';
import { BlogCard } from './BlogCard';
import { absoluteUrl } from '../lib/url';
import { generateHowToStructuredData } from '../lib/seo';
import { blogNode, organizationNode, personNode } from '../lib/jsonld';
import { categoryLabel, type CategoryRef } from '../lib/categories';
import { coercePostVariant, type PostVariant } from '../lib/types';

export interface BlogPostSlots {
  header?: React.ReactNode;
  footer?: React.ReactNode;
  beforeContent?: React.ReactNode;
  afterContent?: React.ReactNode;
}

/**
 * Per-variant overrides of the component's own toggles. Only the properties
 * a variant actually changes are present; everything else falls through to
 * the prop's own default. Precedence, enforced where these are consulted
 * below: explicit prop > preset > component default — which is why
 * `tocPosition`, `showRelatedPosts` and `showShareButtons` lose their
 * destructuring defaults below (see the resolution just after the `post`
 * guard): a destructured default would make "not passed" indistinguishable
 * from "explicitly passed the default value", and the preset would never get
 * a chance to apply.
 */
const POST_VARIANT_PRESETS: Record<
  PostVariant,
  {
    tocPosition?: 'sidebar' | 'top' | 'none';
    showRelatedPosts?: boolean;
    showShareButtons?: boolean;
    hideCover?: boolean;
  }
> = {
  classic: {},
  centered: { tocPosition: 'top' },
  'split-header': {},
  minimal: { tocPosition: 'none', showRelatedPosts: false, showShareButtons: false, hideCover: true },
};

interface BlogPostPageProps {
  post: any;
  relatedPosts?: any[];
  showTOC?: boolean;
  tocPosition?: 'sidebar' | 'top' | 'none';
  showAuthor?: boolean;
  showRelatedPosts?: boolean;
  showShareButtons?: boolean;
  showReadingProgress?: boolean;
  basePath?: string;
  /**
   * Absolute origin of the site, e.g. `https://example.com` — the value of
   * `BLOGPANEL_SITE_URL`. Passed as a prop rather than read internally.
   *
   * This file has no `'use client'` directive of its own — it is a Server
   * Component — so that alone isn't why it can't just call `getEnvConfig()`.
   * The reason is the barrel it ships through: `BlogPostPage` is exported
   * from `next-blogpanel/components` alongside genuine client components
   * (`BlogSearch`, `ShareButtons`, `TableOfContents`, …), and this package
   * does not control which context a consuming app renders it from. Reading
   * `BLOGPANEL_SITE_URL` here would break the moment this component ends up
   * in a client module graph, since `BLOGPANEL_*` variables are server-only
   * and are never inlined into a browser bundle. Accepting `siteUrl` as a
   * prop keeps the component correct regardless of where it's rendered from.
   *
   * Used to absolutise the JSON-LD URLs. The default GridFS media URL is
   * root-relative (`/api/blog/media/file/…`) and schema.org consumers fetch
   * `image` out of band, so without this the `image` property is omitted
   * rather than emitted as an unresolvable path.
   */
  siteUrl?: string;
  /**
   * Name of the publication, used for the `Blog` node the post's `isPartOf`
   * points at — the value of `BLOGPANEL_SITE_NAME`, passed as a prop for the
   * same reason `siteUrl` is. Falls back to the label derived from `basePath`
   * ("Blog", "Articles"), so the node is still emitted without it.
   */
  siteName?: string;
  /**
   * The blog's categories, for turning the slugs in `post.categories` into
   * human labels in the header, the breadcrumbs and the related-post cards.
   * Pass `listCategories()` straight through. Optional — without it, slugs are
   * humanised and non-slug values render verbatim. See `lib/categories.ts`.
   */
  categories?: CategoryRef[];
  className?: string;
  slots?: BlogPostSlots;
  /** Which of the four admin-selectable post layouts to render. Defaults to `'classic'` — today's rendering, unchanged. */
  variant?: PostVariant;
}

export function BlogPostPage({
  post,
  relatedPosts = [],
  showTOC = true,
  tocPosition,
  showAuthor = true,
  showRelatedPosts,
  showShareButtons,
  showReadingProgress = true,
  basePath = '/blog',
  siteUrl = '',
  siteName,
  categories,
  className = '',
  slots,
  variant,
}: BlogPostPageProps) {
  if (!post) {
    return <div className="nbp-not-found">Post not found</div>;
  }

  // Precedence: explicit prop > variant preset > component default. Only
  // possible because `tocPosition`/`showRelatedPosts`/`showShareButtons` above
  // have no destructuring default — `undefined` here means "the caller didn't
  // pass it", distinct from a caller explicitly passing the default value.
  const resolvedVariant = coercePostVariant(variant);
  const preset = POST_VARIANT_PRESETS[resolvedVariant];
  const resolvedTocPosition = tocPosition ?? preset.tocPosition ?? 'sidebar';
  const resolvedShowRelatedPosts = showRelatedPosts ?? preset.showRelatedPosts ?? true;
  const resolvedShowShareButtons = showShareButtons ?? preset.showShareButtons ?? true;
  const hideCover = preset.hideCover ?? false;

  // Extract headings from HTML for TOC
  const headings: { id: string; text: string; level: number }[] = [];
  const headingRegex = /<h([2-4])\s+id="([^"]*)"[^>]*>(.*?)<\/h[2-4]>/gi;
  let match;
  while ((match = headingRegex.exec(post.contentHTML || '')) !== null) {
    headings.push({
      level: parseInt(match[1]),
      id: match[2],
      text: match[3].replace(/<[^>]+>/g, ''),
    });
  }

  const date = post.publishedAt
    ? new Date(post.publishedAt).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : '';

  const postUrl = `${basePath}/${post.slug}`;
  // Page URLs stay relative when no siteUrl is given (unchanged behaviour);
  // the image is dropped instead, because an unresolvable image URL is worse
  // than no image property at all.
  const ldUrl = (path: string) => absoluteUrl(path, siteUrl) ?? path;
  const ldImage = absoluteUrl(
    post.coverImage?.url || post.seo?.ogImage,
    siteUrl,
    'the JSON-LD image on BlogPostPage (pass the siteUrl prop)'
  );
  const blogLabel = (() => {
    const segment = basePath.split('/').filter(Boolean).pop() || 'Blog';
    return segment.charAt(0).toUpperCase() + segment.slice(1);
  })();
  const hasTOC = showTOC && resolvedTocPosition !== 'none' && headings.length > 2;
  const hasSidebarTOC = hasTOC && resolvedTocPosition === 'sidebar';
  const label = (cat: string) => categoryLabel(cat, categories);

  // Built by the shared helper, not inline: `generateStructuredData()` in
  // lib/seo.ts emits the same node for consumers who build their own page, and
  // two inline copies of it would drift. Omitted entirely when siteUrl is
  // unknown — an `@id` is meant to be resolved and matched on, so a relative
  // one is invalid rather than approximate.
  // No `|| blogLabel` fallback: the name has to match what
  // `generateStructuredData()` emits for the same install, and that reads
  // BLOGPANEL_SITE_NAME (whose own default is DEFAULT_BLOG_NAME). Deriving
  // "Articles" from basePath here made the two paths disagree. blogLabel is
  // still the right answer for the breadcrumb, which is a UI label, not an
  // identifier shared with another document.
  const isPartOf = blogNode(basePath, siteUrl, siteName);

  // Organization + Person nodes for the entity graph. `blogPostingLd.author`
  // below is built as a `{ '@id': … }` reference into `authorNode`, not a
  // second, disconnected copy — JSON-LD consumers (including Google) merge
  // nodes by `@id` equality, not by a matching `name` string, so shipping both
  // an embedded `{'@type':'Person', name}` here and a separate Person node
  // with an `@id` on the same page would be exactly the "many islands"
  // problem entity `@id`s exist to eliminate.
  // Cannot call `articleEntityNodes()` from lib/seo.ts here: that module reads
  // `getEnvConfig()`, which is exactly what the `siteUrl` prop doc above says
  // this component must not do. `organizationNode()`/`personNode()` live in
  // `./jsonld`, which is free of that dependency, same as `blogNode` above.
  // Both undefined, like `isPartOf`, when `siteUrl` is unknown — a bare
  // `#organization`/`#person-…` fragment with no origin is not something
  // another document can resolve, and a reference to a Person node that
  // isn't even on the page would be worse than the embedded fallback below.
  const orgNode = siteUrl ? organizationNode(siteName || '', siteUrl) : undefined;
  const authorNode = siteUrl
    ? personNode(post.author?.name ? post.author : { name: 'Unknown' }, siteUrl)
    : undefined;
  const entityNodes = orgNode && authorNode ? [orgNode, authorNode] : [];

  // Build JSON-LD structured data
  const blogPostingLd = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    description: post.excerpt || '',
    image: ldImage,
    datePublished: post.publishedAt || undefined,
    dateModified: post.updatedAt || post.publishedAt || undefined,
    // Reference into the Person node above (`authorNode`) when siteUrl makes
    // one available on the page; otherwise the embedded copy, since a
    // reference to a node that isn't rendered anywhere would dangle.
    author: authorNode
      ? { '@id': authorNode['@id'] }
      : {
          '@type': 'Person',
          name: post.author?.name || 'Unknown',
          ...(post.author?.url ? { url: post.author.url } : {}),
        },
    mainEntityOfPage: { '@type': 'WebPage', '@id': ldUrl(postUrl) },
    ...(isPartOf ? { isPartOf } : {}),
    ...(post.wordCount ? { wordCount: post.wordCount } : {}),
    ...(post.categories?.[0] ? { articleSection: label(post.categories[0]) } : {}),
  };

  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: ldUrl('/') },
      { '@type': 'ListItem', position: 2, name: blogLabel, item: ldUrl(basePath) },
      ...(post.categories?.[0]
        ? [
            { '@type': 'ListItem', position: 3, name: label(post.categories[0]), item: ldUrl(`${basePath}/category/${post.categories[0]}`) },
            { '@type': 'ListItem', position: 4, name: post.title },
          ]
        : [{ '@type': 'ListItem', position: 3, name: post.title }]),
    ],
  };

  // Extract FAQ items from content HTML for FAQPage schema
  const faqItems: { question: string; answer: string }[] = [];
  const faqRegex = /<div[^>]*class="nbp-faq-question"[^>]*>(.*?)<\/div>\s*<div[^>]*class="nbp-faq-answer"[^>]*>(.*?)<\/div>/gis;
  let faqMatch;
  while ((faqMatch = faqRegex.exec(post.contentHTML || '')) !== null) {
    faqItems.push({
      question: faqMatch[1].replace(/<[^>]+>/g, '').trim(),
      answer: faqMatch[2].replace(/<[^>]+>/g, '').trim(),
    });
  }

  const faqLd = faqItems.length > 0 ? {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqItems.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  } : null;

  // HowTo structured data, built from the post's own TipTap content (unlike
  // faqLd above, there is no HTML-regex extraction step to mirror here — see
  // generateHowToStructuredData in lib/seo.ts). null when the post has no
  // `howTo` block, or no `content` at all (e.g. a page that only passes
  // contentHTML), same "absent -> no script tag" contract as faqLd.
  const howToLd = generateHowToStructuredData(post);

  // Built once and placed by the conditional wrapper below, rather than
  // duplicated across a split-header/default branch — the `split-header`
  // variant's only markup delta is the wrapper these two sit inside, not a
  // second implementation of the header or the cover.
  const headerBlock = (
    <header className="nbp-post-header">
      {post.categories?.length > 0 && (
        <div className="nbp-post-categories">
          {post.categories.map((cat: string) => (
            <a key={cat} href={`${basePath}/category/${cat}`} className="nbp-post-category">
              {label(cat)}
            </a>
          ))}
        </div>
      )}
      <h1 className="nbp-post-title">{post.title}</h1>
      <div className="nbp-post-meta">
        {post.author?.avatar && (
          <img src={post.author.avatar} alt={post.author.name} className="nbp-post-avatar" />
        )}
        <span className="nbp-post-author">{post.author?.name}</span>
        {date && (
          <>
            <span className="nbp-post-sep">&middot;</span>
            <time className="nbp-post-date" dateTime={String(post.publishedAt)}>
              {date}
            </time>
          </>
        )}
        <span className="nbp-post-sep">&middot;</span>
        <span className="nbp-post-reading-time">{post.readingTime} min read</span>
      </div>
    </header>
  );

  const coverBlock = post.coverImage?.url && !hideCover && (
    <div className="nbp-post-cover">
      <img
        src={post.coverImage.url}
        alt={post.coverImage.alt || post.title}
        className="nbp-post-cover-img"
      />
    </div>
  );

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(blogPostingLd) }}
      />
      {entityNodes.length > 0 && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({ '@context': 'https://schema.org', '@graph': entityNodes }),
          }}
        />
      )}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbLd) }}
      />
      {faqLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(faqLd) }}
        />
      )}
      {howToLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(howToLd) }}
        />
      )}
      {slots?.header}
      <article
        className={`nbp-post nbp-post--${resolvedVariant} ${hasSidebarTOC ? 'nbp-post-with-toc' : ''} ${className}`}
      >
        {showReadingProgress && <ReadingProgressBar />}

        <BreadcrumbNav
          items={[
            { label: 'Home', href: '/' },
            { label: blogLabel, href: basePath },
            ...(post.categories?.[0]
              ? [{ label: label(post.categories[0]), href: `${basePath}/category/${post.categories[0]}` }]
              : []),
            { label: post.title },
          ]}
        />

        {resolvedVariant === 'split-header' ? (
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

        {hasTOC && resolvedTocPosition === 'top' && (
          <div className="nbp-post-toc-inline">
            <TableOfContentsComponent headings={headings} />
          </div>
        )}

        {slots?.beforeContent}

        <div className="nbp-post-layout">
          {hasSidebarTOC && (
            <aside className="nbp-post-toc-sidebar">
              <TableOfContentsComponent headings={headings} />
            </aside>
          )}

          <div
            className="nbp-post-content"
            dangerouslySetInnerHTML={{ __html: post.contentHTML || '' }}
          />
        </div>

        {slots?.afterContent}

        {post.tags?.length > 0 && (
          <div className="nbp-post-tags">
            {post.tags.map((tag: string) => (
              <a key={tag} href={`${basePath}?tag=${tag}`} className="nbp-tag">
                #{tag}
              </a>
            ))}
          </div>
        )}

        {resolvedShowShareButtons && (
          <ShareButtons url={postUrl} title={post.title} />
        )}

        {showAuthor && post.author && (post.author.bio || post.author.avatar) && (
          <AuthorCard author={post.author} />
        )}

        {resolvedShowRelatedPosts && relatedPosts.length > 0 && (
          <section className="nbp-related">
            <h2 className="nbp-related-title">Related Posts</h2>
            <div className="nbp-related-grid">
              {relatedPosts.map((p) => (
                <BlogCard
                  key={String(p._id || p.slug)}
                  post={p}
                  basePath={basePath}
                  categories={categories}
                />
              ))}
            </div>
          </section>
        )}
      </article>
      {slots?.footer}
    </>
  );
}
