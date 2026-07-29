import { z } from 'zod';
import type { BlogPanelConfig, BlogPanelUserConfig } from './types';
import { DEFAULT_MAX_IMAGE_SIZE, DEFAULT_MAX_UPLOAD_SIZE } from './limits';
import { DEFAULT_BLOG_NAME } from './jsonld';

const envSchema = z.object({
  // Required
  BLOGPANEL_MONGODB_URI: z.string().min(1, 'MongoDB URI is required'),
  BLOGPANEL_API_KEY: z.string().min(32, 'API key must be at least 32 characters'),

  // Optional — Database name (defaults to the database in your connection URI)
  BLOGPANEL_MONGODB_DB: z.string().optional(),

  // Optional — Cloudflare R2 (image storage)
  BLOGPANEL_R2_ACCOUNT_ID: z.string().optional(),
  BLOGPANEL_R2_ACCESS_KEY: z.string().optional(),
  BLOGPANEL_R2_SECRET_KEY: z.string().optional(),
  BLOGPANEL_R2_BUCKET: z.string().optional(),
  BLOGPANEL_R2_PUBLIC_URL: z.string().optional(),

  // Optional — force a storage backend regardless of what is configured.
  //
  // Not a z.enum(['gridfs','r2']) any more: a custom provider registered via
  // registerStorageProvider() is selectable here by its own name, and an enum
  // could not know those names — they are supplied by application code at
  // runtime, long after this schema is evaluated.
  //
  // The enum did buy loud detection of a typo, and that is not given up, only
  // moved: getStorageProviderByName() throws StorageProviderNotRegisteredError
  // and names every resolvable provider. That is a strictly better failure
  // than the enum's, which rejected the whole environment — taking down
  // routes that never touch storage — and could only say "expected 'gridfs' |
  // 'r2'". Left as a plain optional string rather than .min(1) so that an
  // empty `BLOGPANEL_STORAGE=` line, which reads as "unset" in every .env
  // file, does not fail config parsing process-wide; getStorageProvider()
  // treats blank as absent.
  BLOGPANEL_STORAGE: z.string().optional(),

  // Optional — Site info (defaults provided)
  BLOGPANEL_SITE_URL: z.string().optional().default(''),
  // Default shared with the JSON-LD `Blog` node's own fallback, so a component
  // that cannot read this variable still names the blog identically.
  BLOGPANEL_SITE_NAME: z.string().optional().default(DEFAULT_BLOG_NAME),
});

export type EnvConfig = z.infer<typeof envSchema>;

let cachedEnv: EnvConfig | null = null;

export function getEnvConfig(): EnvConfig {
  if (cachedEnv) return cachedEnv;

  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    const missing = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Next BlogPanel configuration error:\n${missing.join('\n')}`);
  }

  cachedEnv = result.data;
  return cachedEnv;
}

/** Test-only: invalidates the cached env so a later getEnvConfig() re-parses process.env. */
export function resetEnvCache(): void {
  cachedEnv = null;
}

/**
 * The environment variable that sizes the audit trail's TTL index.
 *
 * Retention is environment configuration, not application configuration, and
 * that distinction is the whole fix. `next-blogpanel migrate` is the only
 * thing that acts on this value, it runs as its own process, and it cannot
 * read `next-blogpanel.config.ts`: doing that needs a TypeScript transpiler
 * the published package does not ship, and would mean executing a user's
 * config — hooks, imports of app modules, anything — inside the CLI. So the
 * value lives where every other setting the CLI needs already lives, is
 * loaded from `.env.local`/`.env` by the same code that loads
 * `BLOGPANEL_MONGODB_URI`, and survives into the CI and container
 * environments where `migrate` actually runs.
 */
export const AUDIT_RETENTION_ENV_VAR = 'BLOGPANEL_AUDIT_RETENTION_DAYS';

/** Retention applied when {@link AUDIT_RETENTION_ENV_VAR} is not set. */
export const DEFAULT_AUDIT_RETENTION_DAYS = 90;

export interface AuditRetention {
  /** Days to keep audit entries. `0` means never expire them. */
  days: number;
  /** Where the number came from, so `migrate` can report it rather than assert it. */
  source: 'env' | 'default';
}

/**
 * Resolves how long audit entries are kept.
 *
 * A malformed value throws instead of falling back. The fallback is the
 * dangerous branch here: this number becomes a MongoDB TTL index, and a TTL
 * index deletes rows permanently and silently. An operator who typed
 * `BLOGPANEL_AUDIT_RETENTION_DAYS=ninety` and got a 90-day window would have
 * no way to tell that apart from one they had asked for, and no way to get
 * the deleted entries back. Refusing to run is recoverable; guessing is not.
 */
export function resolveAuditRetentionDays(
  env: NodeJS.ProcessEnv = process.env
): AuditRetention {
  const raw = env[AUDIT_RETENTION_ENV_VAR];

  // A bare `BLOGPANEL_AUDIT_RETENTION_DAYS=` line reads as "not configured" in
  // every .env file there is, and is treated that way here rather than as 0 —
  // turning expiry off because of a blank line would be the same silent
  // decision about someone's data, pointed the other way.
  if (raw === undefined || raw.trim() === '') {
    return { days: DEFAULT_AUDIT_RETENTION_DAYS, source: 'default' };
  }

  const value = raw.trim();
  // Deliberately stricter than parseInt: '90d' and '1.5' would both parse to
  // a number that is not what was written.
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error(
      `Next BlogPanel: ${AUDIT_RETENTION_ENV_VAR} must be a whole number of days, but it is set to "${raw}".\n` +
        `  Use a positive number of days (for example 365), or 0 to keep audit entries forever.\n` +
        `  Refusing to fall back to the ${DEFAULT_AUDIT_RETENTION_DAYS}-day default: that value becomes a MongoDB TTL index, which deletes audit entries permanently, and applying a retention window nobody asked for is not a recoverable mistake.\n` +
        `  Fix the value in .env.local (or your deployment environment) and run \`next-blogpanel migrate\` again.`
    );
  }

  return { days: Number(value), source: 'env' };
}

