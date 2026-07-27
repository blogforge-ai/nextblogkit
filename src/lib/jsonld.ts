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
  name: string
): BlogNode | undefined {
  const id = absoluteUrl(
    basePath || '/',
    siteUrl,
    'the JSON-LD isPartOf link from a post to its blog'
  );
  if (!id) return undefined;

  return { '@type': 'Blog', '@id': id, name };
}
