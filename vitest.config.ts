import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    testTimeout: 30000,
    // .tsx is included so React component tests can live alongside the node
    // tests. The global environment stays 'node' — component tests opt into
    // jsdom per-file with a `// @vitest-environment jsdom` docblock.
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    server: {
      deps: {
        // tippy.js ships CommonJS with no `exports` map, so Node's interop
        // hands @tiptap/extension-bubble-menu a namespace object where it
        // expects the callable default — `tippy(...)` then throws from inside
        // ProseMirror's plugin-view update, aborting dispatchTransaction
        // before TipTap emits `update`. Inlining these two makes Vite
        // transform them and apply correct ESM/CJS interop. Test-time only;
        // real bundlers (tsup/Next) resolve tippy's `module` field fine.
        inline: [/@tiptap\//, 'tippy.js'],
      },
    },
  },
});
