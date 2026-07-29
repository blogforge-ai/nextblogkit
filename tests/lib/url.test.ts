import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { absoluteUrl, isAbsoluteUrl } from '../../src/lib/url';
import { generateMetaTags, generateStructuredData } from '../../src/lib/seo';
import { generateRSSFeed } from '../../src/lib/rss';
import { getCollection } from '../../src/lib/db';
import { resetEnvCache } from '../../src/lib/config';
import { CreatePostSchema } from '../../src/lib/types';
import type { BlogPost } from '../../src/lib/types';

function post(overrides: Partial<BlogPost> = {}): BlogPost {
  return {
    title: 'A post',
    slug: 'a-post',
    excerpt: 'An excerpt',
    status: 'published',
    author: { name: 'Author' },
    categories: ['news'],
    tags: [],
    wordCount: 400,
    readingTime: 2,
    publishedAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  } as unknown as BlogPost;
}

function withSiteUrl(url: string) {
  process.env.BLOGPANEL_SITE_URL = url;
  process.env.BLOGPANEL_SITE_NAME = 'Example';
  resetEnvCache();
}

describe('absoluteUrl', () => {
  it('leaves already-absolute URLs untouched', () => {
    // R2's public URLs land here; rewriting them would be actively wrong.
    expect(absoluteUrl('https://media.example.com/x.webp', 'https://site.test')).toBe(
      'https://media.example.com/x.webp'
    );
    expect(absoluteUrl('//cdn.example.com/x.webp', 'https://site.test')).toBe(
      '//cdn.example.com/x.webp'
    );
    expect(absoluteUrl('data:image/gif;base64,AAAA', 'https://site.test')).toBe(
      'data:image/gif;base64,AAAA'
    );
  });

  it('prefixes root-relative URLs, the shape GridFS produces', () => {
    expect(absoluteUrl('/api/blog/media/file/media/2026/07/a-x.webp', 'https://site.test')).toBe(
      'https://site.test/api/blog/media/file/media/2026/07/a-x.webp'
    );
  });

  it('does not double the slash when the site URL has a trailing one', () => {
    expect(absoluteUrl('/a.webp', 'https://site.test/')).toBe('https://site.test/a.webp');
    expect(absoluteUrl('a.webp', 'https://site.test')).toBe('https://site.test/a.webp');
  });

  it('returns undefined rather than a malformed URL when the site URL is empty', () => {
    expect(absoluteUrl('/a.webp', '')).toBeUndefined();
    expect(absoluteUrl('/a.webp', undefined)).toBeUndefined();
    expect(absoluteUrl('/a.webp', '   ')).toBeUndefined();
  });

  it('returns undefined for an empty input regardless of site URL', () => {
    expect(absoluteUrl(undefined, 'https://site.test')).toBeUndefined();
    expect(absoluteUrl('', 'https://site.test')).toBeUndefined();
  });

  it('recognises absolute forms', () => {
    expect(isAbsoluteUrl('https://x.test/a')).toBe(true);
    expect(isAbsoluteUrl('/a')).toBe(false);
    expect(isAbsoluteUrl('a')).toBe(false);
  });
});

describe('media URLs validate in both storage shapes', () => {
  // Found by the end-to-end smoke test: coverImage.url was z.string().url(),
  // which rejects the root-relative URLs GridFS produces. Since GridFS is the
  // default backend, an image uploaded through the media library could not be
  // attached as a cover image at all on a default install — POST /posts
  // answered "coverImage.url: Invalid url".
  const cover = (url: string) =>
    CreatePostSchema.safeParse({
      title: 'A post',
      content: [],
      coverImage: { _id: 'abc', url },
    });

  it('accepts a GridFS root-relative URL', () => {
    expect(cover('/api/articles/media/file/media/2026/07/a-x.webp').success).toBe(true);
  });

  it('accepts an absolute R2 URL', () => {
    expect(cover('https://media.example.com/media/2026/07/a-x.webp').success).toBe(true);
  });

  it('still rejects something that is neither', () => {
    expect(cover('media/2026/07/a-x.webp').success).toBe(false);
    expect(cover('').success).toBe(false);
  });

  it('rejects a protocol-relative URL — an off-origin image could otherwise be set as a cover image or og:image', () => {
    // isAbsoluteUrl() (used elsewhere for passing already-resolvable URLs
    // through untouched) treats "//host/path" as absolute; mediaUrlSchema
    // must not, because this value gets rendered into <img src>, og:image and
    // JSON-LD, and a protocol-relative URL there resolves against whatever
    // scheme the consuming page happens to be on — an attacker-controlled host.
    expect(cover('//evil.example.com/x.png').success).toBe(false);
  });

  it('rejects schemes other than http/https, including ones z.string().url() used to accept', () => {
    // z.string().url() delegates to `new URL()`, which happily parses
    // javascript: and data: URIs — tightening this is a fix, not a
    // regression, since neither scheme belongs in an <img src>/og:image.
    expect(cover('javascript:alert(1)').success).toBe(false);
    expect(cover('data:image/png;base64,AAAA').success).toBe(false);
    expect(cover('ftp://files.example.com/x.png').success).toBe(false);
  });

  it('rejects whitespace and bare filenames', () => {
    expect(cover('   ').success).toBe(false);
    expect(cover('photo.jpg').success).toBe(false);
  });
});

