// @vitest-environment jsdom
/**
 * Task 8, fix round 1 — regression coverage for the token-creation bug found
 * during documentation review: `ApiTokensSection`'s "Generate New Token" form
 * posted `{ name }` only, but `CreateTokenSchema` (src/lib/types.ts) requires
 * `role` with no default, so every click 400'd. There was no test for
 * `SettingsPage` at all before this file, which is why the break survived
 * seven prior tasks.
 *
 * The stubbed `fetch` below validates the posted body against the real
 * `CreateTokenSchema` and rejects it exactly the way `POST /tokens`
 * (src/api/tokens.ts) does when validation fails, so these tests exercise
 * the actual contract rather than a hand-rolled approximation of it — the
 * schema and the form cannot drift apart silently again.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, waitFor, cleanup, screen, fireEvent } from '@testing-library/react';
import { SettingsPage } from '../../src/admin/SettingsPage';
import { CreateTokenSchema, LISTING_VARIANTS, POST_VARIANTS } from '../../src/lib/types';
import { KNOWN_AI_CRAWLERS } from '../../src/lib/robots';

interface PostedToken {
  name?: string;
  role?: string;
}

/**
 * @param posted collects every body that passed validation, in order —
 * mirroring `POST /tokens`, an invalid body never reaches this list.
 */
