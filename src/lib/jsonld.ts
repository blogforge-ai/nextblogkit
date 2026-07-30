/**
 * Shared JSON-LD node builders.
 *
 * This package emits `BlogPosting` structured data from two independent
 * places — `generateStructuredData()` in `./seo` (for consumers building their
 * own page) and `BlogPostPage` (for consumers using the page-level component).
 * Anything defined inline in both drifts: they were written months apart and
 * already disagree on which properties they emit. Nodes that must be identical
 * live here and are imported by both.
 *
 * Free of environment and configuration access, and of Node built-ins, so the
 * component side can import it from a client module graph — the same
 * constraint `./url` is written to. Callers supply the site URL.
 */
import { absoluteUrl } from './url';

/**
 * Fallback name for the `Blog` node when nothing configures one.
 *
 * Lives here, and is imported by `./config` as the default for
 * `BLOGPANEL_SITE_NAME`, so the two JSON-LD paths cannot disagree about it.
 * They did: `generateStructuredData()` read the env default while
 * `BlogPostPage` — which cannot read server-only env vars — fell back to a
 * label derived from `basePath`, so an install with a `/articles` blog and no
 * `BLOGPANEL_SITE_NAME` emitted two `Blog` nodes sharing one `@id` with
 * different names. The dependency runs this way (leaf → consumer) because
 * this module must stay importable from a client module graph, and `./config`
 * is not.
 */
export const DEFAULT_BLOG_NAME = 'Blog';

/**
 * The parent publication a `BlogPosting` belongs to.
 *
 * `mainEntityOfPage` says which page *is* this post. `isPartOf` says which
 * publication the post belongs to, which is what search engines and AI
 * crawlers read to treat a URL as an article in a blog rather than a loose
 * page — it is the link that carries citation context.
 */
export interface BlogNode {
  '@type': 'Blog';
  '@id': string;
  name: string;
}

/**
 * Builds the `Blog` node a post's `isPartOf` points at, or `undefined` when
 * the site URL is not known.
 *
 * `@id` is an identifier other documents are expected to resolve and match on,
 * so a relative one is not a smaller version of the right answer — two sites
 * would claim the same `@id`, and no crawler can resolve it without a base.
 * When `siteUrl` is empty the property is therefore omitted entirely, which is
 * the same call `absoluteUrl()` already makes for `og:image` and the JSON-LD
 * `image`: emit nothing rather than something invalid.
 */
export function blogNode(
  basePath: string,
  siteUrl: string | null | undefined,
  name?: string | null
): BlogNode | undefined {
  const id = absoluteUrl(
    basePath || '/',
    siteUrl,
    'the JSON-LD isPartOf link from a post to its blog'
  );
  if (!id) return undefined;

  // The fallback is applied here rather than by each caller, so that a caller
  // that has no name to give cannot invent a different one.
  return { '@type': 'Blog', '@id': id, name: (name || '').trim() || DEFAULT_BLOG_NAME };
}

/**
 * The publication as a schema.org entity, referenced (not re-embedded) from
 * every node that names a publisher — the `BlogPosting.publisher` built by
 * `generateStructuredData()`/`articleEntityNodes()` and the `WebSite` built by
 * `webSiteNode()` below both point at this same `@id`.
 */
export interface OrganizationNode {
  '@type': 'Organization';
  '@id': string;
  name: string;
  url: string;
  logo?: string;
}

