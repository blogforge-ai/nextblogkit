// @vitest-environment jsdom
/**
 * Task 6 follow-up: `src/admin/hooks.ts`'s `apiRequest` is the one place
 * every admin component's `useAdminApi()` calls funnel through. This pins
 * two things the brief calls out explicitly:
 *
 * 1. The `Authorization` header is only ever set when an API key exists in
 *    `sessionStorage` — a session-authenticated caller (Task 6's new default
 *    login path) has no key at all, and must not have a stale/empty Bearer
 *    header sent on its behalf.
 * 2. `credentials: 'same-origin'` is passed explicitly on every request, so
 *    the session cookie a same-origin request already carries by default
 *    keeps being sent even if a future change alters fetch's default.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAdminApi, setApiBase } from '../../src/admin/hooks';

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

function stubFetchCapturingInit() {
  let captured: RequestInit | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      captured = init;
      return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
    })
  );
  return () => captured;
}

describe('useAdminApi request headers', () => {
  it('sends no Authorization header when no API key is stored, and sends credentials same-origin', async () => {
    setApiBase('/api/blog');
    const getCaptured = stubFetchCapturingInit();

    const { result } = renderHook(() => useAdminApi());
    await act(async () => {
      await result.current.get('/settings');
    });

    const init = getCaptured();
    expect(init?.credentials).toBe('same-origin');
    expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBeUndefined();
  });

  it('attaches a Bearer Authorization header once a key is stored in sessionStorage', async () => {
    setApiBase('/api/blog');
    sessionStorage.setItem('blogpanel_api_key', 'a-stored-test-key');
    const getCaptured = stubFetchCapturingInit();

    const { result } = renderHook(() => useAdminApi());
    await act(async () => {
      await result.current.get('/settings');
    });

    const init = getCaptured();
    expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBe('Bearer a-stored-test-key');
    expect(init?.credentials).toBe('same-origin');
  });
});
