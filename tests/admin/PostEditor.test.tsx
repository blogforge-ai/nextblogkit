// @vitest-environment jsdom
/**
 * Integration-level regression tests for the 1.0.1 data-loss bug, driving the
 * real admin PostEditor (and therefore the real TipTap editor) against a
 * stubbed fetch.
 *
 * Two live failure paths are covered:
 *
 *  1. `postId` changes without the component unmounting (navigating between
 *     two posts in the admin). Pre-fix the editor kept rendering the *first*
 *     post's body while PostEditor's state — and therefore autosave — pointed
 *     at the second post, so the first post's body was written over the
 *     second's.
 *
 *  2. The initial GET fails. PostEditor drops the `loading` gate regardless,
 *     so the editor mounts with the empty-doc default. Pre-fix the autosave
 *     baseline was `''`, so the first tick PUT `content: []` over a post whose
 *     body had simply failed to load.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, waitFor, act, cleanup } from '@testing-library/react';
import { PostEditor } from '../../src/admin/PostEditor';

interface PutBody {
  content?: unknown[];
  contentHTML?: string;
}

function docText(container: HTMLElement): string {
  return container.querySelector('.ProseMirror')?.textContent ?? '';
}

/**
 * @param loadFails when true the `GET /posts?id=` call resolves with an API
 * error, the way a transient failure or an expired key would.
 */
function stubFetch(loadFails = false): PutBody[] {
  const puts: PutBody[] = [];

  global.fetch = vi.fn(async (url: unknown, opts: RequestInit = {}) => {
    const href = String(url);

    if (opts.method === 'PUT') {
      puts.push(JSON.parse(String(opts.body)) as PutBody);
      return { json: async () => ({ success: true, data: {} }) } as Response;
    }

    if (href.includes('/categories')) {
      return { json: async () => ({ success: true, data: [] }) } as Response;
    }

    if (href.includes('/posts?id=')) {
      if (loadFails) {
        return {
          json: async () => ({ success: false, error: { message: 'Network error' } }),
        } as Response;
      }
      const id = href.split('id=')[1];
      return {
        json: async () => ({
          success: true,
          data: {
            _id: id,
            title: `Title ${id}`,
            slug: id,
            content: [{ type: 'paragraph', content: [{ type: 'text', text: `Body of ${id}` }] }],
          },
        }),
      } as Response;
    }

    return { json: async () => ({ success: true, data: [] }) } as Response;
  }) as unknown as typeof fetch;

  return puts;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('PostEditor', () => {
  it('shows the new post body when postId changes without a remount', async () => {
    stubFetch();

    const { container, rerender } = render(<PostEditor postId="p1" />);
    await waitFor(() => expect(docText(container)).toContain('Body of p1'));

    rerender(<PostEditor postId="p2" />);

    await waitFor(() => expect(docText(container)).toContain('Body of p2'));
    expect(docText(container)).not.toContain('Body of p1');
  });

  it('does not autosave an empty body when the initial load fails', async () => {
    vi.useFakeTimers();
    const puts = stubFetch(true);

    render(<PostEditor postId="p1" />);

    // Let the failing load settle (microtasks, not timers).
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Well past BlogEditor's 30s default autosave interval.
    await act(async () => {
      vi.advanceTimersByTime(90000);
    });

    expect(puts).toEqual([]);
  });
});
