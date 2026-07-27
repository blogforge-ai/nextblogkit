/**
 * The one suite that runs the *shipped binary*, not the `migrate()` function.
 *
 * This gap is the root cause of the retention bug, not a detail of it.
 * `tests/cli/migrate.test.ts` drives `migrate()` in-process, and for the whole
 * of 1.2.0's development that was enough to make `audit.retentionDays` look
 * like it worked: the test called `setConfig(...)` itself, so `getConfig()`
 * inside `migrate()` saw a configured value. The real binary never calls
 * `setConfig` — no CLI command does, and the generated setup module that
 * installs the config in the Next.js server is a different process entirely —
 * so every real `npx next-blogpanel migrate` silently applied the 90-day
 * default no matter what the operator had configured. An operator who set
 * `0` to keep the audit trail forever got a 90-day TTL and lost it.
 *
 * So this file builds `src/cli/index.ts` exactly as `tsup` builds the
 * published `dist/cli/index.cjs`, spawns it as a separate `node` process with
 * a real environment and a real working directory, and asserts against the
 * indexes that process actually created. Nothing here can be satisfied by an
 * in-process `setConfig`.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, resolve, dirname } from 'node:path';
import type { IndexDescription } from 'mongodb';
import { getDb } from '../../src/lib/db';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');

/**
 * Built under node_modules/ so the bundle's `require('mongodb')` resolves the
 * same copy the repo uses — Node walks up from the *file*, not the cwd — and
 * so nothing lands in the working tree.
 */
const BUILD_DIR = join(REPO_ROOT, 'node_modules/.cache/next-blogpanel-cli-e2e');
const CLI_ENTRY = join(BUILD_DIR, 'index.cjs');

const scratchDirs: string[] = [];

/** A working directory the CLI can read `.env.local` / a config file from. */
function scratchCwd(): string {
  const dir = mkdtempSync(join(tmpdir(), 'blogpanel-cli-'));
  scratchDirs.push(dir);
  return dir;
}

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
  output: string;
}

/**
 * Runs a child process and collects its output.
 *
 * Asynchronous on purpose, and `spawnSync` must not be substituted here. The
 * in-memory mongod these tests run against is a child of *this* process, and
 * mongodb-memory-server drains its stdout on this process's event loop.
 * `spawnSync` blocks that loop, so mongod's stdout pipe fills (it logs every
 * index it builds), mongod blocks writing to it, the CLI's next command never
 * gets a reply, and the whole thing deadlocks — reproducibly, a few index
 * creations into `ensureIndexes()`. `spawn` keeps the loop turning: the same
 * run takes ~200ms.
 */
function runProcess(
  args: string[],
  options: { env?: Record<string, string | undefined>; cwd?: string } = {}
): Promise<CliResult> {
  return new Promise((resolveResult, rejectResult) => {
    const child = spawn(process.execPath, args, {
      cwd: options.cwd ?? scratchCwd(),
      // Built from a whitelist rather than inherited wholesale, so a stray
      // BLOGPANEL_* variable in the developer's shell cannot decide a result.
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        BLOGPANEL_MONGODB_URI: process.env.BLOGPANEL_MONGODB_URI,
        BLOGPANEL_MONGODB_DB: process.env.BLOGPANEL_MONGODB_DB,
        BLOGPANEL_API_KEY: process.env.BLOGPANEL_API_KEY,
        ...options.env,
      } as NodeJS.ProcessEnv,
    });

    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf-8');
    child.stderr.setEncoding('utf-8');
    child.stdout.on('data', (chunk: string) => (stdout += chunk));
    child.stderr.on('data', (chunk: string) => (stderr += chunk));
    child.on('error', rejectResult);
    child.on('close', (status) =>
      resolveResult({ status, stdout, stderr, output: `${stdout}${stderr}` })
    );
  });
}

/** Runs the built binary. */
function runCli(
  args: string[],
  options: { env?: Record<string, string | undefined>; cwd?: string } = {}
): Promise<CliResult> {
  return runProcess([CLI_ENTRY, ...args], options);
}

async function auditIndexes(): Promise<IndexDescription[]> {
  const db = await getDb();
  return (await db.collection('nbk_audit').indexes().catch(() => [])) as IndexDescription[];
}

