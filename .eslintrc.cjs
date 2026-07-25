/**
 * ESLint config for next-blogpanel.
 *
 * ESLint 8.57 is what's installed (package.json pins ^8.56.0). Flat config
 * (eslint.config.js) is only opt-in-experimental on 8.x behind the
 * ESLINT_USE_FLAT_CONFIG env var, and becomes the default in ESLint 9 — not
 * what's installed here. The classic .eslintrc format is the one that works
 * out of the box on this toolchain, so that's what this is. Named .cjs
 * (rather than .js) because package.json has "type": "module": ESLint loads
 * .eslintrc.js with require(), and a plain .js file would be parsed as an ES
 * module under that setting, which breaks the config load.
 */
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 2021,
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
    project: './tsconfig.json',
  },
  env: {
    node: true,
    browser: true,
    es2021: true,
  },
  plugins: ['@typescript-eslint', 'react', 'react-hooks'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'plugin:react/recommended',
    'plugin:react/jsx-runtime',
    'plugin:react-hooks/recommended',
  ],
  settings: {
    react: { version: 'detect' },
  },
  rules: {
    // --- Type-aware checks worth the project-service cost: these catch real
    // bugs (a promise whose rejection is silently dropped, a promise handed
    // to a callback that only ever runs sync code) rather than style.
    '@typescript-eslint/no-floating-promises': 'error',

    // --- Turned off: fights this codebase's established conventions rather
    // than finding bugs. See task-14-report.md for the full rationale on
    // each of these.

    // The codebase leans on `as unknown as T` throughout src/lib/db.ts (and
    // elsewhere) to bridge the MongoDB driver's document types to this
    // package's domain types. That's a deliberate, consistent pattern, not
    // an accident — banning `any` doesn't touch it (no bare `any` is used),
    // but no-explicit-any would still need tuning per-file for the rare
    // legitimate `any` (e.g. generic JSON blobs); left default-on since it
    // barely fires. no-unsafe-* (which WOULD fire heavily on the `as unknown
    // as T` pattern) is intentionally not enabled — see below.
    '@typescript-eslint/no-explicit-any': 'warn',

    // These four are the type-aware "unsafe" family. They fire on nearly
    // every `as unknown as T` cast and every MongoDB driver call in
    // src/lib/db.ts and src/lib/*.ts — that's the codebase's standing
    // pattern for bridging loosely-typed driver results to domain types, not
    // a bug. Enabling them would mean silencing hundreds of individual call
    // sites rather than fixing anything.
    '@typescript-eslint/no-unsafe-assignment': 'off',
    '@typescript-eslint/no-unsafe-member-access': 'off',
    '@typescript-eslint/no-unsafe-call': 'off',
    '@typescript-eslint/no-unsafe-return': 'off',
    '@typescript-eslint/no-unsafe-argument': 'off',

    // Non-null assertions (`value!`) and `{}`-ish empty interfaces show up
    // deliberately in a few spots (e.g. narrowing after an explicit
    // existence check). Not worth a rule fight over a handful of call sites.
    '@typescript-eslint/no-non-null-assertion': 'off',

    // Import order, quote style, arrow-vs-function, etc. are not covered by
    // this config at all — this repo doesn't run Prettier and has no
    // existing import-sort convention to enforce, so adding style rules here
    // would just produce nits nobody asked for.

    'react/prop-types': 'off', // TypeScript prop types make this redundant.
    'react/display-name': 'off', // Fires on inline component factories in a couple of files; TSX gives components names via the assigned identifier, and adding displayName everywhere is pure churn.

    '@typescript-eslint/no-unused-vars': [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
    ],

    // `while (true) { ... return ...; }` is the deliberate shape of the
    // retry-until-unique-slug loop in src/lib/slug.ts — a real exit
    // condition inside the loop, just not one ESLint's static check can see
    // in the loop header. checkLoops:false keeps `if (true)` / `x = 1; if
    // (x)`-style genuine constant-condition bugs flagged elsewhere while not
    // flagging this idiom.
    'no-constant-condition': ['error', { checkLoops: false }],

    // React event handlers (onClick={async () => {...}}) are idiomatic
    // throughout src/admin/*.tsx — React ignores the returned promise, and
    // every one of these handlers already wraps its body in try/catch. This
    // codebase does that at ~20 call sites; flagging "attribute" usage would
    // mean adding a no-op `void` wrapper at every one for no behavioral
    // change. The other checksVoidReturn categories (arguments, properties,
    // returns, variables) stay on, since those catch real
    // dropped-rejection bugs rather than this idiom.
    '@typescript-eslint/no-misused-promises': [
      'error',
      { checksVoidReturn: { attributes: false } },
    ],
  },
  overrides: [
    {
      // CLI scripts run under plain Node, not a bundler — the env difference
      // matters for `no-undef`-adjacent globals ESLint's `node` env exposes.
      files: ['src/cli/**/*.ts'],
      env: { node: true, browser: false },
    },
  ],
  ignorePatterns: ['dist/', 'node_modules/'],
};
