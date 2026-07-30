import type { BlogPost, BlockContent } from './types';
import { getEnvConfig, getConfig } from './config';
import { absoluteUrl } from './url';
import {
  blogNode,
  organizationNode,
  personNode,
  type BlogNode,
  type OrganizationNode,
  type PersonNode,
} from './jsonld';

export interface MetaTags {
  title: string;
  description: string;
  canonical: string;
  openGraph: {
    title: string;
    description: string;
    url: string;
    siteName: string;
    type: string;
    images: { url: string; width?: number; height?: number; alt?: string }[];
    article?: {
      publishedTime: string;
      modifiedTime: string;
      section?: string;
      tags?: string[];
    };
  };
  twitter: {
    card: string;
    title: string;
    description: string;
    images: string[];
  };
  robots?: string;
}

export function generateMetaTags(post: BlogPost): MetaTags {
  const env = getEnvConfig();
  const config = getConfig();
  const postUrl = `${env.BLOGPANEL_SITE_URL}${config.basePath}/${post.slug}`;
  const title = post.seo?.metaTitle || post.title;
  const description = post.seo?.metaDescription || post.excerpt;
  const canonical = post.seo?.canonicalUrl || postUrl;

  // Explicit override → cover image → generated card. Every post now always
  // has an og:image when BLOGPANEL_SITE_URL is set; the generated-card URL is
  // root-relative like GridFS media URLs, absolutised the same way.
  const ogImage = absoluteUrl(
    post.seo?.ogImage || post.coverImage?.url || `${config.apiPath}/og/${post.slug}`,
    env.BLOGPANEL_SITE_URL,
    'the og:image/twitter:image for a post'
  );

  return {
    title: `${title} | ${env.BLOGPANEL_SITE_NAME}`,
    description,
    canonical,
    openGraph: {
      title,
      description,
      url: postUrl,
      siteName: env.BLOGPANEL_SITE_NAME,
      type: post.seo?.ogType || 'article',
      images: ogImage
        ? [
            {
              url: ogImage,
              width: 1200,
              height: 630,
              alt: title,
            },
          ]
        : [],
      article: {
        publishedTime: post.publishedAt?.toISOString() || '',
        modifiedTime: post.updatedAt.toISOString(),
        section: post.categories[0],
        tags: post.tags,
      },
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: ogImage ? [ogImage] : [],
    },
    robots: post.seo?.noIndex ? 'noindex, nofollow' : undefined,
  };
}

export interface ArticleStructuredData {
  '@context': string;
  '@type': string;
  headline: string;
  description: string;
  image?: string;
  datePublished?: string;
  dateModified: string;
  /**
   * A reference to the post's `Person` node — `{ '@id': … }`, not an
   * embedded copy. The same author writing multiple posts otherwise gets a
   * distinct, disconnected `Person` per `BlogPosting`; a shared `@id` is what
   * lets a consumer merge them into one entity. Built by `personNode()`
   * (`./jsonld`), the same helper `articleEntityNodes()` below uses, so the
   * reference always resolves to a node this package actually emits.
   *
   * Falls back to the embedded `Person` when `BLOGPANEL_SITE_URL` is unset —
   * see `generateStructuredData()` below.
   */
  author: { '@id': string } | { '@type': 'Person'; name: string; url?: string };
  /**
   * A reference to the site's `Organization` node — see `author` above for
   * why a reference rather than an embedded `{ '@type': 'Organization', name }`,
   * and for when the embedded form comes back.
   */
  publisher: { '@id': string } | { '@type': 'Organization'; name: string };
  mainEntityOfPage: {
    '@type': string;
    '@id': string;
  };
  /**
   * The publication this post belongs to.
   *
   * `mainEntityOfPage` says which page *is* the post; `isPartOf` says which
   * blog it is part of, which is what search engines and AI crawlers read to
   * treat the URL as an article within a publication rather than a loose page.
   * Optional because it is omitted when `BLOGPANEL_SITE_URL` is unset — an
   * `@id` other documents resolve and match on cannot be relative.
   */
  isPartOf?: BlogNode;
  wordCount: number;
  articleSection?: string;
}

export function generateStructuredData(post: BlogPost): ArticleStructuredData {
  const env = getEnvConfig();
  const config = getConfig();
  const postUrl = `${env.BLOGPANEL_SITE_URL}${config.basePath}/${post.slug}`;

  return {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    description: post.excerpt,
    // Same requirement as og:image: schema.org consumers fetch the image
    // directly, so a relative path is not usable.
    image: absoluteUrl(
      post.coverImage?.url || post.seo?.ogImage,
      env.BLOGPANEL_SITE_URL,
      'the JSON-LD image for a post'
    ),
    datePublished: post.publishedAt?.toISOString(),
    dateModified: post.updatedAt.toISOString(),
    // `@id` references when the site URL is known, the embedded 1.2.0 objects
    // when it is not — the same call `BlogPostPage` makes, and for the same
    // reason `image` and `isPartOf` are dropped rather than emitted relative.
    // `#person-priya-sharma`/`#organization` with no origin resolve against
    // whatever document reads them, point at nodes that are not on the page,
    // and — worse than dangling — throw away the author's name and the
    // publisher's, which are the only properties a consumer reads off either.
    author: env.BLOGPANEL_SITE_URL
      ? { '@id': personNode(post.author, env.BLOGPANEL_SITE_URL)['@id'] }
      : {
          '@type': 'Person' as const,
          name: post.author.name,
          ...(post.author.url ? { url: post.author.url } : {}),
        },
    publisher: env.BLOGPANEL_SITE_URL
      ? { '@id': organizationNode(env.BLOGPANEL_SITE_NAME, env.BLOGPANEL_SITE_URL)['@id'] }
      : { '@type': 'Organization' as const, name: env.BLOGPANEL_SITE_NAME },
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': postUrl,
    },
    // Built by the shared helper so this and BlogPostPage's inline JSON-LD
    // cannot drift apart. Undefined — and therefore absent from the emitted
    // JSON — when BLOGPANEL_SITE_URL is unset, matching what `image` above
    // already does rather than emitting a relative @id.
    isPartOf: blogNode(config.basePath, env.BLOGPANEL_SITE_URL, env.BLOGPANEL_SITE_NAME),
    wordCount: post.wordCount,
    articleSection: post.categories[0],
  };
}

