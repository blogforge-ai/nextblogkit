// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { AdminLayout } from '../../src/admin/AdminLayout';

afterEach(() => { cleanup(); vi.restoreAllMocks(); sessionStorage.clear(); });

const mockFetch = (impl: (url: string, init?: RequestInit) => unknown) =>
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => impl(String(url), init)));

describe('AdminLayout login', () => {
  it('shows email and password fields by default', async () => {
    mockFetch(() => new Response(null, { status: 401 }));
    render(<AdminLayout apiPath="/api/blog">child</AdminLayout>);
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    expect(screen.getByLabelText(/password/i)).toBeTruthy();
  });

  it('signs in by posting to /auth/login and then rendering the panel', async () => {
    let signedIn = false;
    mockFetch((url, init) => {
      if (url.endsWith('/auth/login') && init?.method === 'POST') { signedIn = true; return new Response('{"success":true}', { status: 200 }); }
      if (url.endsWith('/auth/me')) return new Response(JSON.stringify({ success: true, data: { email: 'p@x.com', name: 'Priya', role: 'admin' } }), { status: signedIn ? 200 : 401 });
      return new Response(null, { status: 401 });
    });
    render(<AdminLayout apiPath="/api/blog">panel-body</AdminLayout>);
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'p@x.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'a-long-enough-password' } });
    fireEvent.submit(screen.getByRole('button', { name: /sign in/i }).closest('form')!);
    await waitFor(() => expect(screen.getByText('panel-body')).toBeTruthy());
  });

  it('keeps the API-key path reachable behind a toggle', async () => {
    mockFetch(() => new Response(null, { status: 401 }));
    render(<AdminLayout apiPath="/api/blog">child</AdminLayout>);
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    fireEvent.click(screen.getByText(/api key/i));
    expect(screen.getByPlaceholderText(/api key/i)).toBeTruthy();
  });

  it('shows a generic error on failed login and stays logged out', async () => {
    mockFetch((url) => url.endsWith('/auth/login')
      ? new Response(JSON.stringify({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } }), { status: 401 })
      : new Response(null, { status: 401 }));
    render(<AdminLayout apiPath="/api/blog">panel-body</AdminLayout>);
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'p@x.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'wrong-but-long-enough' } });
    fireEvent.submit(screen.getByRole('button', { name: /sign in/i }).closest('form')!);
    await waitFor(() => expect(screen.getByText(/invalid email or password/i)).toBeTruthy());
    expect(screen.queryByText('panel-body')).toBeNull();
  });
});

/**
 * Additive beyond the brief's given tests: the task's central constraint is
 * that sign-out does the *right* one of two different things depending on
 * how the panel got authenticated, so it doesn't silently leave a stale
 * session or a stale key behind. Neither of the brief's four tests reaches
 * the authenticated sidebar (none of them get past login), so this is new
 * coverage, not a duplicate of anything above.
 */
