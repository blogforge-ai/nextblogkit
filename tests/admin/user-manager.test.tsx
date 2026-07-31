// @vitest-environment jsdom
/**
 * Task 7 — `UserManager`, the admin surface over `src/api/users.ts` (Task 5).
 * Modeled on `RedirectManager.tsx`'s fetch-on-mount table/create-form/error
 * shape, plus `ApiTokensSection`'s reveal-once secret flow (SettingsPage.tsx)
 * for the temporary password a create or reset hands back.
 */
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
import { UserManager } from '../../src/admin/UserManager';

const rows = [
  {
    _id: '1',
    email: 'admin@example.com',
    name: 'Ada Admin',
    role: 'admin',
    active: true,
    lastLoginAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  },
  {
    _id: '2',
    email: 'eve.editor@example.com',
    name: 'Eve Editor',
    role: 'editor',
    active: false,
    createdAt: new Date().toISOString(),
  },
];

interface ApiResponse {
  success: boolean;
  data?: unknown;
  error?: { code: string; message: string };
}

/**
 * @param putResponse what `PUT /users` resolves with. Defaults to a
 * successful update so the listing/create tests never have to think about it.
 */
function stubFetch(putResponse?: ApiResponse) {
  global.fetch = vi.fn(async (url: unknown, opts: RequestInit = {}) => {
    const href = String(url);

    // Checked ahead of the generic create-user POST branch below: that
    // branch assumes a JSON body with email/name/role and would throw
    // parsing this action's bodyless POST.
    if (href.includes('/users?action=resync-bylines') && opts.method === 'POST') {
      return { json: async () => ({ success: true, data: { updated: 2 } }) } as Response;
    }

    if (href.includes('/users') && opts.method === 'POST') {
      const body = JSON.parse(String(opts.body));
      return {
        json: async () => ({
          success: true,
          data: {
            _id: '3',
            email: body.email,
            name: body.name,
            role: body.role,
            active: true,
            createdAt: new Date().toISOString(),
          },
        }),
      } as Response;
    }

    if (href.includes('/users') && opts.method === 'PUT') {
      const body = JSON.parse(String(opts.body));
      return {
        json: async () => putResponse ?? { success: true, data: { ...rows[0], ...body } },
      } as Response;
    }

    if (href.includes('/users')) {
      return { json: async () => ({ success: true, data: rows }) } as Response;
    }

    return { json: async () => ({ success: true, data: [] }) } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('UserManager', () => {
  it('lists users with email, name, role and status', async () => {
    stubFetch();

    render(<UserManager />);
    await waitFor(() => expect(screen.getByText('admin@example.com')).toBeTruthy());
    expect(screen.getByText('Ada Admin')).toBeTruthy();
    expect(screen.getByText('eve.editor@example.com')).toBeTruthy();
    expect(screen.getByText('active')).toBeTruthy();
    expect(screen.getByText('inactive')).toBeTruthy();
  });

  it('creating a user shows the temporary password once with a copy control', async () => {
    stubFetch();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn() },
      configurable: true,
    });

    render(<UserManager />);
    await waitFor(() => expect(screen.getByPlaceholderText('Email')).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText('Email'), { target: { value: 'newbie@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Full name'), { target: { value: 'New Person' } });
    fireEvent.change(screen.getByPlaceholderText('Temporary password'), {
      target: { value: 'a-temporary-password-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add User' }));

    await waitFor(() => expect(screen.getByText('a-temporary-password-123')).toBeTruthy());
    expect(screen.getByText(/will not be shown again/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() =>
      expect((navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(
        'a-temporary-password-123'
      )
    );
  });

  it('the Generate button fills the password field with a temporary password', async () => {
    stubFetch();

    render(<UserManager />);
    await waitFor(() => expect(screen.getByPlaceholderText('Temporary password')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));

    const input = screen.getByPlaceholderText('Temporary password') as HTMLInputElement;
    expect(input.value.length).toBeGreaterThanOrEqual(12);
  });

  it('deactivating a user sends PUT { active: false }', async () => {
    stubFetch();
    global.confirm = vi.fn(() => true);

    render(<UserManager />);
    await waitFor(() => expect(screen.getByText('admin@example.com')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));

    await waitFor(() => {
      const call = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.find(
        ([url, opts]: [unknown, RequestInit]) => String(url).includes('/users?id=1') && opts.method === 'PUT'
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call![1].body))).toEqual({ active: false });
    });
  });

  it('surfaces a LAST_ACTIVE_ADMIN refusal as a visible error, not a silent no-op', async () => {
    stubFetch({
      success: false,
      error: { code: 'LAST_ACTIVE_ADMIN', message: 'Cannot deactivate or demote the last active admin' },
    });
    global.confirm = vi.fn(() => true);

    render(<UserManager />);
    await waitFor(() => expect(screen.getByText('admin@example.com')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));

    await waitFor(() => expect(screen.getByText(/last active admin/)).toBeTruthy());
  });

  it('resetting a password reveals the new temporary password once', async () => {
    stubFetch();
    global.confirm = vi.fn(() => true);

    render(<UserManager />);
    await waitFor(() => expect(screen.getByText('admin@example.com')).toBeTruthy());

    fireEvent.click(screen.getAllByRole('button', { name: 'Reset password' })[0]);

    await waitFor(() =>
      expect(
        (global.fetch as ReturnType<typeof vi.fn>).mock.calls.some(
          ([url, opts]: [unknown, RequestInit]) =>
            String(url).includes('/users?action=reset-password&id=1') && opts.method === 'POST'
        )
      ).toBe(true)
    );
    await waitFor(() => expect(screen.getByText(/will not be shown again/)).toBeTruthy());
  });

  it('a successful byline resync shows a success notice, not the error box', async () => {
    stubFetch();
    global.confirm = vi.fn(() => true);

    render(<UserManager />);
    await waitFor(() => expect(screen.getByText('admin@example.com')).toBeTruthy());

    fireEvent.click(screen.getAllByRole('button', { name: 'Resync bylines' })[0]);

    const notice = await waitFor(() => screen.getByText(/Resynced 2 posts/));
    expect(notice.className).toContain('nbp-success');
    expect(document.querySelector('.nbp-error')).toBeNull();
  });
});
