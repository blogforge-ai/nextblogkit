import { getDb, ensureIndexes } from '../lib/db';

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
