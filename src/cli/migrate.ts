import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getDb, ensureIndexes } from '../lib/db';
import { resolveCategorySlugs, type CategoryRef } from '../lib/categories';
import {
  AUDIT_RETENTION_ENV_VAR,
  DEFAULT_AUDIT_RETENTION_DAYS,
  resolveAuditRetentionDays,
} from '../lib/config';

/**
 * Config filenames `init` may have written, newest-first by preference.
 * Scanned as *text*, never executed — see `warnIfConfigFileSetsRetention`.
 */
const CONFIG_FILENAMES = [
  'next-blogpanel.config.ts',
  'next-blogpanel.config.mts',
  'next-blogpanel.config.js',
  'next-blogpanel.config.mjs',
];

/**
 * Catches the exact trap that made this a data-loss bug rather than a
 * cosmetic one.
 *
 * Through 1.2.0's development, retention lived at `audit.retentionDays` in
 * `next-blogpanel.config.ts`, and the documented procedure — edit that key,
 * run `migrate` — provably did nothing: this process never loads that file.
 * An operator who set `0` to keep the audit trail forever got a 90-day TTL
 * index and a silently emptied log ninety days later, with nothing anywhere
 * to tell them.
 *
 * Retention now comes from the environment, but stale docs, older blog posts
 * and copied config files will keep producing that file for a long time. So:
 * if the config file mentions `retentionDays` and the environment does not
 * set it, say so, once, loudly. This reads the file as plain text and never
 * evaluates it — a config file can import app modules, register hooks or
 * touch Next.js internals, none of which belongs in the CLI's process.
 */
function warnIfConfigFileSetsRetention(cwd: string): void {
  for (const filename of CONFIG_FILENAMES) {
    const path = resolve(cwd, filename);
    if (!existsSync(path)) continue;

    let source: string;
    try {
      source = readFileSync(path, 'utf-8');
    } catch {
      continue; // Unreadable is not this function's problem to report.
    }
    // `continue`, not `return`: a project can hold more than one of these
    // filenames (a stub `next-blogpanel.config.ts` beside a real
    // `next-blogpanel.config.js`, say), and stopping at the first one that
    // happens to say nothing about retention would miss the one that does.
    if (!/\bretentionDays\b/.test(source)) continue;

    console.log(`  ⚠ ${filename} mentions \`retentionDays\`, and this command cannot read it.`);
    console.log(`    \`migrate\` runs as its own process and never loads your TypeScript config`);
    console.log(`    file, so whatever that key says had no effect on the retention applied below.`);
    console.log(`    Set ${AUDIT_RETENTION_ENV_VAR} in .env.local (or your deployment`);
    console.log(`    environment) and run this command again. Remove the key from the config file`);
    console.log(`    once you have — it is not a supported option.`);
    console.log(`    See docs/configuration.md — "Audit retention".`);
    return;
  }
}

/**
 * 1.0.x → 1.1.0: `post.categories` values that are category *names* become
 * category slugs.
 *
 * Normalising writes fixes nothing that is already stored, and stored names
 * are exactly what breaks: `updateCategoryPostCount()` counts with
 * `{ categories: <slug> }`, so a post filed under "AI Search & Discovery"
 * counts towards nothing, and `/blog/category/AI Search & Discovery` is not a
 * URL anyone reaches.
 *
 * Three properties this has to hold, all covered by tests:
 *
 *  - **idempotent** — a value that is already a slug matches on the exact-slug
 *    pass and is written back identically, so a second run is a no-op;
 *  - **lossless** — a value matching no category is left exactly as it is.
 *    Deleting it would destroy the only record of the author's intent, and
 *    creating a category for it would invent data from a typo. It is reported
 *    instead, so the operator can create the category (or fix the post) and
 *    run this again;
 *  - **counts recomputed** — for every category the pass touched, plus every
 *    category any affected post now belongs to. That is the number the user
 *    actually looks at, and it is what has been wrong all along.
 */