export function isR2Configured(): boolean {
  const env = getEnvConfig();
  return !!(
    env.BLOGPANEL_R2_ACCOUNT_ID &&
    env.BLOGPANEL_R2_ACCESS_KEY &&
    env.BLOGPANEL_R2_SECRET_KEY &&
    env.BLOGPANEL_R2_BUCKET &&
    env.BLOGPANEL_R2_PUBLIC_URL
  );
}

const defaultConfig: BlogPanelConfig = {
  basePath: '/blog',
  adminPath: '/admin/blog',
  apiPath: '/api/blog',
  postsPerPage: 10,
  excerptLength: 160,
  codeHighlighter: 'shiki',
  editor: {
    blocks: [
      'paragraph',
      'heading',
      'image',
      'codeBlock',
      'blockquote',
      'bulletList',
      'orderedList',
      'taskList',
      'table',
      'embed',
      'horizontalRule',
      'callout',
      'tableOfContents',
      'faq',
      'howTo',
      'html',
    ],
    maxImageSize: DEFAULT_MAX_IMAGE_SIZE,   // stored result ceiling — compression target
    maxUploadSize: DEFAULT_MAX_UPLOAD_SIZE, // raw ingest ceiling — rejection threshold
    imageFormats: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'],
    autosaveInterval: 30000,
  },
  seo: {
    titleTemplate: '%s | %siteName%',
    generateRSS: true,
    generateSitemap: true,
    structuredData: true,
    minContentLength: 300,
  },
  auth: {
    strategy: 'api-key',
  },
  features: {
    search: true,
    relatedPosts: true,
    readingProgress: true,
    tableOfContents: true,
    shareButtons: true,
    darkMode: true,
    scheduling: true,
    revisionHistory: true,
    imageOptimization: true,
  },
  theme: {
    darkMode: true,
    variables: {
      '--nbp-primary': '#2563eb',
      '--nbp-primary-hover': '#1d4ed8',
      '--nbp-text': '#1f2937',
      '--nbp-text-muted': '#6b7280',
      '--nbp-bg': '#ffffff',
      '--nbp-bg-secondary': '#f9fafb',
      '--nbp-card-bg': '#ffffff',
      '--nbp-border': '#e5e7eb',
      '--nbp-radius': '0.5rem',
      '--nbp-font-heading': '"Inter", system-ui, sans-serif',
      '--nbp-font-body': '"Inter", system-ui, sans-serif',
      '--nbp-font-code': '"JetBrains Mono", "Fira Code", monospace',
    },
  },
  hooks: {},
};

/**
 * Merges `userConfig` over `base`, per-key, including the nested groups.
 *
 * `base` is a full `BlogPanelConfig`, not necessarily `defaultConfig` — see
 * `setConfig()` below for why that distinction matters.
 */