async function ttlIndex(): Promise<IndexDescription | undefined> {
  return (await auditIndexes()).find((idx) => idx.key?.at === 1);
}

beforeAll(async () => {
  const require_ = createRequire(import.meta.url);
  const tsupPkgPath = require_.resolve('tsup/package.json');
  const tsupBin = join(dirname(tsupPkgPath), require_(tsupPkgPath).bin.tsup);

  // `--no-config` skips tsup.config.ts (which builds all three entry groups,
  // including the React bundles) and bundles this one entry the same way the
  // published binary is bundled: cjs, node platform, dependencies external.
  const build = await runProcess(
    [tsupBin, 'src/cli/index.ts', '--format', 'cjs', '--out-dir', BUILD_DIR, '--no-config', '--silent'],
    { cwd: REPO_ROOT, env: { PATH: process.env.PATH } }
  );
  if (build.status !== 0) {
    throw new Error(`Failed to build the CLI under test (exit ${build.status}):\n${build.output}`);
  }
}, 180_000);

afterAll(() => {
  rmSync(BUILD_DIR, { recursive: true, force: true });
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  const db = await getDb();
  await db.collection('nbk_audit').dropIndexes().catch(() => {});
});

describe('the built CLI runs at all', () => {
  it('reports its version, so a failure below is about migrate and not the bundle', async () => {
    const result = await runCli(['--version']);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('1.2.0');
  });
});

describe('npx next-blogpanel migrate — audit retention', () => {
  it('applies BLOGPANEL_AUDIT_RETENTION_DAYS', async () => {
    const result = await runCli(['migrate'], { env: { BLOGPANEL_AUDIT_RETENTION_DAYS: '365' } });

    expect(result.status, result.output).toBe(0);
    const idx = await ttlIndex();
    expect(idx).toBeDefined();
    expect(idx!.expireAfterSeconds).toBe(365 * 86400);
    expect(result.output).toContain('365');
    expect(result.output).toContain('BLOGPANEL_AUDIT_RETENTION_DAYS');
  });

  it('reads it from .env.local in the working directory, like every other setting', async () => {
    // How most operators will actually set it: the CLI already loads
    // .env.local/.env with Next.js precedence, and this proves retention
    // rides the same path as BLOGPANEL_MONGODB_URI.
    const cwd = scratchCwd();
    writeFileSync(join(cwd, '.env.local'), 'BLOGPANEL_AUDIT_RETENTION_DAYS=14\n');

    const result = await runCli(['migrate'], { cwd });

    expect(result.status, result.output).toBe(0);
    const idx = await ttlIndex();
    expect(idx!.expireAfterSeconds).toBe(14 * 86400);
  });

  it('keeps the audit trail forever when it is 0 — and says so', async () => {
    // The failure the whole finding is about: an operator asks to keep every
    // entry, and ninety days later the trail is gone.
    const result = await runCli(['migrate'], { env: { BLOGPANEL_AUDIT_RETENTION_DAYS: '0' } });

    expect(result.status, result.output).toBe(0);
    expect(await ttlIndex()).toBeUndefined();
    expect(result.output).toMatch(/retention disabled|kept forever/i);
  });

  it('drops an existing TTL index when retention is switched off', async () => {
    expect((await runCli(['migrate'], { env: { BLOGPANEL_AUDIT_RETENTION_DAYS: '365' } })).status).toBe(0);
    expect((await ttlIndex())!.expireAfterSeconds).toBe(365 * 86400);

    const result = await runCli(['migrate'], { env: { BLOGPANEL_AUDIT_RETENTION_DAYS: '0' } });

    expect(result.status, result.output).toBe(0);
    expect(await ttlIndex()).toBeUndefined();
  });

  it('self-heals a changed value across two real runs', async () => {
    // The TTL self-heal branch existed but was unreachable from the binary:
    // the observed value could never differ from the default, because the
    // default was the only value the binary could ever compute.
    expect((await runCli(['migrate'], { env: { BLOGPANEL_AUDIT_RETENTION_DAYS: '365' } })).status).toBe(0);

    const result = await runCli(['migrate'], { env: { BLOGPANEL_AUDIT_RETENTION_DAYS: '30' } });

    expect(result.status, result.output).toBe(0);
    const indexes = await auditIndexes();
    const onAt = indexes.filter((idx) => idx.key?.at === 1);
    expect(onAt).toHaveLength(1);
    expect(onAt[0].expireAfterSeconds).toBe(30 * 86400);
  });

  it('falls back to 90 days when nothing is set, and names the variable that would change it', async () => {
    const result = await runCli(['migrate']);

    expect(result.status, result.output).toBe(0);
    const idx = await ttlIndex();
    expect(idx!.expireAfterSeconds).toBe(90 * 86400);
    expect(result.output).toContain('90');
    expect(result.output).toContain('BLOGPANEL_AUDIT_RETENTION_DAYS');
  });

  it('refuses a value it cannot parse instead of quietly applying 90 days', async () => {
    expect((await runCli(['migrate'], { env: { BLOGPANEL_AUDIT_RETENTION_DAYS: '365' } })).status).toBe(0);

    const result = await runCli(['migrate'], { env: { BLOGPANEL_AUDIT_RETENTION_DAYS: 'ninety' } });

    expect(result.status).toBe(1);
    expect(result.output).toContain('BLOGPANEL_AUDIT_RETENTION_DAYS');
    expect(result.output).toContain('ninety');
    // And it must not have touched the index that was already correct.
    expect((await ttlIndex())!.expireAfterSeconds).toBe(365 * 86400);
  });

  it('refuses a negative value', async () => {
    const result = await runCli(['migrate'], { env: { BLOGPANEL_AUDIT_RETENTION_DAYS: '-1' } });
    expect(result.status).toBe(1);
    expect(result.output).toContain('BLOGPANEL_AUDIT_RETENTION_DAYS');
  });

  it('treats an empty assignment as unset rather than as 0', async () => {
    // `BLOGPANEL_AUDIT_RETENTION_DAYS=` reads as "not configured" in every
    // .env file; turning expiry off because of a blank line would be the
    // same silent data decision, in the other direction.
    const result = await runCli(['migrate'], { env: { BLOGPANEL_AUDIT_RETENTION_DAYS: '' } });

    expect(result.status, result.output).toBe(0);
    expect((await ttlIndex())!.expireAfterSeconds).toBe(90 * 86400);
  });
});

