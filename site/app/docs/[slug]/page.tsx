import type { Metadata } from 'next';
import { listDocs, renderDoc } from '../../../lib/docs';

export function generateStaticParams() {
  return listDocs().map((doc) => ({ slug: doc.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const title = listDocs().find((d) => d.slug === slug)?.title ?? slug;
  return { title, description: `${title} — next-blogpanel documentation.` };
}

export default async function DocPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { title, html } = await renderDoc(slug);
  return (
    <div className="container doc-page">
      <nav className="doc-breadcrumb"><a href="/docs">Docs</a> / {title}</nav>
      <article className="prose" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
