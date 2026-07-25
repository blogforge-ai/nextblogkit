import { getCollection } from './db';
import { getEnvConfig, getConfig } from './config';
import { absoluteUrl } from './url';

export async function generateRSSFeed(fullContent = false): Promise<string> {
  const env = getEnvConfig();
  const config = getConfig();

  // Same reasoning as generateSitemap(): RSS <link>/<atom:link> must be
  // absolute per the RSS spec, and most feed readers silently drop or
  // reject relative ones. Warn rather than throw — the blog itself still
  // renders fine without BLOGPANEL_SITE_URL set, only the feed's external
  // validity suffers.
  if (!env.BLOGPANEL_SITE_URL) {
    console.warn(
      '[blogpanel] BLOGPANEL_SITE_URL is not set — the RSS feed\'s <link> and <atom:link> entries will be relative URLs, which most feed readers reject. Set BLOGPANEL_SITE_URL to your site\'s real domain before deploying.'
    );
  }

  const posts = await getCollection('nbk_posts');

  const publishedPosts = await posts
    .find({ status: 'published' })
    .sort({ publishedAt: -1 })
    .limit(50)
    .toArray();

  const items = publishedPosts
    .map((post) => {
      const postUrl = `${env.BLOGPANEL_SITE_URL}${config.basePath}/${post.slug}`;
      const content = fullContent ? post.contentHTML : post.excerpt;
      const pubDate = post.publishedAt
        ? new Date(post.publishedAt).toUTCString()
        : new Date(post.createdAt).toUTCString();

      // RSS 2.0 requires <enclosure url> to be an absolute http(s) URL —
      // readers fetch it with no document base to resolve against. The GridFS
      // default produces root-relative URLs, so prefix them here; R2 URLs are
      // already absolute and pass through. Without a site URL the element is
      // dropped rather than emitted with a relative href.
      let enclosure = '';
      const enclosureUrl = absoluteUrl(
        post.coverImage?.url,
        env.BLOGPANEL_SITE_URL,
        'an RSS <enclosure> image'
      );
      if (enclosureUrl) {
        enclosure = `\n      <enclosure url="${escapeXml(enclosureUrl)}" type="image/jpeg" />`;
      }

      return `    <item>
      <title>${escapeXml(post.title)}</title>
      <link>${escapeXml(postUrl)}</link>
      <guid isPermaLink="true">${escapeXml(postUrl)}</guid>
      <description><![CDATA[${content || ''}]]></description>
      <pubDate>${pubDate}</pubDate>${enclosure}${
        post.categories?.length
          ? post.categories.map((c: string) => `\n      <category>${escapeXml(c)}</category>`).join('')
          : ''
      }
    </item>`;
    })
    .join('\n');

  const buildDate = new Date().toUTCString();

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${escapeXml(env.BLOGPANEL_SITE_NAME)} Blog</title>
    <link>${escapeXml(env.BLOGPANEL_SITE_URL)}${config.basePath}</link>
    <description>Latest posts from ${escapeXml(env.BLOGPANEL_SITE_NAME)}</description>
    <language>en</language>
    <lastBuildDate>${buildDate}</lastBuildDate>
    <atom:link href="${escapeXml(env.BLOGPANEL_SITE_URL)}${escapeXml(config.apiPath)}/rss.xml" rel="self" type="application/rss+xml" />
${items}
  </channel>
</rss>`;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
