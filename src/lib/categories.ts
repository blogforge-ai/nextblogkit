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
  /**
   * Renderings (`number 42`, `object {"a":1}`) of anything that was not a
   * string and therefore cannot be a category value at all.
   *
   * Absent — not `[]` — when the input was well-formed, so a caller comparing
   * a whole result object sees the same shape it always did. Present only when
   * there is something to say, which is the case where a caller must be told:
   * these values are the one thing this module does **not** store, because
   * there is no honest way to (see `readCategoryField`).
   */
  invalid?: string[];
}

/** What a `categories` field actually contained, separated into usable and unusable. */
export interface CategoryFieldValues {
  /** The strings, in the order they arrived. */
  values: string[];
  /** Renderings of the non-strings, for reporting. Empty when the field was well-formed. */
  invalid: string[];
}

/**
 * Reads a `categories` field of unknown shape into the values it holds.
 *
 * `post.categories` is *typed* `string[]` and the HTTP schema enforces it, but
 * neither is evidence about what arrives here: `createPost`,
 * `resolvePostCategories` and `resolveCategorySlugs` are all exported from the
 * package root, `db.ts` reads documents written by 1.0.x, by hand, and by
 * foreign importers, and none of that passes through zod. So this function
 * takes `unknown` and is total — it never throws, whatever it is handed.
 *
 * The rules, and why each one:
 *
 *  - **`null`/`undefined` → nothing.** "No categories supplied" is a normal
 *    input, not a defect, and is reported as nothing at all.
 *  - **A string is one value, never a sequence of characters.** This is the
 *    defect this function exists for: `for...of` accepts a string, so
 *    `'Engineering'` used to resolve to `['E','n','g','i','e','r']` — six
 *    categories the caller never wrote, stored with no error. Nobody has ever
 *    meant "these characters", and a bare string carries exactly one value's
 *    worth of intent, so it is kept verbatim as that one value. It is not
 *    split on commas or anything else: that would invent a division the caller
 *    did not write. If it matches no category the existing `unmatched`
 *    machinery reports it, as it does for any other unresolvable value.
 *    MongoDB agrees, incidentally — `{ categories: 'engineering' }` matches a
 *    document whose field is the scalar `'engineering'`, so reading a legacy
 *    scalar as one value is also what keeps `postCount` correct.
 *  - **Any other iterable is materialised**, so a `Set` keeps working exactly
 *    as it accidentally did before the guard existed.
 *  - **Anything else is one value too**, and falls through to the check below.
 *
 * Non-string entries are the only thing that comes out unusable, and they are
 * **reported rather than dropped quietly**: a number or an object cannot be
 * matched, counted by `updateCategoryPostCount`, routed to
 * `/blog/category/[slug]` or rendered in a badge. Coercing one (`String(42)`,
 * `'[object Object]'`) would write a category nobody named into the database
 * and onto the public site, so it is left out — and named, loudly, in
 * `invalid`, because silently discarding a caller's data is the failure mode
 * this whole release exists to remove.
 *
 * Empty array slots (`null`/`undefined` *inside* the field) are dropped
 * without comment: there is no value there to lose or report.
 */
export function readCategoryField(field: unknown): CategoryFieldValues {
  if (field === null || field === undefined) return { values: [], invalid: [] };

  // "Never throws" is a promise this function makes in its own documentation
  // and is now a public export of, so it has to be literally true rather than
  // true of the inputs anyone expects. Reading the value is the only step that
  // runs foreign code — `Symbol.iterator` can be a throwing getter and
  // `Array.from` runs a foreign iterator to completion — so it is the step
  // that is wrapped. Unreachable from BSON or JSON; reachable from any caller
  // handing us an object it built itself.
  let items: readonly unknown[];
  try {
    items = Array.isArray(field)
      ? field
      : typeof field === 'string' || !isIterable(field)
        ? [field]
        : Array.from(field);
  } catch {
    return { values: [], invalid: ['a value whose own iterator threw'] };
  }

  const values: string[] = [];
  const invalid: string[] = [];

  for (const item of items) {
    if (typeof item === 'string') values.push(item);
    else if (item !== null && item !== undefined) invalid.push(describeValue(item));
  }

  return { values, invalid };
}

