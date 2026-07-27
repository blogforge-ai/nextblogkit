/**
 * The `post.categories` contract, in one place.
 *
 * `post.categories` is an array of category **slugs**. That is not a stylistic
 * preference — it is what the rest of the system reads the field as:
 * `updateCategoryPostCount()` counts posts with `{ categories: <slug> }`, and
 * `/blog/category/[slug]` routes on the same value. The admin panel has always
 * written slugs (`PostEditor` checkboxes send `cat.slug`), so admin-created
 * posts were correct; the schema was `z.array(z.string())` with nothing
 * validating the contents, so an API consumer sending category *names* — the
 * obvious thing to send — had them stored verbatim. Nothing complained, and
 * three things then failed silently at once: `postCount` stayed 0 forever,
 * category URLs became `/blog/category/AI Search & Discovery`, and `BlogCard`
 * rendered the raw value as its badge.
 *
 * This module is the resolution layer for both directions:
 *
 *  - **write** — `resolveCategorySlugs()` turns whatever came in (slug or name)
 *    into the canonical slug, and reports what it could not resolve;
 *  - **display** — `categoryLabel()` turns a stored value back into a human
 *    label, so normalising writes does not turn a reader's category badge from
 *    "AI Search & Discovery" into "ai-search-discovery".
 *
 * Deliberately free of any database, environment or configuration access, and
 * free of any Node built-in, so `BlogCard` and the other components can import
 * it from a client module graph — the same constraint `./url` is written to.
 */

/** The two fields of a `Category` this module needs. `listCategories()` output satisfies it. */
export interface CategoryRef {
  name: string;
  slug: string;
}

/**
 * The key two category values are compared on.
 *
 * Case and surrounding/repeated whitespace are *formatting*, not content: a
 * name copied out of a UI, a spreadsheet column, or a CMS export routinely
 * differs from the stored one by exactly that much, and there is no category
 * pair a human could tell apart on that basis either. Anything beyond it —
 * punctuation, `&` vs `and`, singular vs plural — is content, and folding it
 * away would let "AI Search and Discovery" silently resolve to a category
 * genuinely named "AI Search & Discovery". Matching stops here on purpose.
 */
export function normalizeCategoryKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export interface ResolvedCategories {
  /** The values to store: canonical slugs, plus any unmatched value unchanged. */
  categories: string[];
  /** Values that matched no category — passed through in `categories`, never dropped. */
  unmatched: string[];
}

/**
 * Resolves submitted category values to canonical slugs.
 *
 * Matching order, most specific first:
 *
 *  1. exact slug — the canonical stored form, and the only value with a
 *     guaranteed 1:1 mapping to a category, so it must not be reinterpreted;
 *  2. normalised name (see `normalizeCategoryKey`);
 *  3. normalised slug, which catches ` Engineering ` and `ENGINEERING` for
 *     slug `engineering`.
 *
 * A value matching none of the three is a genuine problem, and is handled by
 * **passing it through unchanged and reporting it** in `unmatched`. It is not
 * dropped (that is the same silent data loss this exists to fix) and no
 * category is invented for it (writing a category the user never created is a
 * guess with a permanent side effect). The caller decides how loudly to
 * report: `createPost`/`updatePost` warn on the server, the API route returns
 * the message to the client, and `migrate` prints the values it left alone.
 *
 * Blank entries are dropped — an empty string is not a value that can be
 * matched, reported, or rendered.
 *
 * The result is deduplicated in first-seen order: `['AI Search & Discovery',
 * 'ai-search-discovery']` is one category submitted twice, and storing it
 * twice would double-count it in every listing.
 *
 * Idempotent by construction: re-running it over its own output re-matches
 * every slug at step 1 and leaves every unmatched value unmatched.
 */
