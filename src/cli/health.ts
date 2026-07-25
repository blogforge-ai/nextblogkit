/**
 * Levenshtein distance between two strings.
 *
 * Used for exactly one decision: telling a *misspelling* of a provider name
 * that exists apart from a *deliberate* custom name that this CLI simply
 * cannot see. Nothing else should depend on it.
 */
function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);

  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, substitution);
    }
    previous = current;
  }

  return previous[b.length];
}

/**
 * Whether `name` reads as a misspelling of `candidate`.
 *
 * The threshold is length-aware because a flat "distance <= 2" is wrong for
 * short names: 'r2' and 's3' are two edits apart, so a perfectly good custom
 * provider called `s3` would be reported as a typo of the built-in `r2`.
 * Names of four characters or fewer therefore only tolerate a single edit.
 *
 * A difference of case alone always counts — environment variable values are
 * compared case-sensitively, so `R2` genuinely does not resolve, and "did you
 * mean 'r2'?" is exactly the right thing to say.
 */
function looksLikeTypoOf(name: string, candidate: string): boolean {
  if (name === candidate) return false;

  const lowerName = name.toLowerCase();
  const lowerCandidate = candidate.toLowerCase();
  if (lowerName === lowerCandidate) return true;

  const threshold = Math.max(name.length, candidate.length) <= 4 ? 1 : 2;
  return editDistance(lowerName, lowerCandidate) <= threshold;
}

type ProviderVerdict =
  /** Almost certainly a misspelling of a name that really exists. */
  | { kind: 'typo'; suggestion: string }
  /**
   * A name this CLI cannot resolve but has no reason to doubt: either the
   * database shows objects already stored under it, or there is nothing that
   * it plausibly misspells.
   */
  | { kind: 'custom'; storedCount: number };

/**
 * Decides whether an unresolvable provider name is a configuration mistake or
 * an expected consequence of running outside the Next.js server.
 *
 * The distinction matters because it drives the exit code, and the exit code
 * is what deploy gates and CI steps branch on. Getting it wrong in one
 * direction fails every run of a healthy install forever; in the other, it
 * hides a real typo.
 *
 * The signal is the database. A custom provider is registered by application
 * code that only the Next.js server loads, so this CLI can never resolve one
 * by construction — but it *can* see what the server already wrote. Any
 * `nbk_media` document recording the name is proof that the provider was
 * registered and working when that upload happened, which settles it.
 *
 * With no such evidence, the fallback is a spelling check against every name
 * that does exist (the built-ins plus every provider named by a stored
 * document). That catches the realistic typos — a misspelt built-in, or a
 * misspelt custom provider that has uploaded before — while leaving a genuinely
 * new custom provider that has not yet stored anything treated as legitimate.
 * That last case is deliberately resolved in favour of not failing: a brand-new
 * custom provider is a healthy install, and the server itself still refuses
 * loudly on the first upload if the name really is wrong.
 */
async function classifyUnresolvedProvider(name: string): Promise<ProviderVerdict> {
  const { BUILT_IN_PROVIDER_NAMES } = await import('../lib/storage');
  const known: string[] = [...BUILT_IN_PROVIDER_NAMES];

  try {
    const { getCollection } = await import('../lib/db');
    const col = await getCollection('nbk_media');
    const stored = (await col.distinct('provider')).filter(
      (value): value is string => typeof value === 'string' && value.length > 0
    );

    if (stored.includes(name)) {
      return { kind: 'custom', storedCount: await col.countDocuments({ provider: name }) };
    }

    known.push(...stored);
  } catch {
    // The database is unreachable — already reported by the MongoDB check
    // above, and this is downstream of that one failure. Without it there is
    // no evidence to weigh, so do not manufacture a second failure from the
    // same root cause.
    return { kind: 'custom', storedCount: 0 };
  }

  for (const candidate of known) {
    if (looksLikeTypoOf(name, candidate)) return { kind: 'typo', suggestion: candidate };
  }

  return { kind: 'custom', storedCount: 0 };
}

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
    // Custom providers report their own name — there is no friendly label to
    // look up for a backend this package has never heard of, and printing
    // "GridFS" for one would be worse than printing nothing.
    const labels: Record<string, string> = { r2: 'Cloudflare R2', gridfs: 'GridFS' };
    console.log(`  ✓ Storage (${labels[storage.name] || storage.name}): Connected`);
  } catch (err: any) {
    if (err?.name === 'StorageProviderNotRegisteredError') {
      const verdict = await classifyUnresolvedProvider(err.providerName);

      if (verdict.kind === 'typo') {
        console.log(
          `  ✗ Storage: BLOGPANEL_STORAGE is set to '${err.providerName}', which resolves to nothing.`
        );
        console.log(`    Did you mean '${verdict.suggestion}'?`);
        console.log(
          `    Storage backend names are case-sensitive and must match exactly. Uploads will fail`
        );
        console.log(`    with STORAGE_PROVIDER_NOT_REGISTERED until this is corrected.`);
        allPassed = false;
      } else {
        // A custom backend is registered by application code that only the
        // Next.js server loads. This CLI is a separate process and never
        // imports the app's setup module, so being unable to resolve one here
        // says nothing about whether the running server can — and failing the
        // exit code on it would break the deploy gates and CI steps that are
        // the whole reason this command reports one.
        console.log(
          `  ⚠ Storage ('${err.providerName}'): not verified — custom providers cannot be resolved from the CLI.`
        );
        if (verdict.storedCount > 0) {
          console.log(
            `    ${verdict.storedCount} media document(s) are already stored under this name, so your`
          );
          console.log(`    app has registered it successfully.`);
        }
        console.log(
          `    This CLI does not load your app's next-blogpanel.setup module, where`
        );
        console.log(
          `    registerStorageProvider() is called, so this is expected. Check the running server.`
        );
        console.log(`    The exit code is not affected by this warning.`);
      }
    } else {
      console.log(`  ✗ Storage: ${err.message}`);
      allPassed = false;
    }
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
