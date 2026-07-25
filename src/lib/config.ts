import { z } from 'zod';
import type { BlogPanelConfig } from './types';
import { DEFAULT_MAX_IMAGE_SIZE, DEFAULT_MAX_UPLOAD_SIZE } from './limits';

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

  // Optional — force a storage backend regardless of what is configured
  BLOGPANEL_STORAGE: z.enum(['gridfs', 'r2']).optional(),

  // Optional — Site info (defaults provided)
  BLOGPANEL_SITE_URL: z.string().optional().default(''),
  BLOGPANEL_SITE_NAME: z.string().optional().default('Blog'),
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

let cachedConfig: BlogPanelConfig | null = null;

export function defineConfig(config: Partial<BlogPanelConfig>): Partial<BlogPanelConfig> {
  return config;
}

export function getConfig(userConfig?: Partial<BlogPanelConfig>): BlogPanelConfig {
  if (cachedConfig && !userConfig) return cachedConfig;

  const merged: BlogPanelConfig = {
    ...defaultConfig,
    ...userConfig,
    editor: { ...defaultConfig.editor, ...userConfig?.editor },
    seo: { ...defaultConfig.seo, ...userConfig?.seo },
    auth: { ...defaultConfig.auth, ...userConfig?.auth },
    features: { ...defaultConfig.features, ...userConfig?.features },
    theme: {
      ...defaultConfig.theme,
      ...userConfig?.theme,
      variables: { ...defaultConfig.theme.variables, ...userConfig?.theme?.variables },
    },
    hooks: { ...defaultConfig.hooks, ...userConfig?.hooks },
  };

  if (!userConfig) {
    cachedConfig = merged;
  }

  return merged;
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