async function migrateCategories(): Promise<void> {
  const db = await getDb();
  const categories = db.collection('nbk_categories');
  const posts = db.collection('nbk_posts');

  const refs = (await categories
    .find({}, { projection: { name: 1, slug: 1 } })
    .toArray()) as unknown as CategoryRef[];

  if (refs.length === 0) {
    // Nothing to resolve against. Reporting every value as unmatched here
    // would be noise, not information — on a fresh install it is every post.
    return;
  }

  const cursor = posts.find(
    { categories: { $exists: true, $ne: [] } },
    // `slug` is projected only so a skipped document can be named by something
    // an operator can actually look up, rather than by ObjectId alone.
    { projection: { categories: 1, slug: 1 } }
  );

  let changedPosts = 0;
  let changedValues = 0;
  const unmatchedValues = new Set<string>();
  const unmatchedPosts = new Set<string>();
  const skipped: string[] = [];
  const touched = new Set<string>();

  for await (const post of cursor) {
    // `categories` is *typed* as an array and the zod schema cannot produce
    // anything else — but a migration exists precisely for data written before
    // the current rules, by hand, or by a foreign importer, so the type is not
    // evidence here. Trusting it meant a bare string was iterated character by
    // character and written back as ["f","o"], destroying the original, and
    // then threw and aborted the entire run. Anything that is not an array is
    // reported and left completely untouched: this pass cannot know what the
    // author meant by it, and a migration must never be the thing that
    // destroys the evidence.
    if (!Array.isArray(post.categories)) {
      skipped.push(String(post.slug || post._id));
      continue;
    }

    const before = post.categories as string[];
    const { categories: after, unmatched } = resolveCategorySlugs(before, refs);

    for (const value of unmatched) {
      unmatchedValues.add(value);
      unmatchedPosts.add(String(post._id));
    }

    const identical =
      before.length === after.length && before.every((value, i) => value === after[i]);
    if (identical) {
      // Still counted for the postCount pass: its numbers can be stale for
      // reasons that have nothing to do with this migration (nothing used to
      // recompute them at all).
      for (const slug of after) touched.add(slug);
      continue;
    }

    await posts.updateOne({ _id: post._id }, { $set: { categories: after } });
    changedPosts++;
    changedValues += before.filter((value) => !after.includes(value)).length;
    for (const slug of [...before, ...after]) touched.add(slug);
  }

  if (changedPosts > 0) {
    console.log(
      `  ✓ Normalised categories on ${changedPosts} post(s): ${changedValues} value(s) resolved to a category slug`
    );
  }

  if (skipped.length > 0) {
    console.log(
      `  ⚠ Skipped ${skipped.length} post(s) whose \`categories\` field is not an array — left exactly as they are:`
    );
    console.log(`    ${skipped.join(', ')}`);
    console.log(
      `    Nothing here can be resolved without guessing what the value was meant to be, and`
    );
    console.log(
      `    rewriting it would destroy the only copy. Fix these documents by hand, then run this`
    );
    console.log(`    command again.`);
  }

  if (unmatchedValues.size > 0) {
    const values = Array.from(unmatchedValues).map((value) => `"${value}"`).join(', ');
    console.log(
      `  ⚠ ${unmatchedValues.size} value(s) on ${unmatchedPosts.size} post(s) match no category and were left unchanged:`
    );
    console.log(`    ${values}`);
    console.log(
      `    They are stored as submitted, but will not appear in any category listing or count`
    );
    console.log(
      `    towards postCount. Create the matching categories and run this command again, or fix`
    );
    console.log(`    the posts.`);
  }

  // Recompute against the slugs that exist, not against every value seen: an
  // unmatched value has no category document to update.
  const known = new Set(refs.map((ref) => ref.slug));
  const recount = Array.from(touched).filter((slug) => known.has(slug));

  for (const slug of recount) {
    const count = await posts.countDocuments({ categories: slug, status: 'published' });
    await categories.updateOne({ slug }, { $set: { postCount: count } });
  }

  if (recount.length > 0) {
    console.log(`  ✓ Recomputed postCount for ${recount.length} categor${recount.length === 1 ? 'y' : 'ies'}`);
  }
}