function mergeConfig(base: BlogPanelConfig, userConfig?: BlogPanelUserConfig): BlogPanelConfig {
  return {
    ...base,
    ...userConfig,
    editor: { ...base.editor, ...userConfig?.editor },
    seo: { ...base.seo, ...userConfig?.seo },
    auth: { ...base.auth, ...userConfig?.auth },
    features: { ...base.features, ...userConfig?.features },
    theme: {
      ...base.theme,
      ...userConfig?.theme,
      variables: { ...base.theme.variables, ...userConfig?.theme?.variables },
    },
    hooks: { ...base.hooks, ...userConfig?.hooks },
  };
}

/**
 * Where the installed configuration lives.
 *
 * Deliberately NOT a module-level `let`. Next.js instantiates server modules
 * per route entry: a value assigned to module scope while handling
 * `/api/blog/media` is not guaranteed to be visible to the module instance
 * that serves `/blog/[slug]`, and in a production build with per-route
 * bundling it usually is not. Module state would therefore make "did the
 * user's config reach this code?" depend on which route the request happened
 * to hit first — the exact class of bug that shipped `/api/blog/...` image
 * URLs into databases scaffolded with `--api-path /api/articles`.
 *
 * `globalThis` keyed by a `Symbol.for()` is process-wide and shared by every
 * bundle in that process (the same reason the standard Next.js MongoClient
 * singleton lives there), so one `setConfig()` call from any entry point
 * installs the configuration for all of them. The symbol is registry-keyed so
 * that two copies of this module — duplicated by bundling, or by two
 * different versions of the package in one tree — still address the same slot.
 */
const CONFIG_SLOT = Symbol.for('next-blogpanel.config.v1');

interface ConfigSlot {
  /** True once setConfig() has run in this process. */
  installed: boolean;
  config: BlogPanelConfig;
}

function slot(): ConfigSlot {
  const store = globalThis as unknown as Record<symbol, ConfigSlot | undefined>;
  let current = store[CONFIG_SLOT];
  if (!current) {
    current = { installed: false, config: mergeConfig(defaultConfig) };
    store[CONFIG_SLOT] = current;
  }
  return current;
}

/**
 * Where "a later setConfig() call warned about a conflicting apiPath"
 * de-duplication lives, so a warning is not re-emitted for a transition this
 * process has already reported. Separate from CONFIG_SLOT so `resetConfig()`
 * can drop it independently — tests reset the config between cases and
 * should not have earlier warnings suppress a later, otherwise-identical one.
 */
const CONFIG_WARNED = Symbol.for('next-blogpanel.config.warned');

function warnApiPathConflict(previous: string, next: string): void {
  const store = globalThis as unknown as Record<symbol, Set<string> | undefined>;
  const seen = (store[CONFIG_WARNED] ||= new Set<string>());
  const key = `${previous}=>${next}`;
  if (seen.has(key)) return;
  seen.add(key);
  console.warn(
    `[blogpanel] setConfig() was called again with a different apiPath ('${next}', previously ` +
      `'${previous}'). apiPath is baked into every GridFS media URL already written to the ` +
      `database and into post bodies that embed those images, so this does not retroactively fix ` +
      `or break anything already stored — but every upload from this point on will use the new ` +
      `value. If that is not what you intended, look for more than one setConfig() call with a ` +
      `hardcoded apiPath (for example, your own call alongside the generated next-blogpanel.setup.ts).`
  );
}

export function defineConfig(config: BlogPanelUserConfig): BlogPanelUserConfig {
  return config;
}

/**
 * Installs the user's `next-blogpanel.config.ts` into the server runtime.
 *
 * Called by the `next-blogpanel.setup` module that `init` scaffolds, which
 * every generated route handler, layout and page imports. Calling it more
 * than once is fine and expected — each bundled copy of the setup module
 * installs the same object, and repeating an identical call is a no-op.
 *
 * The argument is merged over whatever is already installed: the defaults on
 * the very first call in this process, and the previously installed config on
 * every call after that. It is deliberately NOT always merged over the
 * defaults — that would let a later *partial* call silently discard keys only
 * an earlier call set. Concretely: the generated setup module installs the
 * full config once; if application code then calls `setConfig({ theme: {...} })`
 * on its own (`docs/configuration.md` shows exactly that pattern), merging
 * over the defaults would reset `apiPath` back to `/api/blog` while leaving
 * `installed` true — so `requireApiPath()` would wave the reset value
 * straight through and persist it into GridFS media URLs. Merging over the
 * installed config instead means a later partial call can only add or
 * override the keys it actually mentions.
 *
 * A later call that explicitly sets a *different* `apiPath` than what is
 * already installed is still honoured — this is not a lock — but it is
 * reported with a console warning, once per distinct transition, because that
 * value gets baked into already-persisted media URLs and post bodies.
 */
