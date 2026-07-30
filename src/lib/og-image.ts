import { createHash } from 'node:crypto';
import { writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

export interface OgCardOptions {
  title: string; siteName: string; author?: string; date?: string;
  background: string; accent: string;
}

export const OG_DEFAULT_BACKGROUND = '#0f172a';
export const OG_DEFAULT_ACCENT = '#2563eb';

/**
 * Finds the bundled font dir whether this code runs from src (tests), from
 * dist chunks, or from a consuming app's node_modules. tsup's `shims: true`
 * provides __dirname under ESM.
 */
function assetsDir(): string {
  const candidates = [
    path.join(__dirname, '..', 'assets', 'og'),
    path.join(__dirname, '..', '..', 'assets', 'og'),
    path.join(__dirname, 'assets', 'og'),
  ];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'Inter-SemiBold.ttf'))) return dir;
  }
  throw new Error('[blogpanel] bundled OG font not found — was the assets/ directory published?');
}

let fontConfigured = false;

/**
 * Serverless Linux images ship no fonts; librsvg (inside sharp/libvips)
 * resolves SVG <text> through fontconfig. Point fontconfig at the bundled
 * font before the first render. THE RISK CALLED OUT IN THE SPEC lives here:
 * if a host proves unable to honour FONTCONFIG_FILE, swap this module's
 * internals for satori behind the same renderOgCard signature.
 *
 * `FONTCONFIG_FILE` is a single process-wide environment variable, so setting
 * it here can stomp on a value the consuming app (or any other library that
 * also renders SVG text through sharp/libvips in the same process) already
 * configured for its own reasons. If one is already set when this module
 * first renders, it is left alone — see docs/api.md's OG card section.
 */
function ensureFontConfigured(): void {
  if (fontConfigured) return;
  if (process.env.FONTCONFIG_FILE) {
    // Someone else's config wins; this module's font is not guaranteed to be
    // resolvable through it, but overwriting a value another part of the
    // process depends on would be worse than that.
    fontConfigured = true;
    return;
  }
  const dir = assetsDir();
  const confPath = path.join(tmpdir(), 'nbp-fonts.conf');
  writeFileSync(
    confPath,
    `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${dir}</dir><cachedir>${path.join(tmpdir(), 'nbp-fontcache')}</cachedir></fontconfig>`
  );
  process.env.FONTCONFIG_FILE = confPath;
  fontConfigured = true;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Greedy word-wrap tuned for 64px Inter SemiBold on a 1100px line. */
function wrapTitle(title: string, maxChars = 30, maxLines = 4): string[] {
  const words = title.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && (line + ' ' + word).length > maxChars) { lines.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
    if (lines.length === maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/.{3}$/, '') + '…';
  }
  return lines;
}

/** sha1 of every input that changes the rendered pixels — the OG cache's invalidation key. */
export function ogCardCacheKey(opts: OgCardOptions): string {
  return createHash('sha1')
    .update(
      [opts.title, opts.siteName, opts.author ?? '', opts.date ?? '', opts.background, opts.accent].join('\u0000')
    )
    .digest('hex');
}

export async function renderOgCard(opts: OgCardOptions): Promise<Buffer> {
  ensureFontConfigured();
  const lines = wrapTitle(opts.title);
  const titleSpans = lines
    .map((l, i) => `<tspan x="80" dy="${i === 0 ? 0 : 76}">${esc(l)}</tspan>`)
    .join('');
  const byline = [opts.author, opts.date].filter(Boolean).join(' · ');
  const svg = `<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg">
  <rect width="1200" height="630" fill="${esc(opts.background)}"/>
  <rect x="0" y="0" width="1200" height="8" fill="${esc(opts.accent)}"/>
  <text x="80" y="120" font-family="Inter" font-size="28" fill="${esc(opts.accent)}" font-weight="600">${esc(opts.siteName.toUpperCase())}</text>
  <text x="80" y="260" font-family="Inter" font-size="64" fill="#ffffff" font-weight="600">${titleSpans}</text>
  ${byline ? `<text x="80" y="560" font-family="Inter" font-size="26" fill="#94a3b8">${esc(byline)}</text>` : ''}
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
