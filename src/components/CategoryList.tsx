interface CategoryItem {
  name: string;
  slug: string;
  postCount: number;
}

interface CategoryListProps {
  categories: CategoryItem[];
  activeCategory?: string;
  basePath?: string;
  /**
   * Leave categories with no published posts out of the list.
   *
   * Defaults to `false`, which is the behaviour every existing caller already
   * has: whatever array you pass is what gets rendered. Consumers who did not
   * want zero-post categories in the sidebar were filtering the array
   * themselves before passing it in.
   *
   * Two deliberate details:
   *
   *  - the **active** category is always shown, even at zero. It is the filter
   *    the reader is currently on; dropping it makes the sidebar disagree with
   *    the page and leaves the active state with nothing to attach to.
   *  - only a *known* zero is hidden. A category whose `postCount` is missing
   *    (a hand-built array, or a projection that left the field out) is kept,
   *    because "unknown" must not read as "empty" and quietly blank the list.
   */
  hideEmpty?: boolean;
  className?: string;
}

export function CategoryList({
  categories,
  activeCategory,
  basePath = '/blog',
  hideEmpty = false,
  className = '',
}: CategoryListProps) {
  const visible = hideEmpty
    ? categories.filter(
        (cat) =>
          cat.slug === activeCategory ||
          typeof cat.postCount !== 'number' ||
          cat.postCount > 0
      )
    : categories;

  if (visible.length === 0) return null;

  return (
    <div className={`nbp-category-list ${className}`}>
      <h3 className="nbp-category-list-title">Categories</h3>
      <ul className="nbp-category-items">
        {visible.map((cat) => (
          <li key={cat.slug} className="nbp-category-item">
            <a
              href={`${basePath}/category/${cat.slug}`}
              className={`nbp-category-btn ${activeCategory === cat.slug ? 'active' : ''}`}
            >
              {cat.name}
              <span className="nbp-category-count">{cat.postCount}</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