/**
 * Builds the `Organization` node the publication is described by.
 *
 * `@id` is a bare fragment on `siteUrl` (`#organization`) rather than a path,
 * because there is exactly one per site — nothing else needs to disambiguate
 * it. `logoUrl` goes through `absoluteUrl()` for the same reason every other
 * schema.org image in this package does: consumers fetch it out of band, so a
 * relative path is not usable.
 *
 * `siteName` falls back to `DEFAULT_BLOG_NAME` rather than emitting an empty
 * string, matching `blogNode()` — a caller that has no name to give (the
 * component props path, where `siteName` is optional) still gets the same
 * name `blogNode()` would fall back to for the same install.
 *
 * `url` is the site itself, always present — unlike `logo`, it needs no
 * `absoluteUrl()` guard because `siteUrl` is already the value every caller
 * derives `@id` from; the spec (name, logo — default OG image — URL) lists it
 * alongside `logo` as one of this node's three properties. No caller in this
 * package currently has a settings-sourced default OG image to pass as
 * `logoUrl` (`BlogListPage`/`BlogPostPage` are client components with no
 * access to `getSettings()`), so `logo` stays the optional param it already
 * was rather than gaining a default here.
 */
export function organizationNode(
  siteName: string,
  siteUrl: string,
  logoUrl?: string
): OrganizationNode {
  const logo = absoluteUrl(logoUrl, siteUrl, 'the JSON-LD Organization logo');
  return {
    '@type': 'Organization',
    '@id': `${siteUrl}#organization`,
    name: (siteName || '').trim() || DEFAULT_BLOG_NAME,
    url: siteUrl,
    ...(logo ? { logo } : {}),
  };
}

/**
 * A `BlogPosting`'s author as a schema.org entity, referenced (not
 * re-embedded) from `generateStructuredData()`'s `author` property.
 */
export interface PersonNode {
  '@type': 'Person';
  '@id': string;
  name: string;
  image?: string;
  url?: string;
}

/**
 * Lowercases, replaces every run of non-alphanumeric characters with a single
 * `-`, and trims leading/trailing `-`.
 *
 * Not `generateSlug()` from `./slug`: that helper is written for post slugs —
 * it *strips* punctuation like apostrophes rather than turning it into a
 * separator, and it exists in a module whose other export takes a MongoDB
 * `Collection`. This file's contract (see the header comment) is to stay
 * importable from a client module graph, so it does not reach into a module
 * shaped around a database dependency for a three-line string transform.
 */
function slugifyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Builds the `Person` node a post's author is described by.
 *
 * `@id` is derived from the slugified name rather than a database id, because
 * neither JSON-LD path (`generateStructuredData()` nor `BlogPostPage`) has a
 * stable author id to hand — `post.author` is a denormalised snapshot, not a
 * reference to an authors collection. Deriving it from the name means the same
 * author writing multiple posts is described by the same node wherever a
 * consumer resolves this `@id`, and two authors sharing a name is an accepted
 * collision, not a correctness requirement this package can make stronger
 * without an authors collection to key off.
 */
export function personNode(
  author: { name: string; avatar?: string; url?: string },
  siteUrl: string
): PersonNode {
  const image = absoluteUrl(author.avatar, siteUrl, 'the JSON-LD Person image');
  return {
    '@type': 'Person',
    '@id': `${siteUrl}#person-${slugifyName(author.name)}`,
    name: author.name,
    ...(image ? { image } : {}),
    ...(author.url ? { url: author.url } : {}),
  };
}

/**
 * The site itself as a schema.org entity, carrying the sitelinks
 * `SearchAction` that tells search engines a query box exists and where it
 * submits to.
 */
export interface WebSiteNode {
  '@type': 'WebSite';
  '@id': string;
  name: string;
  url: string;
  potentialAction: {
    '@type': 'SearchAction';
    target: {
      '@type': 'EntryPoint';
      urlTemplate: string;
    };
    'query-input': string;
  };
}

/**
 * Builds the `WebSite` node, with `potentialAction` pointing at the listing
 * page's search — `searchPath` is the blog's `basePath`, since that is where
 * `BlogSearch` lives, not the site root.
 */
export function webSiteNode(siteName: string, siteUrl: string, searchPath: string): WebSiteNode {
  return {
    '@type': 'WebSite',
    '@id': `${siteUrl}#website`,
    name: (siteName || '').trim() || DEFAULT_BLOG_NAME,
    url: siteUrl,
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${siteUrl}${searchPath}?q={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  };
}
