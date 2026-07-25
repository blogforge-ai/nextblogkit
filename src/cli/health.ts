export async function health() {
  console.log('');
  console.log('  Next BlogPanel — Health Check');
  console.log('');

  let allPassed = true;

  // Check MongoDB
  try {
    const { getDb } = await import('../lib/db');
    const db = await getDb();
    await db.command({ ping: 1 });
    console.log('  ✓ MongoDB: Connected');
  } catch (err: any) {
    console.log(`  ✗ MongoDB: ${err.message}`);
    allPassed = false;
  }

  // Check storage — whichever backend is actually active. GridFS (backed by
  // the MongoDB connection checked above) is the zero-config default; R2 is
  // only used once every BLOGPANEL_R2_* variable is set, or when
  // BLOGPANEL_STORAGE forces it. getStorageProvider() encodes that same
  // selection logic used at upload time, so this reports on the provider
  // real uploads will actually go through, not a hardcoded assumption of R2.
  try {
    const { getStorageProvider } = await import('../lib/storage');
    const storage = getStorageProvider();
    await storage.list('media/');
    const label = storage.name === 'r2' ? 'Cloudflare R2' : 'GridFS';
    console.log(`  ✓ Storage (${label}): Connected`);
  } catch (err: any) {
    console.log(`  ✗ Storage: ${err.message}`);
    allPassed = false;
  }

  // Check env vars
  try {
    const { getEnvConfig } = await import('../lib/config');
    getEnvConfig();
    console.log('  ✓ Environment: Required variables set');
  } catch (err: any) {
    console.log(`  ✗ Environment: ${err.message}`);
    allPassed = false;
  }

  console.log('');
  if (allPassed) {
    console.log('  All checks passed!');
  } else {
    console.log('  Some checks failed. Please review your configuration.');
  }
  console.log('');
  process.exit(allPassed ? 0 : 1);
}
