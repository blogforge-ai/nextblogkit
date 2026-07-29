import { randomBytes } from 'node:crypto';
import { getSettings } from './db';
import { getEnvConfig, getConfig } from './config';

export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';

export function generateIndexNowKey(): string {
  return randomBytes(16).toString('hex');
}

/**
 * Best-effort by design, the audit-write philosophy: a publish never fails
 * and never slows down because a search engine is unreachable. 3s timeout,
 * failures logged and swallowed. IndexNow propagates to Bing, Yandex, Naver
 * and Seznam; Google ignores it by design and is covered by sitemap lastmod.
 */
export async function pingForSlugs(slugs: string[]): Promise<void> {
  if (slugs.length === 0) return;
  try {
    const env = getEnvConfig();
    const siteUrl = (env.BLOGPANEL_SITE_URL || '').trim().replace(/\/+$/, '');
    if (!siteUrl) return;

    const settings = await getSettings();
    if (settings.indexNowEnabled === false) return; // default (undefined) is on
    if (!settings.indexNowKey) return;

    const { basePath, apiPath } = getConfig();
    const body = {
      host: new URL(siteUrl).host,
      key: settings.indexNowKey,
      keyLocation: `${siteUrl}${apiPath}/indexnow.txt`,
      urlList: slugs.map((slug) => `${siteUrl}${basePath}/${slug}`),
    };
    await fetch(INDEXNOW_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
  } catch (err) {
    console.warn('[blogpanel] IndexNow ping failed (ignored):', err);
  }
}
