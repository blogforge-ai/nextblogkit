import { NextResponse } from 'next/server';
import { getEnvConfig, getConfig } from '../lib/config';
import { listPosts } from '../lib/db';
import { getSettings } from '../lib/db';
import { generateLlmsTxt, generateLlmsFullTxt, eligibleForLlms, type LlmsOptions } from '../lib/llms';

async function llmsContext(): Promise<{ posts: import('../lib/types').BlogPost[]; opts: LlmsOptions }> {
  const env = getEnvConfig();
  const config = getConfig();
  const settings = await getSettings();
  // Newest first, no cap in v1 (spec §1.1). listPosts already sorts published
  // listings by publishedAt descending — pass a limit large enough to mean
  // "all" (see the signature at src/lib/db.ts:548 for the exact filter shape).
  const { posts } = await listPosts({ status: 'published', page: 1, limit: 10000 });
  return {
    posts: posts.filter(eligibleForLlms),
    opts: {
      siteName: env.BLOGPANEL_SITE_NAME,
      siteUrl: env.BLOGPANEL_SITE_URL,
      basePath: config.basePath,
      summary: settings.llmsSummary,
    },
  };
}

const asText = (body: string) =>
  new NextResponse(body, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300, s-maxage=300' },
  });

export async function GET() {
  try {
    const { posts, opts } = await llmsContext();
    return asText(generateLlmsTxt(posts, opts));
  } catch (error) {
    console.warn('[blogpanel] llms.txt generation error:', error);
    return asText('');
  }
}

export async function GET_FULL() {
  try {
    const { posts, opts } = await llmsContext();
    return asText(generateLlmsFullTxt(posts, opts));
  } catch (error) {
    console.warn('[blogpanel] llms-full.txt generation error:', error);
    return asText('');
  }
}