export function resolveCategorySlugs(
  values: readonly string[] | null | undefined,
  categories: readonly CategoryRef[] | null | undefined
): ResolvedCategories {
  // Sorted, so a normalised-key collision resolves the same way whatever order
  // the categories were read in — see `orderedRefs`.
  const list = orderedRefs(categories);
  const bySlug = new Map<string, string>();
  const byKey = new Map<string, string>();

  for (const category of list) {
    if (!bySlug.has(category.slug)) bySlug.set(category.slug, category.slug);
  }
  // Names first, then slugs, so a name match wins a normalised-key collision
  // with some *other* category's slug; an exact slug match is already settled
  // above and never reaches this map.
  for (const category of list) {
    if (category.name) {
      const key = normalizeCategoryKey(category.name);
      if (!byKey.has(key)) byKey.set(key, category.slug);
    }
  }
  for (const category of list) {
    const key = normalizeCategoryKey(category.slug);
    if (!byKey.has(key)) byKey.set(key, category.slug);
  }

  const resolved: string[] = [];
  const unmatched: string[] = [];

  for (const raw of values || []) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (!value) continue;

    const match = bySlug.get(value) ?? byKey.get(normalizeCategoryKey(value));
    const stored = match ?? value;

    if (!match && !unmatched.includes(value)) unmatched.push(value);
    if (!resolved.includes(stored)) resolved.push(stored);
  }

  return { categories: resolved, unmatched };
}

/**
 * Categories in a fixed order, so resolution never depends on collection order.
 *
 * It otherwise would: `resolvePostCategories` reads `find({})` with no sort at
 * all, and `listCategories` sorts by `{ order: 1 }` — which is not unique and
 * leaves ties to whatever the storage engine returns. Two categories whose
 * names normalise identically (`Tech` / `tech`) then resolved to different
 * slugs on different runs of the same input, and this resolver's output is
 * written to the database. Sorting by slug — unique by index — makes the
 * answer a property of the data rather than of the read.
 */
function orderedRefs(categories: readonly CategoryRef[] | null | undefined): CategoryRef[] {
  return (categories || [])
    .filter((category) => category && category.slug)
    .slice()
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/** True for a value shaped like a generated slug: lowercase, digits, single hyphens/underscores. */
function isSlugLike(value: string): boolean {
  return /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(value);
}

/** `ai-search-discovery` → `Ai Search Discovery`. */
export function humanizeSlug(value: string): string {
  return value
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * The label to render for a stored category value.
 *
 * With the catalogue, this is a lookup and the answer is exact. Without it,
 * the value is all there is, so:
 *
 *  - a slug-shaped value is humanised (`ai-search-discovery` → "Ai Search
 *    Discovery") — imperfect for acronyms, but readable, and vastly better
 *    than showing a URL slug in a card badge;
 *  - anything else is rendered **verbatim**. Pre-migration data and unmatched
 *    pass-through values are already human text ("AI Search & Discovery"), and
 *    running them through the humaniser would mangle text that was correct.
 *
 * This is why every component that renders a category takes an optional
 * `categories` catalogue and none of them require it: passing it makes labels
 * exact, omitting it keeps the component usable standalone.
 */
export function categoryLabel(
  value: string,
  categories?: readonly CategoryRef[] | null
): string {
  // Same ordering as the write side: a label must not depend on read order
  // either, or two pages rendered from differently-sorted queries disagree.
  const list = orderedRefs(categories);

  const exact = list.find((category) => category.slug === value);
  if (exact) return exact.name || value;

  const key = normalizeCategoryKey(value);
  const loose = list.find(
    (category) =>
      normalizeCategoryKey(category.name || '') === key ||
      normalizeCategoryKey(category.slug || '') === key
  );
  if (loose) return loose.name || value;

  return isSlugLike(value) ? humanizeSlug(value) : value;
}

/**
 * The message shown for values that matched no category.
 *
 * Names the offending values *and* every slug that does exist, because the
 * realistic causes are a typo and not knowing the field wants slugs — both of
 * which the list answers on the spot.
 */
export function unmatchedCategoryWarning(
  unmatched: readonly string[],
  categories: readonly CategoryRef[] | null | undefined
): string {
  const known = (categories || []).map((category) => category.slug).filter(Boolean);
  const values = unmatched.map((value) => `"${value}"`).join(', ');

  return (
    `${unmatched.length} category value(s) matched no category and were stored as-is: ${values}. ` +
    `post.categories holds category slugs; a category name is accepted and resolved, but a value ` +
    `that is neither cannot be. Such a value will not appear in any category listing and is not ` +
    `counted in postCount. ` +
    (known.length
      ? `Known category slugs: ${known.join(', ')}.`
      : `No categories are defined yet — create them first, or run \`next-blogpanel migrate\` after you do.`)
  );
}
