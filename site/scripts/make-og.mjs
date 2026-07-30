import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const fontDir = path.resolve('assets/og');
const conf = path.join(mkdtempSync(path.join(tmpdir(), 'og-')), 'fonts.conf');
writeFileSync(conf, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${fontDir}</dir><cachedir>${tmpdir()}/og-cache</cachedir></fontconfig>`);
process.env.FONTCONFIG_FILE = conf;

const svg = `<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg">
  <rect width="1200" height="630" fill="#0f172a"/>
  <rect width="1200" height="8" fill="#2563eb"/>
  <text x="80" y="150" font-family="Inter" font-size="30" font-weight="600" fill="#2563eb">NEXT BLOGPANEL</text>
  <text x="80" y="280" font-family="Inter" font-size="68" font-weight="600" fill="#ffffff">A complete, drop-in</text>
  <text x="80" y="360" font-family="Inter" font-size="68" font-weight="600" fill="#ffffff">blog engine for Next.js</text>
  <text x="80" y="470" font-family="Inter" font-size="30" fill="#94a3b8">npm install next-blogpanel</text>
</svg>`;

const png = await sharp(Buffer.from(svg)).png().toBuffer();
writeFileSync('site/public/og.png', png);
console.log(`wrote site/public/og.png (${png.length} bytes)`);
