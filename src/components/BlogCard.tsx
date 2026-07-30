import { categoryLabel, type CategoryRef } from '../lib/categories';

interface BlogCardProps {
  post: {
    slug: string;
    title: string;
    excerpt: string;
    coverImage?: { url: string; alt?: string };
    categories: string[];
    publishedAt?: string;
    readingTime: number;
    author: { name: string; avatar?: string };
  };
  layout?: 'vertical' | 'horizontal';
  /** Suppress the cover image entirely — used by the image-free listing variants (`minimal`, `timeline`) and by `newspaper` for every card after the lead. */
  hideImage?: boolean;
  basePath?: string;
  /**
   * The blog's categories, for turning the slugs in `post.categories` into
   * human labels. Pass `listCategories()` straight through.
   *
   * Optional, and the card renders fine without it — a slug-shaped value is
   * humanised (`ai-search-discovery` → "Ai Search Discovery") and anything
   * else is shown verbatim. Pass it when you have it: only the catalogue can
   * turn `ai-search-discovery` back into "AI Search & Discovery", and a badge
   * showing a URL slug is exactly the regression that normalising
   * `post.categories` to slugs would otherwise cause. See `lib/categories.ts`.
   */
  categories?: CategoryRef[];
  className?: string;
}

export function BlogCard({
  post,
  layout = 'vertical',
  hideImage = false,
  basePath = '/blog',
  categories,
  className = '',
}: BlogCardProps) {
  const date = post.publishedAt
    ? new Date(post.publishedAt).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : '';

  return (
    <article className={`nbp-card nbp-card-${layout} ${className}`}>
      <a href={`${basePath}/${post.slug}`} className="nbp-card-link">
        {post.coverImage?.url && !hideImage && (
          <div className="nbp-card-image">
            <img
              src={post.coverImage.url}
              alt={post.coverImage.alt || post.title}
              loading="lazy"
            />
          </div>
        )}
        <div className="nbp-card-content">
          {post.categories.length > 0 && (
            <div className="nbp-card-categories">
              {post.categories.map((cat) => (
                <span key={cat} className="nbp-card-category">
                  {categoryLabel(cat, categories)}
                </span>
              ))}
            </div>
          )}
          <h2 className="nbp-card-title">{post.title}</h2>
          <p className="nbp-card-excerpt">{post.excerpt}</p>
          <div className="nbp-card-meta">
            {post.author.avatar && (
              <img
                src={post.author.avatar}
                alt={post.author.name}
                className="nbp-card-avatar"
              />
            )}
            <span className="nbp-card-author">{post.author.name}</span>
            {date && (
              <>
                <span className="nbp-card-sep">&middot;</span>
                <time className="nbp-card-date">{date}</time>
              </>
            )}
            <span className="nbp-card-sep">&middot;</span>
            <span className="nbp-card-reading-time">{post.readingTime} min read</span>
          </div>
        </div>
      </a>
    </article>
  );
}
