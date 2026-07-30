import type { Metadata } from 'next';
import { listDocs } from '../../lib/docs';

export const metadata: Metadata = {
  title: 'Documentation',
  description: 'Guides and reference for next-blogpanel: configuration, API, components, storage, theming, and migration.',
};

export default function DocsIndex() {
  return (
    <div className="container docs-index">
      <h1>Documentation</h1>
      <p className="lede">Everything ships from the same repo as the package, so these pages are always current.</p>
      <ul className="doc-list">
        {listDocs().map((doc) => (
          <li key={doc.slug} className="card">
            <a href={`/docs/${doc.slug}`}>{doc.title}</a>
          </li>
        ))}
      </ul>
    </div>
  );
}
