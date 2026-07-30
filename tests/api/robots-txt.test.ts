import { describe, it, expect, vi, afterEach } from 'vitest';

// vi.fn(actual.<name>) wraps the real implementation as the default, so a
// test that does not touch a given mock still gets normal behaviour; a test
// that needs a failure overrides it explicitly (mockRejectedValueOnce /
// mockImplementation), and afterEach resets both mocks so nothing leaks
// between the two tests below.
vi.mock('../../src/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/db')>();
  return { ...actual, getSettings: vi.fn(actual.getSettings) };
});

vi.mock('../../src/lib/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/config')>();
  return { ...actual, getConfig: vi.fn(actual.getConfig) };
});

import { GET } from '../../src/api/robots-txt';
import { getSettings } from '../../src/lib/db';
import { getConfig } from '../../src/lib/config';

afterEach(() => {
  vi.mocked(getSettings).mockReset();
  vi.mocked(getConfig).mockReset();
});

describe('GET /robots.txt', () => {
  it('degrades to a default policy (200) when settings cannot be read, but config is still readable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(getSettings).mockRejectedValueOnce(new Error('db down'));

    const res = await GET();
    expect(res.status).toBe(200);
    const txt = await res.text();
    expect(txt).toContain('User-agent: *');
    expect(txt).toContain('Disallow:'); // the nested try succeeded — getConfig() still worked

    warn.mockRestore();
  });

  it('is bulletproof: still 200 with a minimal robots.txt when BOTH settings and config access throw', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(getSettings).mockRejectedValueOnce(new Error('db down'));
    // Not *Once: the route calls getConfig() a second time inside its own
    // catch block, and that call must fail too for this to be the regression
    // it is guarding — getConfig() being the very thing that threw into the
    // outer catch in the first place.
    vi.mocked(getConfig).mockImplementation(() => {
      throw new Error('no configuration installed');
    });

    const res = await GET();
    expect(res.status).toBe(200);
    const txt = await res.text();
    expect(txt).toBe('User-agent: *\n');

    warn.mockRestore();
  });
});
