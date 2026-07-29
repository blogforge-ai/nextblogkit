# Bundled font

`Inter-SemiBold.ttf` is Inter v4.1 (the static, non-variable SemiBold weight),
downloaded from https://github.com/rsms/inter/releases/tag/v4.1
(`extras/ttf/Inter-SemiBold.ttf` inside that release's zip).

Licensed under the SIL Open Font License, Version 1.1 — see `OFL.txt` in this
directory for the full license text.

This font is bundled solely so that `next-blogpanel`'s server-side Open Graph
card renderer (`src/lib/og-image.ts`) has a real font available wherever it
runs, including serverless/container hosts that ship no fonts of their own.
It is not exposed to consuming applications' own typography.