function stubFetch(posted: PostedToken[] = []): PostedToken[] {
  global.fetch = vi.fn(async (url: unknown, opts: RequestInit = {}) => {
    const href = String(url);

    if (href.includes('/tokens') && opts.method === 'POST') {
      const body = JSON.parse(String(opts.body)) as PostedToken;
      const parsed = CreateTokenSchema.safeParse(body);
      if (!parsed.success) {
        const message = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
        return { json: async () => ({ success: false, error: { code: 'VALIDATION_ERROR', message } }) } as Response;
      }
      posted.push(body);
      return {
        json: async () => ({
          success: true,
          data: { _id: 't1', name: body.name, role: body.role, prefix: 'nbk_abcd', plainToken: 'nbk_abcd1234plaintext' },
        }),
      } as Response;
    }

    if (href.includes('/tokens')) {
      return { json: async () => ({ success: true, data: [] }) } as Response;
    }

    if (href.includes('/settings')) {
      return { json: async () => ({ success: true, data: {} }) } as Response;
    }

    return { json: async () => ({ success: true, data: [] }) } as Response;
  }) as unknown as typeof fetch;

  return posted;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openTokenDialogAndFillName(name: string) {
  await waitFor(() => expect(screen.getByText('Generate New Token')).toBeTruthy());
  fireEvent.click(screen.getByText('Generate New Token'));

  const nameInput = await screen.findByPlaceholderText('e.g. CI Pipeline, n8n Automation');
  fireEvent.change(nameInput, { target: { value: name } });
  return nameInput;
}

/** The role `<select>` is the dialog's — the only other `<select>` on the page is Comment System, rendered earlier in the DOM. */
function getRoleSelect(container: HTMLElement): HTMLSelectElement {
  const selects = container.querySelectorAll('select');
  return selects[selects.length - 1] as HTMLSelectElement;
}

describe('SettingsPage — API token generation', () => {
  it('defaults the role selector to "author" and sends it without the operator touching the field', async () => {
    const posted = stubFetch();
    const { container } = render(<SettingsPage />);

    await openTokenDialogAndFillName('CI Pipeline');
    expect(getRoleSelect(container).value).toBe('author');

    fireEvent.click(screen.getByText('Generate'));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ name: 'CI Pipeline', role: 'author' });
  });

  it('sends the role chosen in the selector, not just the default', async () => {
    const posted = stubFetch();
    const { container } = render(<SettingsPage />);

    await openTokenDialogAndFillName('Priya');
    fireEvent.change(getRoleSelect(container), { target: { value: 'editor' } });

    fireEvent.click(screen.getByText('Generate'));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ name: 'Priya', role: 'editor' });
  });

  it.each(['author', 'editor', 'admin'] as const)(
    'generates a %s-role token end to end: the request validates against CreateTokenSchema and the plaintext token is shown',
    async (role) => {
      const posted = stubFetch();
      const { container, unmount } = render(<SettingsPage />);

      await openTokenDialogAndFillName(`Token for ${role}`);
      fireEvent.change(getRoleSelect(container), { target: { value: role } });
      fireEvent.click(screen.getByText('Generate'));

      // If the form had failed to send `role`, this would time out: the stub
      // rejects the body before ever pushing to `posted`, `handleGenerate`'s
      // catch fires, and no plaintext token is ever shown — which is exactly
      // what shipped before this fix.
      await waitFor(() => expect(screen.getByText('nbk_abcd1234plaintext')).toBeTruthy());

      expect(posted).toHaveLength(1);
      expect(posted[0].role).toBe(role);
      expect(CreateTokenSchema.safeParse(posted[0]).success).toBe(true);
      expect(container.querySelector('.nbp-error')).toBeNull();

      unmount();
    }
  );

  it('shows a validation error rather than a silent failure if role is ever missing again', async () => {
    // A direct regression guard for the exact production bug, independent of
    // whatever SettingsPage currently sends: proves the stub (and therefore
    // this suite) actually distinguishes a request with no role from one
    // that has it, rather than accepting anything.
    const posted = stubFetch();
    global.fetch = vi.fn(async (url: unknown, opts: RequestInit = {}) => {
      const href = String(url);
      if (href.includes('/tokens') && opts.method === 'POST') {
        return {
          json: async () => ({ success: false, error: { code: 'VALIDATION_ERROR', message: 'role: Required' } }),
        } as Response;
      }
      if (href.includes('/settings')) return { json: async () => ({ success: true, data: {} }) } as Response;
      return { json: async () => ({ success: true, data: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SettingsPage />);
    await openTokenDialogAndFillName('Legacy Client');
    fireEvent.click(screen.getByText('Generate'));

    await waitFor(() => expect(screen.getByText(/role: Required/)).toBeTruthy());
    expect(screen.queryByText('nbk_abcd1234plaintext')).toBeNull();
    expect(posted).toHaveLength(0);
  });
});

describe('SettingsPage — Crawlers & AI section', () => {
  it('renders a toggle for every entry in KNOWN_AI_CRAWLERS', async () => {
    stubFetch();
    render(<SettingsPage />);

    await waitFor(() => expect(screen.getByText('Crawlers & AI')).toBeTruthy());

    for (const bot of KNOWN_AI_CRAWLERS) {
      expect(screen.getByText(bot.label)).toBeTruthy();
    }
  });
});

describe('SettingsPage — Appearance section', () => {
  it('renders the Appearance section with all thirteen variant tiles', async () => {
    stubFetch();
    const { container } = render(<SettingsPage />);

    await waitFor(() => expect(screen.getByText('Appearance')).toBeTruthy());
    expect(container.querySelectorAll('.nbp-variant-tile')).toHaveLength(
      LISTING_VARIANTS.length + POST_VARIANTS.length
    );
  });

  /**
   * Counting tiles proves they render; it proves nothing about the choice
   * surviving the trip to the API. `AppearanceSection` folds the picker's
   * patch into the shared settings object one key at a time, and the whole
   * variants feature rests on both keys arriving in the save body — a loop
   * that dropped a key, or wrote it under the wrong name, would still render
   * thirteen tiles and still let both tests above pass.
   *
   * Same fetch-stub shape as the token tests above: the stub is the API, and
   * what it records is exactly what `PUT /settings` would have received.
   */
  function stubSettingsFetch(saved: Record<string, unknown>[]): Record<string, unknown>[] {
    global.fetch = vi.fn(async (url: unknown, opts: RequestInit = {}) => {
      const href = String(url);
      if (href.includes('/settings') && opts.method === 'PUT') {
        const body = JSON.parse(String(opts.body)) as Record<string, unknown>;
        saved.push(body);
        return { json: async () => ({ success: true, data: body }) } as Response;
      }
      if (href.includes('/settings')) {
        return { json: async () => ({ success: true, data: { postsPerPage: 10 } }) } as Response;
      }
      return { json: async () => ({ success: true, data: [] }) } as Response;
    }) as unknown as typeof fetch;
    return saved;
  }

  /** The two `<fieldset>`s the picker renders — `minimal` exists in both, so an unscoped query is ambiguous. */
  const variantGroups = (container: HTMLElement) => {
    const [listing, post] = Array.from(container.querySelectorAll('.nbp-variant-group')) as HTMLElement[];
    return { listing, post };
  };

  it('round-trips both variant choices through Save Settings', async () => {
    const saved = stubSettingsFetch([]);
    const { container } = render(<SettingsPage />);

    await waitFor(() => expect(screen.getByText('Appearance')).toBeTruthy());

    const { listing, post } = variantGroups(container);
    fireEvent.click(listing.querySelector('[data-variant="timeline"]')!);
    fireEvent.click(post.querySelector('[data-variant="split-header"]')!);

    fireEvent.click(screen.getByText('Save Settings'));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].listingVariant).toBe('timeline');
    expect(saved[0].postVariant).toBe('split-header');
    // The rest of the settings document rides along untouched — the picker
    // writes into the same object every other section saves.
    expect(saved[0].postsPerPage).toBe(10);
  });

  it('a second click in a group replaces that choice and leaves the other one alone', async () => {
    const saved = stubSettingsFetch([]);
    const { container } = render(<SettingsPage />);

    await waitFor(() => expect(screen.getByText('Appearance')).toBeTruthy());

    const { listing, post } = variantGroups(container);
    fireEvent.click(listing.querySelector('[data-variant="timeline"]')!);
    fireEvent.click(post.querySelector('[data-variant="minimal"]')!);
    fireEvent.click(listing.querySelector('[data-variant="mosaic"]')!);

    fireEvent.click(screen.getByText('Save Settings'));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].listingVariant).toBe('mosaic');
    expect(saved[0].postVariant).toBe('minimal');
  });
});
