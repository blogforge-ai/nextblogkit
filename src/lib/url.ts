/**
 * URL absolutisation for the contexts that require it.
 *
 * Deliberately free of any environment or configuration access, and free of
 * any Node built-in, so it can be imported from client components as well as
 * from server code. Callers supply the site URL; on the server that is
 * `getEnvConfig().BLOGPANEL_SITE_URL`, in a component it is a prop.
 *
 * Why absolutise at the point of consumption rather than at write time: the
 * stored URL has to survive the site moving. GridFS media URLs are persisted
 * into `nbk_media` documents and into the body of every post that embeds the
 * image, so anything baked into them is permanent — a localhost or staging
 * origin captured at upload time would follow the content to production with
 * no way back short of a database rewrite. `BLOGPANEL_SITE_URL` legitimately
 * differs between environments; the storage key does not. Keeping stored URLs
 * origin-relative and prefixing them in the handful of places that require an
 * absolute URL (Open Graph, Twitter cards, JSON-LD, RSS enclosures) keeps the
 * mutable part mutable.
 */

/** True for `https://…`, `data:…`, `//cdn…` — anything already resolvable without a base. */
export function isAbsoluteUrl(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//');
}

const warned = Symbol.for('next-blogpanel.url.warned');

function warnOnce(context: string, url: string): void {
  const store = globalThis as unknown as Record<symbol, Set<string> | undefined>;
  const seen = (store[warned] ||= new Set<string>());
  if (seen.has(context)) return;
  seen.add(context);
  console.warn(
    `[blogpanel] BLOGPANEL_SITE_URL is not set, so ${context} was omitted rather than emitted as the relative URL "${url}". ` +
      `Open Graph, Twitter cards, schema.org and RSS all require absolute URLs; a relative one is not a smaller version of the right answer, it is invalid. ` +
      `Set BLOGPANEL_SITE_URL to your site's origin (no trailing slash).`
  );
}

/**
 * Returns `url` as an absolute URL, or `undefined` when it cannot be made one.
 *
 * Already-absolute inputs (R2 public URLs, `data:` URIs, protocol-relative
 * hosts) are returned untouched. Root-relative inputs (the GridFS default,
 * `/api/blog/media/file/…`) are prefixed with `siteUrl`. When `siteUrl` is
 * empty the result is `undefined` — callers must then omit the field, which
 * is the only honest option: emitting the bare relative path produces a
 * malformed `og:image`/`<enclosure url>` that consumers resolve against their
 * own origin, and emitting a half-formed absolute URL is worse still.
 *
 * Pass `context` to have the omission reported once per process.
 */
export function absoluteUrl(
  url: string | null | undefined,
  siteUrl: string | null | undefined,
  context?: string
): string | undefined {
  if (!url) return undefined;
  if (isAbsoluteUrl(url)) return url;

  const base = (siteUrl || '').trim().replace(/\/+$/, '');
  if (!base) {
    if (context) warnOnce(context, url);
    return undefined;
  }

  return url.startsWith('/') ? `${base}${url}` : `${base}/${url}`;
}
