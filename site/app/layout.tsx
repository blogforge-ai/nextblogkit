import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import '../styles/globals.css';

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  metadataBase: new URL('https://blogpanel.butterblogs.com'),
  title: { default: 'Next BlogPanel — a drop-in blog engine for Next.js', template: '%s — Next BlogPanel' },
  description:
    'A complete, drop-in blog engine for Next.js — admin panel, block editor, SEO/AEO engine, and media, all backed by your own MongoDB.',
  alternates: { canonical: './' },
  openGraph: { images: ['/og.png'], siteName: 'Next BlogPanel' },
  twitter: { card: 'summary_large_image', images: ['/og.png'] },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={inter.className}>
        <header className="site-header">
          <div className="container header-inner">
            <a href="/" className="logo">Next <span>BlogPanel</span></a>
            <nav>
              <a href="/docs">Docs</a>
              <a href="https://github.com/butterblogs/next-blogpanel">GitHub</a>
              <a href="https://www.npmjs.com/package/next-blogpanel">npm</a>
            </nav>
          </div>
        </header>
        <main>{children}</main>
        <footer className="site-footer">
          <div className="container">
            <p>
              MIT licensed. Built by <a href="https://butterblogs.com">ButterBlogs</a>.{' '}
              <a href="https://github.com/butterblogs/next-blogpanel">GitHub</a> ·{' '}
              <a href="https://www.npmjs.com/package/next-blogpanel">npm</a>
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
