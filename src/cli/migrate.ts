import { getDb, ensureIndexes } from '../lib/db';
import { resolveCategorySlugs, type CategoryRef } from '../lib/categories';
import { getConfig } from '../lib/config';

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

  // 1.1.x → 1.2.0: the audit trail's retention window, as a TTL index on
  // `at`. `getConfig()` never throws — it falls back to its own baked-in
  // defaults when nothing has installed a configuration in this process
  // (the generated setup module only reaches the server once it is
  // imported) — but the `?? 90` here is the actual guarantee: an audit log
  // that silently stopped being written because of a config gap would be
  // worse than one running with the wrong retention window. `0` disables
  // expiry entirely for anyone who wants to keep every entry.
  const retentionDays = getConfig().audit?.retentionDays ?? 90;
  const desiredExpireAfterSeconds = retentionDays > 0 ? retentionDays * 86400 : undefined;

  const auditCol = db.collection('nbk_audit');
  const existingAuditIndexes = await auditCol.indexes().catch(() => []);
  const existingTTLIndex = existingAuditIndexes.find((idx) => idx.key?.at === 1);

  // A `retentionDays` that changed since the last `migrate()` run collides
  // with the index it already created: MongoDB refuses to redefine
  // `expireAfterSeconds` on an existing index of the same key pattern via
  // `createIndex` (IndexOptionsConflict) rather than updating it in place, so
  // re-running `migrate` after a legitimate config change used to throw here
  // and abort before `ensureIndexes()` ran at all. Drop the stale index first
  // so the create below (or, when retention is now disabled, simply not
  // recreating it) always reflects the current config. Guarded exactly like
  // the `r2Key_1` drop above: an index that is already gone — a concurrent
  // run, a hand-dropped index — is not a failure.
  if (existingTTLIndex && existingTTLIndex.expireAfterSeconds !== desiredExpireAfterSeconds) {
    await auditCol.dropIndex(existingTTLIndex.name ?? 'at_1').catch(() => {});
  }

  if (desiredExpireAfterSeconds !== undefined) {
    if (!existingTTLIndex || existingTTLIndex.expireAfterSeconds !== desiredExpireAfterSeconds) {
      await auditCol.createIndex({ at: 1 }, { expireAfterSeconds: desiredExpireAfterSeconds });
    }
    console.log(`  ✓ Audit TTL index ensured (retention: ${retentionDays} day(s))`);
  } else if (existingTTLIndex) {
    console.log('  ✓ Audit TTL index removed (retention disabled)');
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
