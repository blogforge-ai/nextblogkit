// @vitest-environment jsdom
/**
 * Task 8 — `ProfilePage`, the self-service surface over `PUT /users?self=1`
 * (`src/api/users.ts`'s `updateSelf`) and `POST /auth/change-password`
 * (`src/api/auth.ts`). Modeled on `RedirectManager`/`UserManager`'s
 * fetch-on-mount / error-surface shape, split into two independent cards
 * because they save to two entirely different endpoints.
 *
 * This page is only meaningful for a session-authenticated caller — a
 * master key or API token has no `nbk_users` row, hence no profile or
 * password of its own — so it establishes which is active itself, by
 * inspecting the shape `GET /auth/me` hands back (see `ProfilePage.tsx`'s
 * own `isMachinePrincipal`), and shows a plain explanatory message instead
 * of a form for the key/master case.
 */
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
import { ProfilePage } from '../../src/admin/ProfilePage';

const sessionUser = {
  _id: 'u1',
  email: 'author@example.com',
  name: 'Amara Author',
  avatar: 'https://img.test/old.png',
  bio: 'Writes things.',
  url: 'https://amara.test',
  role: 'author',
};

interface ApiResponse {
  success: boolean;
  data?: unknown;
  error?: { code: string; message: string };
}

/**
 * @param me what `GET /auth/me` resolves with. Defaults to the session user
 * above so most tests never have to think about it.
 * @param putResponse what `PUT /users?self=1` resolves with, defaults to a
 * successful merge of the posted body onto `sessionUser`.
 * @param changePasswordResponse what `POST /auth/change-password` resolves
 * with, defaults to a bare success.
 */
function stubFetch(opts: {
  me?: ApiResponse;
  putResponse?: ApiResponse;
  changePasswordResponse?: ApiResponse;
} = {}) {
  global.fetch = vi.fn(async (url: unknown, init: RequestInit = {}) => {
    const href = String(url);

    if (href.includes('/auth/me')) {
      return { json: async () => opts.me ?? { success: true, data: sessionUser } } as Response;
    }

    if (href.includes('/users?self=1') && init.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      return {
        json: async () => opts.putResponse ?? { success: true, data: { ...sessionUser, ...body } },
      } as Response;
    }

    if (href.includes('/auth/change-password') && init.method === 'POST') {
      return { json: async () => opts.changePasswordResponse ?? { success: true, data: { changed: true } } } as Response;
    }

    return { json: async () => ({ success: true, data: [] }) } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ProfilePage — session-authenticated', () => {
  it('loads the signed-in account into the Profile card', async () => {
    stubFetch();
    render(<ProfilePage />);

    await waitFor(() => expect(screen.getByDisplayValue('Amara Author')).toBeTruthy());
    expect(screen.getByDisplayValue('author@example.com')).toBeTruthy();
    expect(screen.getByDisplayValue('https://img.test/old.png')).toBeTruthy();
    expect(screen.getByDisplayValue('Writes things.')).toBeTruthy();
    expect(screen.getByDisplayValue('https://amara.test')).toBeTruthy();
  });

  it('saves the Profile card via PUT /users?self=1 with the edited fields', async () => {
    stubFetch();
    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByDisplayValue('Amara Author')).toBeTruthy());

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Amara A. Author' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Profile' }));

    await waitFor(() => {
      const call = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.find(
        ([url, init]: [unknown, RequestInit]) => String(url).includes('/users?self=1') && init.method === 'PUT'
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call![1].body))).toEqual({
        name: 'Amara A. Author',
        avatar: 'https://img.test/old.png',
        bio: 'Writes things.',
        url: 'https://amara.test',
      });
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Saved!' })).toBeTruthy());
  });

  it('surfaces a Profile save refusal as a visible error', async () => {
    stubFetch({
      putResponse: { success: false, error: { code: 'VALIDATION_ERROR', message: 'name: String must contain at least 1 character(s)' } },
    });
    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByDisplayValue('Amara Author')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Save Profile' }));

    await waitFor(() => expect(screen.getByText(/at least 1 character/)).toBeTruthy());
  });

  it('changes the password by posting current and new password to /auth/change-password', async () => {
    stubFetch();
    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByLabelText('Current Password')).toBeTruthy());

    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'old-password-123' } });
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'a-brand-new-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

    await waitFor(() => {
      const call = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.find(
        ([url, init]: [unknown, RequestInit]) => String(url).includes('/auth/change-password') && init.method === 'POST'
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call![1].body))).toEqual({
        currentPassword: 'old-password-123',
        newPassword: 'a-brand-new-password',
      });
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Changed!' })).toBeTruthy());
    expect((screen.getByLabelText('Current Password') as HTMLInputElement).value).toBe('');
  });

  it('surfaces the API\'s minimum-length message when the new password is too short', async () => {
    stubFetch({
      changePasswordResponse: {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'newPassword: Password must be at least 12 characters' },
      },
    });
    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByLabelText('Current Password')).toBeTruthy());

    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'old-password-123' } });
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

    await waitFor(() => expect(screen.getByText(/at least 12 characters/)).toBeTruthy());
  });

  it('surfaces an INVALID_PASSWORD refusal for the wrong current password', async () => {
    stubFetch({
      changePasswordResponse: { success: false, error: { code: 'INVALID_PASSWORD', message: 'Current password is incorrect' } },
    });
    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByLabelText('Current Password')).toBeTruthy());

    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'wrong' } });
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'a-brand-new-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

    await waitFor(() => expect(screen.getByText(/current password is incorrect/i)).toBeTruthy());
  });
});

describe('ProfilePage — key-authenticated visitor', () => {
  it('shows a sign-in message instead of the forms when /auth/me returns a master-key principal', async () => {
    stubFetch({ me: { success: true, data: { kind: 'master' } } });
    render(<ProfilePage />);

    await waitFor(() => expect(screen.getByText(/sign in with an email and password/i)).toBeTruthy());
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(screen.queryByLabelText('Current Password')).toBeNull();
  });

  it('shows the same message when /auth/me returns an API-token principal', async () => {
    stubFetch({ me: { success: true, data: { kind: 'token', id: 't1', name: 'CI Token', role: 'editor' } } });
    render(<ProfilePage />);

    await waitFor(() => expect(screen.getByText(/sign in with an email and password/i)).toBeTruthy());
    expect(screen.queryByLabelText('Name')).toBeNull();
  });
});

describe('ProfilePage — load failure', () => {
  it('surfaces a failed /auth/me as a visible error rather than crashing', async () => {
    stubFetch({ me: { success: false, error: { code: 'UNAUTHORIZED', message: 'Session no longer valid' } } });
    render(<ProfilePage />);

    await waitFor(() => expect(screen.getByText(/session no longer valid/i)).toBeTruthy());
    expect(screen.queryByLabelText('Name')).toBeNull();
  });
});