describe('AdminLayout sign-out', () => {
  it('session-authenticated sign-out calls POST /auth/logout and returns to the login form', async () => {
    const calls: { url: string; method?: string }[] = [];
    mockFetch((url, init) => {
      calls.push({ url, method: init?.method });
      if (url.endsWith('/auth/me')) {
        return new Response(JSON.stringify({ success: true, data: { email: 'p@x.com', name: 'Priya', role: 'admin' } }), { status: 200 });
      }
      if (url.endsWith('/auth/logout') && init?.method === 'POST') {
        return new Response('{"success":true}', { status: 200 });
      }
      return new Response(null, { status: 401 });
    });

    render(<AdminLayout apiPath="/api/blog">panel-body</AdminLayout>);
    await waitFor(() => expect(screen.getByText('panel-body')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));

    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/auth/logout') && c.method === 'POST')).toBe(true));
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    expect(screen.queryByText(/sign-out may not have completed/i)).toBeNull();
  });

  it('a non-2xx /auth/logout response still clears local state but surfaces a non-blocking warning', async () => {
    mockFetch((url) => {
      if (url.endsWith('/auth/me')) {
        return new Response(JSON.stringify({ success: true, data: { email: 'p@x.com', name: 'Priya', role: 'admin' } }), { status: 200 });
      }
      if (url.endsWith('/auth/logout')) return new Response(null, { status: 403 });
      return new Response(null, { status: 401 });
    });

    render(<AdminLayout apiPath="/api/blog">panel-body</AdminLayout>);
    await waitFor(() => expect(screen.getByText('panel-body')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));

    // Local state clears regardless — the user is never stranded "signed in"
    // in this tab just because the server-side logout didn't demonstrably work.
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    expect(screen.getByText(/sign-out may not have completed on the server/i)).toBeTruthy();
  });

  it('a rejected /auth/logout fetch still clears local state but surfaces a non-blocking warning', async () => {
    mockFetch((url) => {
      if (url.endsWith('/auth/me')) {
        return new Response(JSON.stringify({ success: true, data: { email: 'p@x.com', name: 'Priya', role: 'admin' } }), { status: 200 });
      }
      if (url.endsWith('/auth/logout')) throw new Error('network is down');
      return new Response(null, { status: 401 });
    });

    render(<AdminLayout apiPath="/api/blog">panel-body</AdminLayout>);
    await waitFor(() => expect(screen.getByText('panel-body')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));

    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    expect(screen.getByText(/sign-out may not have completed on the server/i)).toBeTruthy();
  });

  it('key-authenticated sign-out clears sessionStorage and never calls /auth/logout', async () => {
    sessionStorage.setItem('blogpanel_api_key', 'a-valid-test-key');
    const calls: { url: string; method?: string }[] = [];
    mockFetch((url, init) => {
      calls.push({ url, method: init?.method });
      if (url.endsWith('/auth/me')) return new Response(null, { status: 401 });
      if (url.endsWith('/settings')) return new Response('{"success":true}', { status: 200 });
      return new Response(null, { status: 401 });
    });

    render(<AdminLayout apiPath="/api/blog">panel-body</AdminLayout>);
    await waitFor(() => expect(screen.getByText('panel-body')).toBeTruthy());
    expect(sessionStorage.getItem('blogpanel_api_key')).toBe('a-valid-test-key');

    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));

    await waitFor(() => expect(sessionStorage.getItem('blogpanel_api_key')).toBeNull());
    expect(calls.some((c) => c.url.endsWith('/auth/logout'))).toBe(false);
  });
});

/**
 * Additive: the brief asked for accessible labels on both login paths, but
 * only pinned that with a test for the email/password fields
 * (`getByLabelText`) — the API-key input was only ever queried by
 * placeholder. This pins the same accessibility bar on the key input too,
 * without touching its placeholder, type, or request behaviour.
 */
describe('AdminLayout API-key input accessibility', () => {
  it('labels the API-key input accessibly, leaving its placeholder and type unchanged', async () => {
    mockFetch(() => new Response(null, { status: 401 }));
    render(<AdminLayout apiPath="/api/blog">child</AdminLayout>);
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeTruthy());
    fireEvent.click(screen.getByText(/api key/i));

    const input = screen.getByLabelText('API key') as HTMLInputElement;
    expect(input).toBe(screen.getByPlaceholderText(/api key/i));
    expect(input.placeholder).toBe('Enter API key');
    expect(input.type).toBe('password');
  });
});

/**
 * Additive: Task 8's Profile page only makes sense for a session-
 * authenticated caller (a master key or API token has no `nbk_users` row,
 * hence no profile of its own — see `ProfilePage.tsx`'s own comment). Pins
 * the visibility rule described on `buildNavItems`'s doc comment: the item
 * itself is unconditional (asserted separately in
 * `tests/docs/upgrading.test.ts`, which calls `buildNavItems` directly), but
 * this render filters it out specifically for `authMode === 'key'`.
 */
describe('AdminLayout Profile nav item', () => {
  it('shows Profile for a session-authenticated caller', async () => {
    mockFetch((url) => {
      if (url.endsWith('/auth/me')) {
        return new Response(JSON.stringify({ success: true, data: { email: 'p@x.com', name: 'Priya', role: 'admin' } }), { status: 200 });
      }
      return new Response(null, { status: 401 });
    });
    render(<AdminLayout apiPath="/api/blog">panel-body</AdminLayout>);
    await waitFor(() => expect(screen.getByText('panel-body')).toBeTruthy());
    expect(screen.getByText('Profile')).toBeTruthy();
  });

  it('hides Profile for a key-authenticated caller', async () => {
    sessionStorage.setItem('blogpanel_api_key', 'a-valid-test-key');
    mockFetch((url) => {
      if (url.endsWith('/auth/me')) return new Response(null, { status: 401 });
      if (url.endsWith('/settings')) return new Response('{"success":true}', { status: 200 });
      return new Response(null, { status: 401 });
    });
    render(<AdminLayout apiPath="/api/blog">panel-body</AdminLayout>);
    await waitFor(() => expect(screen.getByText('panel-body')).toBeTruthy());
    expect(screen.queryByText('Profile')).toBeNull();
  });
});