export async function migrate(): Promise<void> {
  console.log('');
  console.log('  Next BlogPanel — Database Migration');
  console.log('');

  // Resolved first, before a single document or index is touched. A value
  // this cannot parse throws here, so a typo'd retention aborts the run
  // cleanly instead of half-applying it — every index the run would have
  // touched is left exactly as it was.
  const retention = resolveAuditRetentionDays();

  const db = await getDb();
  const media = db.collection('nbk_media');

  // 0.7.x → 1.0.0: r2Key became storageKey, and provider records the backend.
  const legacy = await media.countDocuments({ r2Key: { $exists: true } });
  if (legacy > 0) {
    await media.updateMany({ r2Key: { $exists: true } }, [
      { $set: { storageKey: '$r2Key', provider: 'r2' } },
      { $unset: 'r2Key' },
    ]);
    console.log(`  ✓ Migrated ${legacy} media record(s): r2Key → storageKey`);
  }

  // Drop the superseded index if a previous version created it. This must
  // happen after the data migration above and before ensureIndexes() below,
  // so the fresh unique index on storageKey is only ever built once every
  // document already has a storageKey value (see step-order note in the
  // task report).
  await media.dropIndex('r2Key_1').catch(() => {});

  // 1.0.x → 1.1.0: category names stored in post.categories become slugs.
  await migrateCategories();

  // 1.1.x → 1.2.0: API tokens gain a role. Pre-1.2.0 tokens had unrestricted
  // access to every non-master route, so backfilling anything other than
  // 'admin' here would silently strip privileges from every deployment on
  // upgrade — including the content pipeline that is this package's primary
  // API consumer. 'admin' preserves existing behaviour; it does not escalate it.
  const tokens = db.collection('nbk_api_tokens');
  const unroled = await tokens.countDocuments({ role: { $exists: false } });
  if (unroled > 0) {
    await tokens.updateMany({ role: { $exists: false } }, { $set: { role: 'admin' } });
    console.log(`  ✓ Backfilled ${unroled} API token(s) to role 'admin'`);
  }

  // 1.2.x → 1.3.0: IndexNow key, generated once and never rotated by default.
  // Guarded like everything here: a key that exists is somebody's key — the
  // published key file and any search-engine verification depend on it.
  const settingsCol = db.collection('nbk_settings');
  const existingSettings = await settingsCol.findOne({ _id: 'global' } as never);
  if (!existingSettings?.indexNowKey) {
    const { generateIndexNowKey } = await import('../lib/indexnow');
    await settingsCol.updateOne(
      { _id: 'global' } as never,
      { $set: { indexNowKey: generateIndexNowKey() } },
      { upsert: true }
    );
    console.log('  ✓ Generated IndexNow key');
  }

  // 1.2.x → 1.3.0: sessions' own TTL index, on `expiresAt` — every session
  // already carries the moment it expires (`createSession` sets it from
  // `SESSION_TTL_DAYS`), so `expireAfterSeconds: 0` tells Mongo to delete a
  // document the instant its own `expiresAt` is in the past, rather than
  // repeating a fixed window here that could drift from the one actually
  // written. Unlike the audit trail's retention just below, this window is
  // not operator-configurable — there is no environment variable for it, and
  // there is no reason for one: an expired session is never something an
  // operator has a reason to keep around longer. A plain `createIndex()` is
  // therefore enough, with none of the audit index's drop-and-recreate dance:
  // `nbk_sessions` is new in this release, so no deployment has ever had an
  // `expiresAt` index on it to disagree with, and `createIndex()` only throws
  // `IndexOptionsConflict` when redefining `expireAfterSeconds` on an index
  // that already exists — which cannot happen here. Same reasoning as the
  // `nbk_og_cache` TTL index in `ensureIndexes()` (`../lib/db.ts`).
  const sessionsCol = db.collection('nbk_sessions');
  await sessionsCol.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });

  // 1.1.x → 1.2.0: the audit trail's retention window, as a TTL index on
  // `at`. Read from BLOGPANEL_AUDIT_RETENTION_DAYS — the environment, not
  // `next-blogpanel.config.ts`, because this process cannot read that file
  // (see resolveAuditRetentionDays in lib/config.ts). `0` disables expiry
  // entirely for anyone who wants to keep every entry. Resolved at the top of
  // this function; only applied here.
  const retentionDays = retention.days;
  const retentionSource =
    retention.source === 'env'
      ? AUDIT_RETENTION_ENV_VAR
      : `the built-in default — set ${AUDIT_RETENTION_ENV_VAR} to change it`;
  const desiredExpireAfterSeconds = retentionDays > 0 ? retentionDays * 86400 : undefined;

  if (retention.source === 'default') {
    warnIfConfigFileSetsRetention(process.cwd());
  }

  const auditCol = db.collection('nbk_audit');
  const existingAuditIndexes = await auditCol.indexes().catch(() => []);
  const existingTTLIndex = existingAuditIndexes.find((idx) => idx.key?.at === 1);
  const storedExpireAfterSeconds = existingTTLIndex?.expireAfterSeconds;
  const disagreesWithStored =
    existingTTLIndex !== undefined && storedExpireAfterSeconds !== desiredExpireAfterSeconds;

  // A default must never overwrite a window somebody chose.
  //
  // This is the failure the `--retention-days` flag was rejected for, and the
  // environment variable reduces its likelihood without removing it: an
  // operator sets 1825 days and migrates, then a CI step or a container that
  // does not carry the variable runs `migrate` again. That run resolves the
  // 90-day *default*, sees a mismatch against the stored index, and — without
  // this branch — drops and recreates it at 90. MongoDB's TTL monitor then
  // deletes nearly five years of audit history within about a minute.
  // Irreversible, silent, exit code 0.
  //
  // So: a value that came from the environment may narrow, widen or disable
  // the window, because a human wrote it down. A value that came from the
  // built-in default may only ever *create* a missing index. When it disagrees
  // with one that already exists, the stored index stands and the run says so.
  // Same principle as leaving the TTL index out of `ensureIndexes()`: when the
  // choice is between keeping data and deleting it on a guess, keep it.
  const refuseToOverwriteChosenWindow = retention.source === 'default' && disagreesWithStored;

  if (refuseToOverwriteChosenWindow) {
    const storedLabel =
      storedExpireAfterSeconds === undefined
        ? 'forever (the stored index sets no expiry)'
        : Number.isInteger(storedExpireAfterSeconds / 86400)
          ? `${storedExpireAfterSeconds / 86400} day(s)`
          : `${storedExpireAfterSeconds} second(s)`;
    const wouldDelete =
      desiredExpireAfterSeconds !== undefined &&
      (storedExpireAfterSeconds === undefined ||
        desiredExpireAfterSeconds < storedExpireAfterSeconds);

    console.log('  ⚠ Audit TTL index left unchanged — refusing to apply a default nobody set.');
    console.log(`    The index already on nbk_audit keeps entries for ${storedLabel}.`);
    console.log(
      `    ${AUDIT_RETENTION_ENV_VAR} is not set in this environment, so this run resolved the`
    );
    console.log(
      `    built-in ${DEFAULT_AUDIT_RETENTION_DAYS}-day default — a fallback, not an instruction.`
    );
    if (wouldDelete) {
      console.log(
        `    Applying it would have permanently deleted every audit entry older than ${retentionDays}`
      );
      console.log(`    day(s), within about a minute, as soon as MongoDB's TTL monitor ran.`);
    }
    console.log(
      `    Set ${AUDIT_RETENTION_ENV_VAR} explicitly wherever this command runs and try again —`
    );
    console.log(
      `    to the value already stored to keep it, 0 to keep every entry forever, or any other`
    );
    console.log(`    number to change the window deliberately.`);
    console.log(`  ✓ Audit TTL index unchanged (retention stays at ${storedLabel})`);
  } else {
    // A retention that changed since the last `migrate()` run collides with the
    // index it already created: MongoDB refuses to redefine `expireAfterSeconds`
    // on an existing index of the same key pattern via `createIndex`
    // (IndexOptionsConflict) rather than updating it in place, so re-running
    // `migrate` after a legitimate change used to throw here and abort before
    // `ensureIndexes()` ran at all. Drop the stale index first so the create
    // below (or, when retention is now disabled, simply not recreating it)
    // always reflects the current setting. Guarded exactly like the `r2Key_1`
    // drop above: an index that is already gone — a concurrent run, a
    // hand-dropped index — is not a failure.
    if (disagreesWithStored) {
      await auditCol.dropIndex(existingTTLIndex.name ?? 'at_1').catch(() => {});
    }

    // The applied value is always printed, and always names where it came from.
    // An operator has no other way to tell "90 because I asked for 90" apart
    // from "90 because nothing I did was read" — which is precisely how the
    // original bug stayed invisible.
    if (desiredExpireAfterSeconds !== undefined) {
      if (!existingTTLIndex || disagreesWithStored) {
        await auditCol.createIndex({ at: 1 }, { expireAfterSeconds: desiredExpireAfterSeconds });
      }
      console.log(
        `  ✓ Audit TTL index ensured (retention: ${retentionDays} day(s), from ${retentionSource})`
      );
    } else {
      console.log(
        `  ✓ Audit retention disabled (${AUDIT_RETENTION_ENV_VAR}=0) — entries are kept forever` +
          (existingTTLIndex ? '; the existing TTL index was dropped' : '')
      );
    }
  }

  await ensureIndexes();
  console.log('  ✓ Indexes created');
  console.log('');
}

export async function migrateCommand() {
  try {
    await migrate();
    console.log('  Migration complete!');
    console.log('');
    process.exit(0);
  } catch (error) {
    console.error('  ✗ Migration failed:', error);
    process.exit(1);
  }
}
