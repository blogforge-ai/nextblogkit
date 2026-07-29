import { NextResponse } from 'next/server';
import { getSettings } from '../lib/db';

/** Serves the IndexNow key file; the ping's keyLocation points here. */
export async function GET() {
  try {
    const settings = await getSettings();
    if (!settings.indexNowKey) return new NextResponse('', { status: 404 });
    return new NextResponse(settings.indexNowKey, {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' },
    });
  } catch (error) {
    console.warn('[blogpanel] indexnow.txt error:', error);
    return new NextResponse('', { status: 404 });
  }
}