/**
 * The `Organization` and `Person` nodes `generateStructuredData()`'s
 * `author`/`publisher` reference for this post, in one call — so a consumer
 * emitting `generateStructuredData()`'s output on their own page can add the
 * two nodes it points at without re-deriving the same `@id`s by hand.
 *
 * `BlogPostPage` does not call this: it can't import anything that reads
 * `getEnvConfig()`/`getConfig()` (see the `siteUrl` prop doc on that
 * component), so it builds the same nodes directly from `organizationNode()`/
 * `personNode()` in `./jsonld` instead. This helper exists for the
 * `generateStructuredData()` consumer, not the packaged component.
 */
export function articleEntityNodes(
  post: BlogPost,
  siteName: string,
  siteUrl: string
): [OrganizationNode, PersonNode] {
  return [organizationNode(siteName, siteUrl), personNode(post.author, siteUrl)];
}

export interface FAQStructuredData {
  '@context': string;
  '@type': string;
  mainEntity: {
    '@type': string;
    name: string;
    acceptedAnswer: {
      '@type': string;
      text: string;
    };
  }[];
}

export function generateFAQStructuredData(
  faqItems: { question: string; answer: string }[]
): FAQStructuredData | null {
  if (!faqItems.length) return null;

  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqItems.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.answer,
      },
    })),
  };
}

export interface HowToStructuredData {
  '@context': string;
  '@type': string;
  name: string;
  step: {
    '@type': string;
    position: number;
    text: string;
  }[];
}

/** Leaf node types whose siblings are inline runs of the same sentence — no separator between them. */
const INLINE_LEAF_TYPES = new Set(['text', 'hardBreak']);

/**
 * Walks a HowTo title/step's content into plain text for JSON-LD.
 *
 * Children that are themselves inline leaves (`text`, `hardBreak` — the
 * makeup of a single `paragraph`) are concatenated with no separator, same as
 * markdown.ts's `inline()`. Children that are block-level nodes (multiple
 * `paragraph`s inside one `howToStep`) are joined with a single space,
 * mirroring markdown.ts's `howTo` case (`(s.content || []).map(renderBlock).join(' ')`)
 * — without it, two step paragraphs ran together as
 * "Boil water.Let it cool." with no space at all.
 */
function howToTextContent(node: BlockContent): string {
  if (node.text) return node.text;
  if (!node.content) return '';
  const separator = node.content.every((child) => INLINE_LEAF_TYPES.has(child.type)) ? '' : ' ';
  return node.content.map(howToTextContent).filter(Boolean).join(separator);
}

function findFirstHowTo(content: BlockContent[]): BlockContent | null {
  for (const node of content) {
    if (node.type === 'howTo') return node;
    if (node.content) {
      const found = findFirstHowTo(node.content);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Mirrors `generateFAQStructuredData`'s contract (null when the block is
 * absent) but, unlike it, walks the post's own TipTap content rather than
 * taking pre-extracted items — there is no `extractHowToItems()` counterpart
 * to `extractFAQItems()` in `editor/renderer.ts`, so the walk lives here.
 */
export function generateHowToStructuredData(post: BlogPost): HowToStructuredData | null {
  const howTo = findFirstHowTo(post.content || []);
  if (!howTo || !howTo.content) return null;

  const title = howTo.content.find((c) => c.type === 'howToTitle');
  const steps = howTo.content.filter((c) => c.type === 'howToStep');

  return {
    '@context': 'https://schema.org',
    '@type': 'HowTo',
    name: title ? howToTextContent(title) : '',
    step: steps.map((s, i) => ({
      '@type': 'HowToStep',
      position: i + 1,
      text: howToTextContent(s),
    })),
  };
}

export interface BreadcrumbStructuredData {
  '@context': string;
  '@type': string;
  itemListElement: {
    '@type': string;
    position: number;
    name: string;
    item?: string;
  }[];
}

export function generateBreadcrumbs(
  post: BlogPost,
  categoryName?: string
): BreadcrumbStructuredData {
  const env = getEnvConfig();
  const config = getConfig();
  const items: BreadcrumbStructuredData['itemListElement'] = [
    {
      '@type': 'ListItem',
      position: 1,
      name: 'Home',
      item: env.BLOGPANEL_SITE_URL,
    },
    {
      '@type': 'ListItem',
      position: 2,
      name: 'Blog',
      item: `${env.BLOGPANEL_SITE_URL}${config.basePath}`,
    },
  ];

  if (categoryName && post.categories[0]) {
    items.push({
      '@type': 'ListItem',
      position: 3,
      name: categoryName,
      item: `${env.BLOGPANEL_SITE_URL}${config.basePath}/category/${post.categories[0]}`,
    });
    items.push({
      '@type': 'ListItem',
      position: 4,
      name: post.title,
    });
  } else {
    items.push({
      '@type': 'ListItem',
      position: 3,
      name: post.title,
    });
  }

  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items,
  };
}
