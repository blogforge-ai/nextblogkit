import { NextResponse } from 'next/server';
import { getEnvConfig, getConfig } from '../lib/config';
import { getSettings } from '../lib/db';
import { generateRobotsTxt } from '../lib/robots';

export async function GET() {
  try {
    const env = getEnvConfig();
    const config = getConfig();
    const settings = await getSettings();
    const txt = generateRobotsTxt(settings, {
      siteUrl: env.BLOGPANEL_SITE_URL,
      adminPath: config.adminPath,
      apiPath: config.apiPath,
    });
    return new NextResponse(txt, {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600, s-maxage=3600' },
    });
  } catch (error) {
    // Degrade, never 500: an empty-policy robots.txt is correct output for
    // "settings unavailable", and a 500 here reads to crawlers as "site broken".
    console.warn('[blogpanel] robots.txt generation error, serving defaults:', error);
    const config = getConfig();
    return new NextResponse(
      generateRobotsTxt({}, { siteUrl: '', adminPath: config.adminPath, apiPath: config.apiPath }),
      { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }
    );
  }
}
