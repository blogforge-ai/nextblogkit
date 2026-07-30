interface PaginationProps {
  currentPage: number;
  totalPages: number;
  basePath?: string;
  category?: string;
  className?: string;
  /**
   * When present, replaces the query-string href builder for every link —
   * scaffolded ISR templates pass a path builder (p === 1 ? '/blog' :
   * `/blog/page/${p}`). When absent, behavior is byte-identical to the
   * pre-1.4.0 query-string URLs, so existing installs are unaffected.
   */
  pageHref?: (page: number) => string;
}

function buildHref(basePath: string, page: number, category?: string) {
  const params = new URLSearchParams();
  if (page > 1) params.set('page', String(page));
  if (category) params.set('category', category);
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

export function Pagination({
  currentPage,
  totalPages,
  basePath = '/blog',
  category,
  className = '',
  pageHref,
}: PaginationProps) {
  if (totalPages <= 1) return null;

  const href = (page: number) => (pageHref ? pageHref(page) : buildHref(basePath, page, category));

  const pages: (number | string)[] = [];
  const maxVisible = 5;

  if (totalPages <= maxVisible + 2) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else {
    pages.push(1);
    const start = Math.max(2, currentPage - 1);
    const end = Math.min(totalPages - 1, currentPage + 1);

    if (start > 2) pages.push('...');
    for (let i = start; i <= end; i++) pages.push(i);
    if (end < totalPages - 1) pages.push('...');
    pages.push(totalPages);
  }

  return (
    <nav className={`nbp-pagination ${className}`}>
      {currentPage > 1 ? (
        <a href={href(currentPage - 1)} className="nbp-pagination-btn">
          Previous
        </a>
      ) : (
        <span className="nbp-pagination-btn disabled">Previous</span>
      )}

      <div className="nbp-pagination-pages">
        {pages.map((page, idx) =>
          typeof page === 'string' ? (
            <span key={`ellipsis-${idx}`} className="nbp-pagination-ellipsis">
              ...
            </span>
          ) : page === currentPage ? (
            <span key={page} className="nbp-pagination-page active">
              {page}
            </span>
          ) : (
            <a
              key={page}
              href={href(page)}
              className="nbp-pagination-page"
            >
              {page}
            </a>
          )
        )}
      </div>

      {currentPage < totalPages ? (
        <a href={href(currentPage + 1)} className="nbp-pagination-btn">
          Next
        </a>
      ) : (
        <span className="nbp-pagination-btn disabled">Next</span>
      )}
    </nav>
  );
}