describe('social and structured-data images are absolute', () => {
  // Regression: making GridFS the default storage backend turned every cover
  // image URL root-relative. og:image, twitter:image, schema.org image and RSS
  // <enclosure url> are all fetched out of band, with no document to resolve
  // against, so a relative URL there is not "nearly right", it is broken —
  // and it broke silently on every default install.
  beforeEach(() => withSiteUrl('https://site.test'));
  afterEach(() => {
    delete process.env.BLOGPANEL_SITE_URL;
    resetEnvCache();
  });

  it('prefixes a GridFS cover image in og:image and twitter:image', () => {
    const meta = generateMetaTags(
      post({ coverImage: { url: '/api/blog/media/file/media/2026/07/a-x.webp' } } as never)
    );

    expect(meta.openGraph.images[0].url).toBe(
      'https://site.test/api/blog/media/file/media/2026/07/a-x.webp'
    );
    expect(meta.twitter.images[0]).toBe(
      'https://site.test/api/blog/media/file/media/2026/07/a-x.webp'
    );
  });

  it('prefixes the JSON-LD image', () => {
    const ld = generateStructuredData(
      post({ coverImage: { url: '/api/blog/media/file/media/2026/07/a-x.webp' } } as never)
    );
    expect(ld.image).toBe('https://site.test/api/blog/media/file/media/2026/07/a-x.webp');
  });

  it('passes an R2 URL through unchanged', () => {
    const meta = generateMetaTags(
      post({ coverImage: { url: 'https://media.example.com/media/x.webp' } } as never)
    );
    expect(meta.openGraph.images[0].url).toBe('https://media.example.com/media/x.webp');
  });

  it('falls back to the generated OG card when a post has neither seo.ogImage nor a cover image', () => {
    // Explicit override → cover image → generated card (spec §4). This is
    // the third link in that chain: with nothing else set, every post still
    // gets an og:image, served by the /og/[slug] route from Task 8.
    const meta = generateMetaTags(post({ coverImage: undefined } as never));
    expect(meta.openGraph.images[0].url).toBe('https://site.test/api/blog/og/a-post');
    expect(meta.twitter.images[0]).toBe('https://site.test/api/blog/og/a-post');
  });

  it('prefixes the RSS <enclosure> URL, and drops the element without a site URL', async () => {
    const posts = await getCollection('nbk_posts');
    await posts.deleteMany({});
    await posts.insertOne({
      title: 'Feed post',
      slug: 'feed-post',
      excerpt: 'x',
      status: 'published',
      categories: [],
      coverImage: { url: '/api/blog/media/file/media/2026/07/a-x.webp' },
      publishedAt: new Date('2026-01-01T00:00:00Z'),
      createdAt: new Date('2026-01-01T00:00:00Z'),
    } as never);

    const feed = await generateRSSFeed();
    expect(feed).toContain(
      '<enclosure url="https://site.test/api/blog/media/file/media/2026/07/a-x.webp"'
    );

    withSiteUrl('');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const relativeFeed = await generateRSSFeed();
    expect(relativeFeed).not.toContain('<enclosure');
    warn.mockRestore();

    await posts.deleteMany({});
  });

  it('omits the image entirely when BLOGPANEL_SITE_URL is empty', () => {
    withSiteUrl('');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const meta = generateMetaTags(post({ coverImage: { url: '/api/blog/media/file/x.webp' } } as never));
    const ld = generateStructuredData(post({ coverImage: { url: '/api/blog/media/file/x.webp' } } as never));

    expect(meta.openGraph.images).toEqual([]);
    expect(meta.twitter.images).toEqual([]);
    expect(ld.image).toBeUndefined();
    expect(warn).toHaveBeenCalled();

    warn.mockRestore();
  });
});