export function setConfig(userConfig: BlogPanelUserConfig): BlogPanelConfig {
  const current = slot();
  const base = current.installed ? current.config : defaultConfig;

  if (
    current.installed &&
    userConfig.apiPath !== undefined &&
    userConfig.apiPath !== current.config.apiPath
  ) {
    warnApiPathConflict(current.config.apiPath, userConfig.apiPath);
  }

  const merged = mergeConfig(base, userConfig);
  current.config = merged;
  current.installed = true;
  return merged;
}

/** True once a `setConfig()` call has installed a configuration in this process. */
export function isConfigInstalled(): boolean {
  return slot().installed;
}

export function getConfig(userConfig?: BlogPanelUserConfig): BlogPanelConfig {
  // A caller passing overrides gets a one-off merge over the defaults and
  // does not disturb, or read, whatever is installed.
  if (userConfig) return mergeConfig(defaultConfig, userConfig);
  return slot().config;
}

/**
 * Thrown by `requireApiPath()` when nothing has installed a configuration in
 * this server runtime.
 *
 * A dedicated class rather than a string-matched `Error`: callers that need
 * to tell "no config installed" apart from any other failure (e.g.
 * `POST /media`, which passes this specific message through to the client
 * instead of flattening it to a generic 500) should match on `instanceof`,
 * not on `error.message.startsWith(...)`. A message-prefix check breaks the
 * moment the wording changes for any reason — a typo fix, a translation, a
 * clarification — and silently falls back to the generic branch instead of
 * failing a test. `instanceof` cannot drift like that.
 */
export class ConfigNotInstalledError extends Error {
  constructor(context: string) {
    super(
      `Next BlogPanel: no configuration has been installed in this server runtime, so ${context} cannot be resolved.\n` +
        `  This value is built from \`apiPath\` and then stored permanently, so falling back to the default ('${defaultConfig.apiPath}') would write a URL that may never resolve.\n` +
        `  Fix: import the setup module \`next-blogpanel init\` generated next to your app directory (app/next-blogpanel.setup.ts) from the route handler that reaches this code, or call setConfig(config) yourself before serving requests.\n` +
        `  See docs/configuration.md — "Getting the config to the server".`
    );
    this.name = 'ConfigNotInstalledError';
  }
}

/**
 * Returns `apiPath` for callers that must not fall back to the default.
 *
 * `getConfig().apiPath` answers "/api/blog" whether that is what the user
 * configured or whether nothing was ever installed, and the two are
 * indistinguishable. That is harmless for a link, but GridFS media URLs are
 * built from it and persisted — into the `nbk_media` document and into the
 * body of every post that embeds the image. A guessed prefix there is not
 * recoverable by fixing the config later, so guessing is refused.
 */
export function requireApiPath(context: string): string {
  const current = slot();
  if (!current.installed) {
    throw new ConfigNotInstalledError(context);
  }
  return current.config.apiPath;
}

/** Test-only: drops the installed configuration so the next read starts clean. */
export function resetConfig(): void {
  const store = globalThis as unknown as Record<symbol, unknown>;
  delete store[CONFIG_SLOT];
  delete store[CONFIG_WARNED];
}

export function getBlogConfig() {
  const env = getEnvConfig();
  const config = getConfig();

  return {
    ...config,
    siteUrl: env.BLOGPANEL_SITE_URL,
    siteName: env.BLOGPANEL_SITE_NAME,
    metadata: {
      title: `Blog | ${env.BLOGPANEL_SITE_NAME}`,
      description: `Latest posts from ${env.BLOGPANEL_SITE_NAME}`,
      openGraph: {
        title: `Blog | ${env.BLOGPANEL_SITE_NAME}`,
        description: `Latest posts from ${env.BLOGPANEL_SITE_NAME}`,
        url: `${env.BLOGPANEL_SITE_URL}${config.basePath}`,
        siteName: env.BLOGPANEL_SITE_NAME,
        type: 'website',
      },
    },
  };
}
