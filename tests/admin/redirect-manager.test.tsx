// @vitest-environment jsdom
/**
 * Task 12 — `RedirectManager`, the admin surface over `src/api/redirects.ts`
 * (Task 5). Modeled on `AuditLog.tsx`'s fetch-on-mount table plus
 * `ApiTokensSection`'s create-form / error-surface flow (SettingsPage.tsx).
 *
 * `GET /redirects` is public and minimal (`{ from, to, statusCode }`) for the
 * edge middleware, but returns the full `{ success, data }` record — `_id`,
 * `source`, `createdBy`, `createdAt` — once authenticated (see the
 * authenticated branch added to `src/api/redirects.ts`'s `GET`). This
 * component always calls through `useAdminApi`, which always sends a Bearer
 * key, so the stub below mirrors that authenticated shape rather than the
 * public manifest.
 */
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
import { RedirectManager } from '../../src/admin/RedirectManager';

const rows = [
  { _id: '1', from: '/blog/old', to: '/blog/new', statusCode: 301, source: 'slug-change', createdBy: 'Priya', createdAt: new Date().toISOString() },
  { _id: '2', from: '/pricing-old', to: '/pricing', statusCode: 302, source: 'manual', createdBy: 'master key', createdAt: new Date().toISOString() },
];

interface PostResponse {
  success: boolean;
  data?: unknown;
  error?: { code: string; message: string };
}

/**
 * @param postResponse what `POST /redirects` resolves with. Defaults to a
 * successful create so the listing test never has to think about it.
 */
function stubFetch(postResponse?: PostResponse) {
  global.fetch = vi.fn(async (url: unknown, opts: RequestInit = {}) => {
    const href = String(url);

    if (href.includes('/redirects') && opts.method === 'POST') {
      return {
        json: async () =>
          postResponse ?? { success: true, data: { _id: '3', ...JSON.parse(String(opts.body)) } },
      } as Response;
    }

    if (href.includes('/redirects') && opts.method === 'DELETE') {
      return { json: async () => ({ success: true, data: {} }) } as Response;
    }

    if (href.includes('/redirects')) {
      return { json: async () => ({ success: true, data: rows }) } as Response;
    }

    return { json: async () => ({ success: true, data: [] }) } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RedirectManager', () => {
  it('lists redirects and labels auto-created rows', async () => {
    stubFetch();

    render(<RedirectManager />);
    await waitFor(() => expect(screen.getByText('/blog/old')).toBeTruthy());
    expect(screen.getByText('slug change')).toBeTruthy();
    expect(screen.getByText('/pricing-old')).toBeTruthy();
  });

  it('surfaces a hygiene refusal from POST as a visible error', async () => {
    stubFetch({
      success: false,
      error: {
        code: 'SHADOWS_LIVE_POST',
        message: '/blog/hello is the URL of the published post "Hello". Unpublish it or choose another path.',
      },
    });

    render(<RedirectManager />);
    await waitFor(() => expect(screen.getByPlaceholderText('From (e.g. /old-page)')).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText('From (e.g. /old-page)'), { target: { value: '/blog/hello' } });
    fireEvent.change(screen.getByPlaceholderText('To (e.g. /new-page)'), { target: { value: '/blog/other' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Redirect' }));

    await waitFor(() => expect(screen.getByText(/published post/)).toBeTruthy());
  });
});
