import type { MetadataRoute } from 'next';
import { listDocs } from '../lib/docs';

export const dynamic = 'force-static';

const BASE = 'https://blogpanel.butterblogs.com';

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: BASE, priority: 1 },
    { url: `${BASE}/docs`, priority: 0.8 },
    ...listDocs().map((doc) => ({ url: `${BASE}/docs/${doc.slug}`, priority: 0.6 })),
  ];
}
