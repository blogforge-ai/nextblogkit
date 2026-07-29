import fs from 'fs';
import path from 'path';
import { getTemplates, getEnvExample, toDir, toUrl, SETUP_MODULE } from './templates';

const SETUP_TEMPLATE_PATH = `${SETUP_MODULE}.ts`;

interface InitOptions {
  blogPath: string;
  adminPath: string;
  apiPath: string;
  example?: boolean;
  /**
   * Overrides `process.cwd()`. Not exposed as a CLI flag — Commander never
   * sets it, so real invocations are unaffected — it exists so tests can
   * point `init` at a scratch project directory without `process.chdir()`,
   * which vitest's default worker-thread pool does not support.
   */
  cwd?: string;
}

export async function init(options: InitOptions) {
  const cwd = options.cwd || process.cwd();

  // Verify this is a Next.js project
  const packageJsonPath = path.join(cwd, 'package.json');
  if (!fs.existsSync(packageJsonPath)) {
    console.error('Error: No package.json found. Run this in a Next.js project root.');
    process.exit(1);
  }

  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
  const hasNext = pkg.dependencies?.next || pkg.devDependencies?.next;
  if (!hasNext) {
    console.error('Error: next is not a dependency. This must be a Next.js project.');
    process.exit(1);
  }

  // Detect app directory
  const usesSrcDir = fs.existsSync(path.join(cwd, 'src', 'app'));
  const appDir = usesSrcDir ? path.join(cwd, 'src', 'app') : path.join(cwd, 'app');

  if (!fs.existsSync(appDir)) {
    console.error('Error: No app/ directory found. Next BlogPanel requires the Next.js App Router.');
    process.exit(1);
  }

  // Normalise once and reuse everywhere below, so the folders, their contents,
  // and the config file can never disagree about what the chosen paths are.
  const blogDir = toDir(options.blogPath);
  const adminDir = toDir(options.adminPath);
  const apiDir = toDir(options.apiPath);
  const blogUrl = toUrl(options.blogPath);
  const adminUrl = toUrl(options.adminPath);
  const apiUrl = toUrl(options.apiPath);

  // Reject degenerate paths before writing anything. An empty/root path would
  // collide with the host app's own app/page.tsx, and two options resolving to
  // the same directory would silently collapse one tree onto the other (the
  // "already exists" skip guard below would then drop the second tree with a
  // single easy-to-miss console line).
  const named: [string, string][] = [
    ['--blog-path', blogDir],
    ['--admin-path', adminDir],
    ['--api-path', apiDir],
  ];

  const rootPaths = named.filter(([, dir]) => dir === '');
  if (rootPaths.length > 0) {
    const flags = rootPaths.map(([flag]) => flag).join(' and ');
    console.error(
      `Error: ${flags} resolve${rootPaths.length === 1 ? 's' : ''} to the site root ('/'). Choose a non-root path, e.g. '/blog'.`
    );
    process.exit(1);
  }

  for (let i = 0; i < named.length; i++) {
    for (let j = i + 1; j < named.length; j++) {
      if (named[i][1] === named[j][1]) {
        console.error(
          `Error: ${named[i][0]} and ${named[j][0]} both resolve to 'app/${named[i][1]}/'. Choose distinct paths.`
        );
        process.exit(1);
      }
    }
  }

  // Warn when a previous init used different paths — the old tree is left orphaned.
  const knownDefaults = ['blog', 'admin/blog', 'api/blog'];
  const chosen = [blogDir, adminDir, apiDir];
  for (const [i, def] of knownDefaults.entries()) {
    if (chosen[i] !== def && fs.existsSync(path.join(appDir, def))) {
      console.log(`  ⚠ Found an existing app/${def}/ from a previous init.`);
      console.log(`    You are scaffolding to app/${chosen[i]}/ — remove the old folder when ready.`);
    }
  }

  console.log('');
  console.log('  Next BlogPanel — Initializing...');
  console.log('');

  // The setup module sits inside the app directory and imports the config
  // file from the project root, so how far up that is depends on whether the
  // app lives at app/ or src/app/.
  const templates = getTemplates({
    ...options,
    configImport: usesSrcDir ? '../../next-blogpanel.config' : '../next-blogpanel.config',
  });

  // Tracked so the "config never reaches your existing files" warning at the
  // end of this function can name exactly what happened: the setup module is
  // new (nothing before 1.0 imported the user's config at runtime), so on an
  // upgrade where every scaffolded file already exists, this loop writes the
  // setup module and then skips every single file that would otherwise have
  // imported it — leaving nothing to install the config at all.
  let setupModuleWritten = false;
  const skippedFiles: string[] = [];

  for (const template of templates) {
    const filePath = path.join(appDir, template.path);
    const dir = path.dirname(filePath);

    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    if (fs.existsSync(filePath)) {
      console.log(`  ⚠ Skipping ${template.path} (already exists)`);
      if (template.path !== SETUP_TEMPLATE_PATH) {
        skippedFiles.push(template.path);
      }
      continue;
    }

    fs.writeFileSync(filePath, template.content);
    console.log(`  ✓ ${template.path}`);
    if (template.path === SETUP_TEMPLATE_PATH) {
      setupModuleWritten = true;
    }
  }

  // middleware.ts must sit at the project root (or src/), not inside app/.
  const middlewarePath = path.join(cwd, usesSrcDir ? 'src' : '', 'middleware.ts');
  if (fs.existsSync(middlewarePath)) {
    console.log('  ⚠ Skipping middleware.ts (already exists) — add createBlogRedirectMiddleware to it yourself; see docs/configuration.md.');
  } else {
    fs.writeFileSync(
      middlewarePath,
      `import { createBlogRedirectMiddleware } from 'next-blogpanel/middleware';

const redirects = createBlogRedirectMiddleware({ apiPath: '${apiUrl}' });

export default async function middleware(request: import('next/server').NextRequest) {
  return redirects(request);
}

export const config = {
  matcher: ['/((?!_next/|favicon.ico|.*\\\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|txt|xml)$).*)'],
};
`
    );
    console.log('  ✓ middleware.ts');
  }

  // Create config file
  const configPath = path.join(cwd, 'next-blogpanel.config.ts');
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(
      configPath,
      `import { defineConfig } from 'next-blogpanel';

export default defineConfig({
  basePath: '${blogUrl}',
  adminPath: '${adminUrl}',
  apiPath: '${apiUrl}',
  auth: {
    strategy: 'api-key',
  },
});
`
    );
    console.log('  ✓ next-blogpanel.config.ts');
  }

  // Create .env.local.example
  const envExamplePath = path.join(cwd, '.env.local.example');
  if (!fs.existsSync(envExamplePath)) {
    fs.writeFileSync(envExamplePath, getEnvExample());
    console.log('  ✓ .env.local.example');
  }

  console.log('');
  console.log('  Done! Next steps:');
  console.log('');
  console.log('  1. Copy .env.local.example to .env.local and fill in your values');
  console.log('  2. Run: npm run dev');
  console.log(`  3. Visit: http://localhost:3000${adminUrl}`);
  console.log('');

  // Printed last, not interleaved with the per-file lines above, because a
  // 20-file scaffold run buries anything printed mid-loop. This is the
  // upgrade hazard that blocks a 0.7.x -> 1.0 migration if missed: the setup
  // module is what hands next-blogpanel.config.ts to the server at runtime,
  // and it was freshly created just now — but every file that would import
  // it already existed and was left untouched, so nothing installs the
  // config. Every GridFS upload will fail with CONFIG_NOT_INSTALLED until the
  // import is added by hand.
  if (setupModuleWritten && skippedFiles.length > 0) {
    console.log(`  ⚠ IMPORTANT: ${SETUP_TEMPLATE_PATH} was created, but ${skippedFiles.length} existing file${skippedFiles.length === 1 ? '' : 's'} that would import it ${skippedFiles.length === 1 ? 'was' : 'were'} left untouched:`);
    console.log('');
    for (const file of skippedFiles) {
      console.log(`      - ${file}`);
    }
    console.log('');
    console.log(`    None of them installs your next-blogpanel.config.ts at runtime, so every`);
    console.log(`    GridFS media upload will fail with CONFIG_NOT_INSTALLED instead of writing`);
    console.log(`    a URL — add this import to the top of each file above:`);
    console.log('');
    console.log(`      import '<relative path to app dir>/${SETUP_MODULE}';`);
    console.log('');
    console.log('    See docs/migrating-from-nextblogkit.md for the exact import line per file.');
    console.log('');
  }
}
