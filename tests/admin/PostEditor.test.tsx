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
import { render, waitFor, act, cleanup, screen, fireEvent } from '@testing-library/react';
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
 * @param puts pass an existing array to keep recording writes across a
 * re-stub, so a test can change the server's behaviour mid-flight and still
 * assert on everything written from the beginning.
 */
function stubFetch(loadFails = false, puts: PutBody[] = []): PutBody[] {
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

/** Flushes the promise chain of a load without advancing fake timers. */
async function settleLoad() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

/**
 * Makes a genuine document edit if the editor is on screen. Returns whether it
 * was. The destructive tests below drive the edit *and* assert nothing was
 * written, so they fail loudly against a build that still renders the editor
 * over a document that never loaded.
 */
function userEditsIfEditorPresent(): boolean {
  const divider = screen.queryByTitle('Divider');
  if (!divider) return false;
  fireEvent.click(divider);
  return true;
}

describe('PostEditor', () => {
  it('shows the new post body when postId changes', async () => {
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
    await settleLoad();

    // Well past BlogEditor's 30s default autosave interval.
    await act(async () => {
      vi.advanceTimersByTime(90000);
    });

    expect(puts).toEqual([]);
  });

  it('hides the editor and offers a retry when the load fails', async () => {
    stubFetch(true);

    const { container } = render(<PostEditor postId="p1" />);
    await settleLoad();

    expect(container.querySelector('.ProseMirror')).toBeNull();
    expect(screen.queryByTitle('Divider')).toBeNull();
    expect(container.querySelector('.nbp-error')?.textContent).toContain('Network error');
    expect(screen.getByText('Retry')).toBeTruthy();
  });

  it('recovers the editor when a retry after a failed load succeeds', async () => {
    // Proves the gate is a gate, not a dead end.
    const failing = stubFetch(true);
    const { container } = render(<PostEditor postId="p1" />);
    await settleLoad();
    expect(container.querySelector('.ProseMirror')).toBeNull();
    void failing;

    stubFetch(false);
    fireEvent.click(screen.getByText('Retry'));
    await settleLoad();

    await waitFor(() => expect(docText(container)).toContain('Body of p1'));
  });

  describe('destructive paths that the load gate must close', () => {
    it('writes nothing when the load fails and the user then edits', async () => {
      // Reproduction 1: fresh mount, GET fails, one edit, 30s later the
      // pre-gate build PUT the edited *empty* document over the real body.
      vi.useFakeTimers();
      const puts = stubFetch(true);

      render(<PostEditor postId="p1" />);
      await settleLoad();

      const edited = userEditsIfEditorPresent();

      await act(async () => {
        vi.advanceTimersByTime(90000);
      });

      expect(puts).toEqual([]);
      // The editor must not have been reachable in the first place.
      expect(edited).toBe(false);
    });

    it('writes nothing when navigating to a post whose load fails', async () => {
      // Reproduction 2: p1 loads fine, navigate to p2 whose GET fails. The
      // pre-gate build kept rendering p1's body while autosave already
      // targeted p2, so one edit PUT p1's body into p2.
      vi.useFakeTimers();
      const puts = stubFetch(false);

      const { container, rerender } = render(<PostEditor postId="p1" />);
      await settleLoad();
      // No waitFor here: RTL's waitFor drives its own timers, which deadlocks
      // against the fake ones this test needs for the autosave interval.
      expect(docText(container)).toContain('Body of p1');

      stubFetch(true, puts);
      rerender(<PostEditor postId="p2" />);
      await settleLoad();

      const edited = userEditsIfEditorPresent();

      await act(async () => {
        vi.advanceTimersByTime(90000);
      });

      expect(puts).toEqual([]);
      expect(edited).toBe(false);
      expect(docText(container)).not.toContain('Body of p1');
    });

    it('positive control: autosave does fire on an edit after a successful load', async () => {
      // Same harness, same timers, same interaction — proving the two tests
      // above pass because the gate closed the path, not because autosave is
      // broken or the edit never happened.
      vi.useFakeTimers();
      const puts = stubFetch(false);

      render(<PostEditor postId="p1" />);
      await settleLoad();

      expect(userEditsIfEditorPresent()).toBe(true);

      await act(async () => {
        vi.advanceTimersByTime(90000);
      });

      expect(puts.length).toBe(1);
      expect(JSON.stringify(puts[0].content)).toContain('horizontalRule');
      expect(JSON.stringify(puts[0].content)).toContain('Body of p1');
    });
  });

  describe('SEO/AEO scoring (Task 12 — wiring calculateSEOScore into SEOPanel)', () => {
    it('feeds calculateSEOScore(post).checks into SEOPanel once the SEO section is expanded', async () => {
      // p1's stubbed post body is "Body of p1" (3 words), well under the
      // scorer's 300-word "content-length" threshold — a deterministic,
      // unique check message that proves the panel is rendering *this*
      // post's real score, not a hardcoded or stale one.
      stubFetch();

      render(<PostEditor postId="p1" />);
      await waitFor(() => expect(screen.getByText('SEO Settings ▶')).toBeTruthy());

      fireEvent.click(screen.getByText('SEO Settings ▶'));

      await waitFor(() =>
        expect(screen.getByText('Content is only 3 words (aim for 300+)')).toBeTruthy()
      );
    });
  });
});
