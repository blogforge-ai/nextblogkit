// @vitest-environment jsdom
/**
 * Regression tests for: unsaved editor/form changes are silently discarded on
 * navigation (task 17, fix 2).
 *
 * Admin navigation (`Dashboard.tsx`, `PostList.tsx`) is plain `<a href>`, so
 * every "navigate away" is a real browser navigation — full page unload, no
 * client-side router involved anywhere in `src/admin` (verified: no
 * `next/navigation`, `next/link`, or `useRouter` import in that directory).
 * That means the only hook that can run *before* the document goes away is
 * the native `beforeunload` event, which is what this fix wires up.
 *
 * Edit a post (or a brand-new one), don't wait out the 30s autosave window,
 * and navigate: pre-fix, nothing warns the user and nothing is persisted.
 * These tests drive the real `PostEditor` (and therefore the real dirty
 * tracking this fix adds) and assert on whether `beforeunload` was
 * prevented — the browser's own "leave site?" prompt trigger.
 *
 * Accuracy is the point as much as coverage: a prompt on every navigation from
 * an untouched editor is worse than the bug (see the "pristine" tests below),
 * so a false positive here is graded exactly as harshly as a false negative.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, waitFor, act, cleanup, screen, fireEvent } from '@testing-library/react';
import { PostEditor } from '../../src/admin/PostEditor';

function docText(container: HTMLElement): string {
  return container.querySelector('.ProseMirror')?.textContent ?? '';
}

/** Fires `beforeunload` on `window` and reports whether it was prevented. */
function fireBeforeUnload(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

function stubFetch(): void {
  global.fetch = vi.fn(async (url: unknown, opts: RequestInit = {}) => {
    const href = String(url);

    if (opts.method === 'PUT' || opts.method === 'POST') {
      return {
        json: async () => ({ success: true, data: { _id: 'p1' } }),
      } as Response;
    }

    if (href.includes('/categories')) {
      return { json: async () => ({ success: true, data: [] }) } as Response;
    }

    if (href.includes('/posts?id=')) {
      return {
        json: async () => ({
          success: true,
          data: {
            _id: 'p1',
            title: 'Original title',
            slug: 'p1',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Original body' }] }],
          },
        }),
      } as Response;
    }

    return { json: async () => ({ success: true, data: [] }) } as Response;
  }) as unknown as typeof fetch;
}

async function settleLoad() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('PostEditor — beforeunload data-loss guard', () => {
  it('does not prompt on a pristine new-post editor', async () => {
    stubFetch();
    render(<PostEditor />);
    await settleLoad();

    expect(fireBeforeUnload()).toBe(false);
  });

  it('does not prompt on a pristine, freshly-loaded existing post', async () => {
    stubFetch();
    const { container } = render(<PostEditor postId="p1" />);
    await waitFor(() => expect(docText(container)).toContain('Original body'));

    expect(fireBeforeUnload()).toBe(false);
  });

  it('prompts when the title has a genuine unsaved change', async () => {
    stubFetch();
    render(<PostEditor />);
    await settleLoad();

    fireEvent.change(screen.getByPlaceholderText('Post title...'), {
      target: { value: 'A title nobody saved yet' },
    });

    expect(fireBeforeUnload()).toBe(true);
  });

  it('prompts when the editor body has a genuine unsaved change', async () => {
    stubFetch();
    const { container } = render(<PostEditor postId="p1" />);
    await waitFor(() => expect(docText(container)).toContain('Original body'));

    fireEvent.click(screen.getByTitle('Divider'));

    expect(fireBeforeUnload()).toBe(true);
  });

  it('does not prompt after a successful manual save', async () => {
    stubFetch();
    const { container } = render(<PostEditor postId="p1" />);
    await waitFor(() => expect(docText(container)).toContain('Original body'));

    fireEvent.click(screen.getByTitle('Divider'));
    expect(fireBeforeUnload()).toBe(true);

    fireEvent.click(screen.getByText('Save Draft'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fireBeforeUnload()).toBe(false);
  });

  it('does not prompt after a successful autosave', async () => {
    vi.useFakeTimers();
    stubFetch();
    const { container } = render(<PostEditor postId="p1" />);
    await settleLoad();
    expect(docText(container)).toContain('Original body');

    fireEvent.click(screen.getByTitle('Divider'));
    expect(fireBeforeUnload()).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(90000);
    });

    expect(fireBeforeUnload()).toBe(false);
  });

  it('removes the beforeunload listener on unmount', async () => {
    stubFetch();
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const { unmount } = render(<PostEditor />);
    await settleLoad();

    const addCalls = addSpy.mock.calls.filter(([type]) => type === 'beforeunload').length;
    expect(addCalls).toBeGreaterThan(0);

    unmount();

    const removeCalls = removeSpy.mock.calls.filter(([type]) => type === 'beforeunload').length;
    expect(removeCalls).toBe(addCalls);

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });
});
