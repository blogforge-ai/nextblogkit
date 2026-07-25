import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { health } from '../../src/cli/health';
import { resetEnvCache } from '../../src/lib/config';
import { registerStorageProvider, resetStorageProviders } from '../../src/lib/storage';
import type { StorageProvider, MediaUploadResult, StorageObject } from '../../src/lib/storage';
import { getCollection } from '../../src/lib/db';

/**
 * Runs health() with process.exit and console.log captured.
 *
 * The exit code is the assertion that matters most here: it is what deploy
 * gates and CI steps branch on, and the bug this suite pins is a healthy
 * install exiting 1 forever.
 */
async function runHealth(): Promise<{ code: number | undefined; output: string }> {
  const lines: string[] = [];
  let code: number | undefined;

  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  });
  const exitSpy = vi
    .spyOn(process, 'exit')
    .mockImplementation(((value?: number) => {
      code = value;
      return undefined as never;
    }) as never);

  try {
    await health();
  } finally {
    logSpy.mockRestore();
    exitSpy.mockRestore();
  }

  return { code, output: lines.join('\n') };
}

class MemoryStorageProvider implements StorageProvider {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  async upload(file: Buffer, filename: string, contentType: string): Promise<MediaUploadResult> {
    return { key: `media/2026/07/x-${filename}`, url: `https://x/${filename}`, size: file.length, contentType };
  }
  async delete(): Promise<void> {}
  async list(): Promise<StorageObject[]> {
    return [];
  }
}

async function seedMediaProvider(provider: string): Promise<void> {
  const col = await getCollection('nbk_media');
  await col.insertOne({
    filename: `${provider}-probe.webp`,
    originalName: 'probe.jpg',
    mimeType: 'image/webp',
    size: 10,
    storageKey: `media/2026/07/${provider}-probe.webp`,
    provider,
    url: `https://cdn.example.test/media/2026/07/${provider}-probe.webp`,
    createdAt: new Date(),
  });
}

async function clearSeededMedia(): Promise<void> {
  const col = await getCollection('nbk_media');
  await col.deleteMany({ originalName: 'probe.jpg' });
}

describe('next-blogpanel health — storage check', () => {
  beforeEach(() => {
    delete process.env.BLOGPANEL_STORAGE;
    resetEnvCache();
    resetStorageProviders();
  });

  afterEach(async () => {
    delete process.env.BLOGPANEL_STORAGE;
    resetEnvCache();
    resetStorageProviders();
    await clearSeededMedia();
  });

  it('exits 0 on the zero-config GridFS default', async () => {
    const { code, output } = await runHealth();

    expect(output).toContain('✓ Storage (GridFS): Connected');
    expect(output).toContain('All checks passed!');
    expect(code).toBe(0);
  });

  it('exits 0 for a custom provider the app has already stored objects under', async () => {
    // The regression this whole fix is about: a correct install running a
    // custom backend used to print ✗ and exit 1 on every single run, which
    // breaks any deploy gate or CI step branching on the exit code. The CLI
    // cannot resolve a custom provider by construction — registration lives in
    // app code only the Next.js server loads — so this must not be a failure.
    await seedMediaProvider('my-backend');
    process.env.BLOGPANEL_STORAGE = 'my-backend';
    resetEnvCache();

    const { code, output } = await runHealth();

    expect(output).toContain("⚠ Storage ('my-backend')");
    expect(output).toContain('1 media document(s) are already stored under this name');
    expect(output).toContain('The exit code is not affected by this warning.');
    expect(output).not.toContain('✗ Storage');
    expect(output).toContain('All checks passed!');
    expect(code).toBe(0);
  });

  it('exits 0 for a newly configured custom provider that has stored nothing yet', async () => {
    // No database evidence and nothing it plausibly misspells. Resolved in
    // favour of not failing: a brand-new custom provider is a healthy install,
    // and the server still refuses the first upload loudly if the name is
    // genuinely wrong.
    process.env.BLOGPANEL_STORAGE = 'vercel-blob';
    resetEnvCache();

    const { code, output } = await runHealth();

    expect(output).toContain("⚠ Storage ('vercel-blob')");
    expect(output).not.toContain('media document(s) are already stored');
    expect(code).toBe(0);
  });

  it('exits 1 on a misspelt built-in, and names the likely intent', async () => {
    // The other half of the tension: suppressing the warning unconditionally
    // would hide a real typo. 'grifds' is two edits from 'gridfs'.
    process.env.BLOGPANEL_STORAGE = 'grifds';
    resetEnvCache();

    const { code, output } = await runHealth();

    expect(output).toContain("✗ Storage: BLOGPANEL_STORAGE is set to 'grifds'");
    expect(output).toContain("Did you mean 'gridfs'?");
    // The misleading "this is expected, check the server" note must not fire
    // here — it would point the user away from the actual problem.
    expect(output).not.toContain('Check the running server');
    expect(output).toContain('Some checks failed');
    expect(code).toBe(1);
  });

  it('exits 1 on a misspelt custom provider that the database knows the real name of', async () => {
    await seedMediaProvider('my-backend');
    process.env.BLOGPANEL_STORAGE = 'my-backned';
    resetEnvCache();

    const { code, output } = await runHealth();

    expect(output).toContain("Did you mean 'my-backend'?");
    expect(code).toBe(1);
  });

  it('exits 1 on a case-only mismatch of a built-in', async () => {
    // Env values are compared case-sensitively, so 'R2' genuinely resolves to
    // nothing — and is unambiguously a mistake rather than a custom backend.
    process.env.BLOGPANEL_STORAGE = 'R2';
    resetEnvCache();

    const { code, output } = await runHealth();

    expect(output).toContain("Did you mean 'r2'?");
    expect(code).toBe(1);
  });

  it('does not mistake a short custom name for a typo of a short built-in', async () => {
    // 's3' is two edits from 'r2'. A flat distance<=2 threshold would report a
    // perfectly good custom provider as a misspelt built-in.
    registerStorageProvider(new MemoryStorageProvider('s3'));
    process.env.BLOGPANEL_STORAGE = 's3';
    resetEnvCache();

    // Registered here, so it resolves outright — the CLI reports it by name.
    const { code, output } = await runHealth();
    expect(output).toContain('✓ Storage (s3): Connected');
    expect(code).toBe(0);

    // And unregistered, it is still not called a typo of 'r2'.
    resetStorageProviders();
    const second = await runHealth();
    expect(second.output).toContain("⚠ Storage ('s3')");
    expect(second.output).not.toContain('Did you mean');
    expect(second.code).toBe(0);
  });
});
