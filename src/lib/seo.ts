import type { BlogPost } from './types';
import { getEnvConfig, getConfig } from './config';
import { absoluteUrl } from './url';
import { blogNode, type BlogNode } from './jsonld';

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

  // og:image and twitter:image must be absolute — crawlers fetch them out of
  // band, with no document to resolve a relative path against. The GridFS
  // default stores root-relative URLs (`/api/blog/media/file/…`), so without
  // this every social preview on a default install would break silently;
  // R2's already-absolute URLs pass through untouched.
  const ogImage = absoluteUrl(
    post.seo?.ogImage || post.coverImage?.url,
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
  author: {
    '@type': string;
    name: string;
    url?: string;
  };
  publisher: {
    '@type': string;
    name: string;
  };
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
    author: {
      '@type': 'Person',
      name: post.author.name,
      url: post.author.url,
    },
    publisher: {
      '@type': 'Organization',
      name: env.BLOGPANEL_SITE_NAME,
    },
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
