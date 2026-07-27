/**
 * The upgrade notes are load-bearing documentation, and this file treats them
 * as such.
 *
 * `AdminLayout` renders an "Audit Log" nav item unconditionally, but the page
 * it links to and the API route behind it exist only as `init` scaffolding.
 * An existing install that upgrades to 1.2.0 without re-scaffolding therefore
 * gets a nav link straight to a Next.js 404 — unchanged consumer code
 * invalidated by a release. That is a documentation defect, so it gets a
 * documentation test: the upgrade notes must name both files and give their
 * contents, or this fails.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { getTemplates } from '../../src/cli/templates';
import { buildNavItems } from '../../src/admin/AdminLayout';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const API_DOC = readFileSync(resolve(REPO_ROOT, 'docs/api.md'), 'utf-8');

/** The text of a `## `-level section, up to the next `## ` heading. */
function section(doc: string, heading: string): string {
  const start = doc.indexOf(heading);
  expect(start, `heading not found: ${heading}`).toBeGreaterThan(-1);
  const rest = doc.slice(start + heading.length);
  const end = rest.search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end);
}

describe('docs/api.md — Upgrading to 1.2.0', () => {
  const upgrade = section(API_DOC, '\n## Upgrading to 1.2.0\n');

  it('tells an upgrading install that the audit page and route are new files it does not have', () => {
    expect(upgrade).toContain('audit/page.tsx');
    expect(upgrade).toContain('audit/route.ts');
  });

  it('gives the exact contents of both scaffolded files, so they can be added by hand', () => {
    expect(upgrade).toContain("import { AuditLog } from 'next-blogpanel/admin';");
    expect(upgrade).toContain("export { GET } from 'next-blogpanel/api/audit';");
    // Every scaffolded file imports the generated setup module; omitting that
    // line is how you get CONFIG_NOT_INSTALLED instead of a working page.
    expect(upgrade).toContain('next-blogpanel.setup');
  });

  it('explains why doing nothing is not an option — the nav item is already there', () => {
    expect(upgrade).toMatch(/Audit Log/);
    expect(upgrade).toMatch(/404/);
  });

  it('names the exact contents the scaffolder would have written', () => {
    const templates = getTemplates({
      blogPath: '/blog',
      adminPath: '/admin/blog',
      apiPath: '/api/blog',
    });
    const page = templates.find((t) => t.path === 'admin/blog/audit/page.tsx');
    const route = templates.find((t) => t.path === 'api/blog/audit/route.ts');
    expect(page).toBeDefined();
    expect(route).toBeDefined();

    // Every non-comment line of the real template has to appear in the doc,
    // so the two cannot drift apart silently.
    for (const line of page!.content.split('\n').filter(Boolean)) {
      expect(upgrade).toContain(line);
    }
    for (const line of route!.content.split('\n').filter(Boolean)) {
      expect(upgrade).toContain(line);
    }
  });
});

/**
 * The code-side guard against a repeat. It passes today and is meant to: it
 * exists so that the *next* nav item added without a matching scaffolded page
 * fails here instead of in a user's browser.
 */
describe('admin nav items and the init scaffold agree', () => {
  it('every nav item links to a page `init` actually writes', () => {
    const templates = getTemplates({
      blogPath: '/blog',
      adminPath: '/admin/blog',
      apiPath: '/api/blog',
    });
    const paths = new Set(templates.map((t) => t.path));

    for (const item of buildNavItems('/admin/blog')) {
      const dir = item.href.replace(/^\/+/, '');
      expect(paths.has(`${dir}/page.tsx`), `no scaffolded page for nav item "${item.label}" (${item.href})`).toBe(true);
    }
  });
});
