import { getConfig } from './config';

/**
 * On-demand ISR invalidation for the scaffolded blog pages.
 *
 * SERVER-ONLY — this module reaches next/cache, which cannot appear in a
 * client bundle. It is deliberately absent from src/lib/index.ts and
 * src/index.ts (a test pins this); API handlers import it by relative path,
 * exactly like ../lib/audit.
 *
 * Best-effort by design, the audit-write/IndexNow philosophy: revalidation
 * that fails — or that runs outside a Next.js request scope, which is where
 * the vitest API tests live — warns and returns. A save never fails or
 * slows because of cache plumbing.
 */
export type RevalidateEvent =
  | { type: 'post-created'; slug: string; categories: string[] }
  | { type: 'post-updated'; oldSlug: string; newSlug: string; categories: string[] }
  | { type: 'post-deleted'; slug: string; categories: string[] }
  /**
   * `oldSlug` carries the pre-update slug of a renamed category, the way
   * `post-updated` carries a renamed post's. `UpdateCategorySchema` allows
   * changing `slug`, and the page cached at the old one sits at a URL that no
   * longer exists until it is invalidated. Absent for creates and deletes,
   * which have only ever had the one slug.
   */
  | { type: 'category-changed'; slug: string; oldSlug?: string }
  | { type: 'settings-changed' };

export async function revalidateBlogPaths(event: RevalidateEvent): Promise<void> {
  try {
    const { revalidatePath } = await import('next/cache');
    const base = getConfig().basePath;

    /**
     * Literal paths regenerate one page; 'page'-type calls regenerate every
     * instance of a dynamic route (coarse for category pagination — accepted,
     * see the spec's §2 note: per-category precision is not expressible with
     * pattern invalidation, and pagination pages are cheap to rebuild).
     */
    const literal = (path: string) => revalidatePath(path);
    const pattern = (route: string) => revalidatePath(route, 'page');

    const categorySurfaces = (categories: string[]) => {
      for (const cat of new Set(categories)) literal(`${base}/category/${cat}`);
      if (categories.length > 0) pattern(`${base}/category/[slug]/page/[n]`);
    };

    switch (event.type) {
      case 'post-created':
      case 'post-deleted':
        literal(base);
        literal(`${base}/${event.slug}`);
        pattern(`${base}/page/[n]`);
        categorySurfaces(event.categories);
        break;
      case 'post-updated':
        literal(base);
        literal(`${base}/${event.oldSlug}`);
        if (event.newSlug !== event.oldSlug) literal(`${base}/${event.newSlug}`);
        pattern(`${base}/page/[n]`);
        categorySurfaces(event.categories);
        break;
      case 'category-changed':
        literal(base);
        literal(`${base}/category/${event.slug}`);
        if (event.oldSlug && event.oldSlug !== event.slug) {
          literal(`${base}/category/${event.oldSlug}`);
        }
        // Post pages print category names in the badge row and the breadcrumb
        // trail, so a rename leaves every post filed under that category
        // showing the old name until something else regenerates it.
        pattern(`${base}/[slug]`);
        pattern(`${base}/page/[n]`);
        pattern(`${base}/category/[slug]/page/[n]`);
        break;
      case 'settings-changed':
        literal(base);
        pattern(`${base}/[slug]`);
        pattern(`${base}/page/[n]`);
        pattern(`${base}/category/[slug]`);
        pattern(`${base}/category/[slug]/page/[n]`);
        break;
    }
  } catch (err) {
    console.warn('[blogpanel] Revalidation failed (ignored):', err);
  }
}
