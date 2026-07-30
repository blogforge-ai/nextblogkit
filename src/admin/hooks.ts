'use client';

import { useCallback, useMemo } from 'react';

let _apiBase = '/api/blog';
let _basePath = '/blog';
let _adminPath = '/admin/blog';

export function setApiBase(path: string) {
  _apiBase = path;
}

export function setBasePath(path: string) {
  _basePath = path;
}

export function setAdminPath(path: string) {
  _adminPath = path;
}

export function getBasePath(): string {
  return _basePath;
}

export function getAdminPath(): string {
  return _adminPath;
}

function getApiKey(): string {
  if (typeof window === 'undefined') return '';
  return sessionStorage.getItem('blogpanel_api_key') || '';
}

export function getApiBase(): string {
  return _apiBase;
}

async function apiRequest(path: string, options: RequestInit = {}) {
  const apiKey = getApiKey();
  const url = `${getApiBase()}${path}`;

  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };

  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  if (!(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    ...options,
    headers,
    // 'same-origin' is fetch's default already, so this changes no request
    // this codebase makes — it's here so the session cookie (Task 4's
    // `nbk_session`) riding along on every admin request is a visible
    // decision rather than an implicit default a future refactor could
    // silently flip to 'omit'.
    credentials: 'same-origin',
  });

  const data = await res.json();

  if (!data.success) {
    throw new Error(data.error?.message || 'API request failed');
  }

  return data;
}

export function useAdminApi() {
  const get = useCallback(async (path: string) => {
    return apiRequest(path);
  }, []);

  const post = useCallback(async (path: string, body?: unknown) => {
    return apiRequest(path, {
      method: 'POST',
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
  }, []);

  const put = useCallback(async (path: string, body: unknown) => {
    return apiRequest(path, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  }, []);

  const del = useCallback(async (path: string) => {
    return apiRequest(path, { method: 'DELETE' });
  }, []);

  // Memoized so `api` is referentially stable across renders (get/post/put/del
  // already are, via useCallback([]) above). Without this, every call site
  // that does `useEffect(..., [api])` or `useCallback(..., [api])` — and every
  // admin page does — would either have to omit `api` from its dependency
  // array (the exhaustive-deps warning this used to produce) or, if it
  // included `api` as the lint rule suggests, re-run on every single render
  // because `{ get, post, put, del }` was a fresh object literal each time.
  return useMemo(() => ({ get, post, put, del }), [get, post, put, del]);
}
