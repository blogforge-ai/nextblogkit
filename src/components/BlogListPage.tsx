import React from 'react';
import { BlogCard } from './BlogCard';
import { BlogSearch } from './BlogSearch';
import { Pagination } from './Pagination';
import { CategoryList } from './CategoryList';
import { organizationNode, webSiteNode } from '../lib/jsonld';
import { coerceListingVariant, type ListingVariant } from '../lib/types';

export interface BlogListSlots {
  header?: React.ReactNode;
  footer?: React.ReactNode;
  beforePosts?: React.ReactNode;
  afterPosts?: React.ReactNode;
  sidebar?: React.ReactNode;
  renderCard?: (post: any) => React.ReactNode;
}

interface BlogListPageProps {
  posts: any[];
  total: number;
  page?: number;
  postsPerPage?: number;
  /**
   * The blog's categories. Feeds the sidebar list *and* the slug → name lookup
   * every `BlogCard` uses for its badges, so pass it even when
   * `showCategories` is false.
   */
  categories?: any[];
  activeCategory?: string;
  showCategories?: boolean;
  /** Leave zero-post categories out of the sidebar. See `CategoryList.hideEmpty`. */
  hideEmptyCategories?: boolean;
  showSearch?: boolean;
  /** @deprecated alias for `variant` — kept for pre-1.4.0 call sites; `variant` wins when both are set. */
  layout?: 'grid' | 'list' | 'magazine';
  /** Which of the nine admin-selectable listing layouts to render. Wins over `layout` when both are set. */
  variant?: ListingVariant;
  basePath?: string;
  apiPath?: string;
  /**
   * Absolute origin of the site, e.g. `https://example.com` — the value of
   * `BLOGPANEL_SITE_URL`. Passed as a prop rather than read internally, for
   * the same reason `BlogPostPage` takes it as a prop: this file has no
   * `'use client'` directive of its own, but it ships from the same
   * `next-blogpanel/components` barrel as genuine client components, and
   * `BLOGPANEL_*` variables are server-only — reading one here would break
   * the moment this component renders from a client module graph.
   *
   * Used to build the `WebSite`/`Organization` JSON-LD entity nodes. Omitted,
   * like `BlogPostPage`'s `isPartOf`, when not given — a bare `#website`
   * fragment with no origin is not something another document can resolve.
   */
  siteUrl?: string;
  /**
   * Name of the publication, used for the `WebSite`/`Organization` nodes —
   * the value of `BLOGPANEL_SITE_NAME`, passed as a prop for the same reason
   * `siteUrl` is. Falls back to `DEFAULT_BLOG_NAME` ("Blog") when omitted,
   * same as the nodes' own builders do.
   */
  siteName?: string;
  className?: string;
  slots?: BlogListSlots;
}

export function BlogListPage({
  posts,
  total,
  page = 1,
  postsPerPage = 10,
  categories = [],
  activeCategory,
  showCategories = true,
  hideEmptyCategories = false,
  showSearch = true,
  layout = 'grid',
  variant,
  basePath = '/blog',
  apiPath = '/api/blog',
  siteUrl = '',
  siteName,
  className = '',
  slots,
}: BlogListPageProps) {
  const totalPages = Math.ceil(total / postsPerPage);

  // WebSite + Organization entity nodes. searchPath is basePath, not the site
  // root: `BlogSearch` (rendered below) lives on this listing page, so that
  // is where the SearchAction's urlTemplate actually resolves to. Omitted
  // entirely when siteUrl is unknown, matching BlogPostPage's isPartOf/entity
  // node omission — see the siteUrl prop doc above.
  const entityNodes = siteUrl
    ? [webSiteNode(siteName || '', siteUrl, basePath), organizationNode(siteName || '', siteUrl)]
    : [];

  // `variant` wins over the deprecated `layout` alias when both are set.
  // `layout`'s destructured default of `'grid'` is what makes the no-props
  // case coerce silently to `'grid'` below.
  const resolved: ListingVariant = variant ? coerceListingVariant(variant) : coerceListingVariant(layout);

  return (
    <>
      {entityNodes.length > 0 && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({ '@context': 'https://schema.org', '@graph': entityNodes }),
          }}
        />
      )}
      {slots?.header}
      <div className={`nbp-blog-list ${className}`}>
        <div className="nbp-blog-header">
          {showSearch && <BlogSearch apiPath={apiPath} />}
        </div>

        {slots?.beforePosts}

        <div className="nbp-blog-layout">
          <div className="nbp-blog-main">
            {posts.length === 0 ? (
              <div className="nbp-empty-state">
                <p>No posts found.</p>
              </div>
            ) : (
              <div className={`nbp-posts-${resolved}`}>
                {posts.map((post, index) =>
                  slots?.renderCard ? (
                    slots.renderCard(post)
                  ) : (
                    <BlogCard
                      key={String(post._id || post.slug)}
                      post={post}
                      layout={resolved === 'list' || resolved === 'split' ? 'horizontal' : 'vertical'}
                      hideImage={
                        resolved === 'minimal' ||
                        resolved === 'timeline' ||
                        (resolved === 'newspaper' && index > 0)
                      }
                      basePath={basePath}
                      categories={categories}
                    />
                  )
                )}
              </div>
            )}

            {totalPages > 1 && (
              <Pagination
                currentPage={page}
                totalPages={totalPages}
                basePath={basePath}
                category={activeCategory}
              />
            )}
          </div>

          {slots?.sidebar || (showCategories && categories.length > 0 && (
            <aside className="nbp-blog-sidebar">
              <CategoryList
                categories={categories}
                activeCategory={activeCategory}
                basePath={basePath}
                hideEmpty={hideEmptyCategories}
              />
            </aside>
          ))}
        </div>

        {slots?.afterPosts}
      </div>
      {slots?.footer}
    </>
  );
}