describe('npx next-blogpanel migrate — the config-file trap', () => {
  it('warns when next-blogpanel.config.ts sets retentionDays, which the CLI cannot read', async () => {
    const cwd = scratchCwd();
    writeFileSync(
      join(cwd, 'next-blogpanel.config.ts'),
      `import { defineConfig } from 'next-blogpanel';\n\nexport default defineConfig({\n  basePath: '/blog',\n  audit: { retentionDays: 0 },\n});\n`
    );

    const result = await runCli(['migrate'], { cwd });

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('next-blogpanel.config.ts');
    expect(result.output).toContain('BLOGPANEL_AUDIT_RETENTION_DAYS');
    // Still applies the default — the warning is the fix for the silence,
    // not a claim that the file was honoured.
    expect((await ttlIndex())!.expireAfterSeconds).toBe(90 * 86400);
  });

  it('does not warn once the environment variable is set', async () => {
    const cwd = scratchCwd();
    writeFileSync(
      join(cwd, 'next-blogpanel.config.ts'),
      `export default { audit: { retentionDays: 30 } };\n`
    );

    const result = await runCli(['migrate'], {
      cwd,
      env: { BLOGPANEL_AUDIT_RETENTION_DAYS: '30' },
    });

    expect(result.status, result.output).toBe(0);
    expect(result.output).not.toContain('cannot read');
    expect((await ttlIndex())!.expireAfterSeconds).toBe(30 * 86400);
  });

  it('does not warn about a config file that says nothing about retention', async () => {
    const cwd = scratchCwd();
    writeFileSync(
      join(cwd, 'next-blogpanel.config.ts'),
      `export default { basePath: '/blog' };\n`
    );

    const result = await runCli(['migrate'], { cwd });

    expect(result.status, result.output).toBe(0);
    expect(result.output).not.toContain('cannot read');
  });
});
