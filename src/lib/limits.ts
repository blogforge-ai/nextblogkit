/**
 * Single source of truth for the two image size ceilings.
 *
 * Deliberately dependency-free (no zod, no other imports) so that
 * client-bundled code — e.g. `src/editor/extensions/image-upload.ts`,
 * which runs in the browser — can import these constants without
 * pulling `src/lib/config.ts`'s zod env schema into the client bundle.
 *
 * `src/lib/config.ts`'s `defaultConfig.editor` reads its defaults from
 * here too, so there is exactly one place either number is defined.
 */

/** Ceiling on the STORED result. Enforced by compression, never by rejection. */
export const DEFAULT_MAX_IMAGE_SIZE = 2 * 1024 * 1024;

/** Ceiling on the RAW upload. Enforced by rejection, before buffering. */
export const DEFAULT_MAX_UPLOAD_SIZE = 10 * 1024 * 1024;
