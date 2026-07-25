import fs from 'fs';
import path from 'path';
import { getTemplates, toDir, toUrl } from './templates';

interface InitOptions {
  blogPath: string;
  adminPath: string;
  apiPath: string;
  example?: boolean;
}

export async function init(options: InitOptions) {
  const cwd = process.cwd();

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
  const appDir = fs.existsSync(path.join(cwd, 'src', 'app'))
    ? path.join(cwd, 'src', 'app')
    : path.join(cwd, 'app');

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

  const templates = getTemplates(options);

  for (const template of templates) {
    const filePath = path.join(appDir, template.path);
    const dir = path.dirname(filePath);

    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    if (fs.existsSync(filePath)) {
      console.log(`  ⚠ Skipping ${template.path} (already exists)`);
      continue;
    }

    fs.writeFileSync(filePath, template.content);
    console.log(`  ✓ ${template.path}`);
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
    fs.writeFileSync(
      envExamplePath,
      `# Next BlogPanel Configuration
# Copy this to .env.local and fill in your values

# MongoDB Connection
BLOGPANEL_MONGODB_URI=mongodb+srv://user:pass@cluster.mongodb.net/mydb

# Cloudflare R2 Storage
BLOGPANEL_R2_ACCOUNT_ID=your-account-id
BLOGPANEL_R2_ACCESS_KEY=your-access-key
BLOGPANEL_R2_SECRET_KEY=your-secret-key
BLOGPANEL_R2_BUCKET=blog-media
BLOGPANEL_R2_PUBLIC_URL=https://media.yourdomain.com

# Authentication
BLOGPANEL_API_KEY=your-secure-api-key-must-be-at-least-32-characters-long

# Site Info
BLOGPANEL_SITE_URL=https://yourdomain.com
BLOGPANEL_SITE_NAME="Your Site Name"
`
    );
    console.log('  ✓ .env.local.example');
  }

  console.log('');
  console.log('  Done! Next steps:');
  console.log('');
  console.log('  1. Copy .env.local.example to .env.local and fill in your values');
  console.log('  2. Run: npm run dev');
  console.log(`  3. Visit: http://localhost:3000${adminUrl}`);
  console.log('');
}