function isIterable(value: unknown): value is Iterable<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function'
  );
}

/**
 * `42` → `number 42`, `{a:1}` → `object {"a":1}`. Type included: it is half
 * the diagnosis, since the mistake is usually the shape rather than the value.
 *
 * Total, like everything else on this path — a helper whose only job is to
 * describe a bad value must never be the thing that throws on one. Not
 * category-specific despite living here (`db.ts` uses it for the `slug` and
 * `content` refusals too); it is here because this is the module that already
 * owns "explain to a caller what they actually sent".
 */
export function describeValue(value: unknown): string {
  if (typeof value === 'object' && value !== null) {
    try {
      const json = JSON.stringify(value);
      if (json !== undefined) return `object ${json}`;
    } catch {
      // Circular, a throwing `toJSON`, a BigInt inside — the shape is all
      // that is left.
    }
    // Cannot throw: it never calls the value's own `toString`.
    return `object ${Object.prototype.toString.call(value)}`;
  }

  try {
    return `${typeof value} ${String(value)}`;
  } catch {
    // A `Symbol.toPrimitive` that throws, a revoked Proxy.
    return `${typeof value} (uninspectable)`;
  }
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
 *
 * **Self-guarding.** `values` is declared `readonly string[]` and is not
 * trusted to be one: every caller of this function is reachable from outside
 * TypeScript's view — the package root exports it, `createPost` is documented
 * as being called directly by importers that never touch the route's zod, and
 * `db.ts` feeds it fields read straight out of MongoDB. `readCategoryField`
 * decides what a non-array actually holds; see it for the rules and the
 * reasoning. The guard lives here, in the function that breaks, rather than at
 * any call site: the previous round guarded the migration's call site and
 * every other path went on shredding strings unchanged.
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
  const { values: incoming, invalid } = readCategoryField(values);

  for (const raw of incoming) {
    const value = raw.trim();
    if (!value) continue;

    const match = bySlug.get(value) ?? byKey.get(normalizeCategoryKey(value));
    const stored = match ?? value;

    if (!match && !unmatched.includes(value)) unmatched.push(value);
    if (!resolved.includes(stored)) resolved.push(stored);
  }

  // `invalid` is omitted when empty rather than sent as `[]`, so a well-formed
  // call returns exactly the object it returned in 1.1.0.
  return invalid.length
    ? { categories: resolved, unmatched, invalid }
    : { categories: resolved, unmatched };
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

/**
 * The message for values that are not strings and so were **not stored**.
 *
 * Deliberately distinct from `unmatchedCategoryWarning`: an unmatched value is
 * kept and is recoverable by creating the category, whereas these were left
 * out entirely, and telling the caller they "were stored as-is" would be a lie
 * in a message whose only job is to be believed. It names the type as well as
 * the value, because the type is the actual mistake — a caller sending
 * `categories: "Engineering"` or `categories: {slug: "engineering"}` has a bug
 * in the shape they are sending, not in the value.
 *
 * It also has to say what happened to the *post*, not only to the field.
 * "Everything else in the field was stored as normal" is true and useless to
 * someone whose post may just have lost its categories: a reader needs to know
 * whether anything was written, and a warning must never read as reassurance.
 */
export function invalidCategoryValuesWarning(invalid: readonly string[]): string {
  return (
    `${invalid.length} category value(s) were not strings and were not stored: ${invalid.join(', ')}. ` +
    `post.categories is an array of category slugs; a value of any other type cannot be matched, ` +
    `counted in postCount, routed to a category URL or rendered as a label, and coercing one would ` +
    `write a category nobody named. Any usable string values in the same field were stored as normal. ` +
    `If there were none, nothing was written from this field at all: a create stores no categories, ` +
    `and an update leaves the post's existing categories exactly as they were rather than clearing ` +
    `them on a value it could not read. ` +
    `A single category is still an array: ["engineering"], not "engineering".`
  );
}
