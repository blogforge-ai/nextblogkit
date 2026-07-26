// @vitest-environment jsdom
/**
 * Regression tests for the content-sync / autosave data-loss bug (1.0.1).
 *
 * The bug: TipTap's `useEditor` reads `content` only at initialisation, and
 * `Editor.tsx` had no effect pushing a later `content` prop into the document.
 * A post whose body arrives asynchronously therefore never reached the editor,
 * while the autosave interval — whose baseline `lastSavedRef` started as `''` —
 * happily PUT the *empty* document over the real one on its first tick.
 *
 * These run under jsdom (per-file docblock above) so the real TipTap editor is
 * driven end to end: no mocks, assertions read the actual ProseMirror document.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { useState } from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { BlogEditor } from '../../src/editor/Editor';

const BODY_TEXT = 'The original body loaded from MongoDB.';

const EMPTY_DOC = { type: 'doc', content: [{ type: 'paragraph' }] };
const LOADED_DOC = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: BODY_TEXT }] }],
};

const AUTOSAVE_INTERVAL = 30000;

function docText(container: HTMLElement): string {
  return container.querySelector('.ProseMirror')?.textContent ?? '';
}

function docHTML(container: HTMLElement): string {
  return container.querySelector('.ProseMirror')?.innerHTML ?? '';
}

/** Makes a genuine, doc-changing user edit through the real toolbar. */
function userInsertsDivider() {
  fireEvent.click(screen.getByTitle('Divider'));
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('BlogEditor content synchronisation', () => {
  it('pushes content that arrives after mount into the editor document', () => {
    // Mirrors PostEditor: mounts with the empty-doc default, then the post
    // body lands from the API and is handed down as a new `content` prop.
    const { container, rerender } = render(<BlogEditor content={EMPTY_DOC} />);

    expect(docText(container)).not.toContain(BODY_TEXT);

    rerender(<BlogEditor content={LOADED_DOC} />);

    expect(docText(container)).toContain(BODY_TEXT);
  });

  it('does not clobber a user edit when the parent echoes content back via onChange', () => {
    // The controlled-parent shape PostEditor uses: `onChange={setContent}`,
    // and that same state is fed straight back in as `content`.
    const seen: { content: Record<string, unknown>; set?: (c: Record<string, unknown>) => void } = {
      content: EMPTY_DOC,
    };

    function Harness() {
      const [content, setContent] = useState<Record<string, unknown>>(EMPTY_DOC);
      seen.content = content;
      seen.set = setContent;
      return <BlogEditor content={content} onChange={setContent} />;
    }

    const { container } = render(<Harness />);

    // The post body arrives asynchronously.
    act(() => seen.set!(LOADED_DOC));

    // Now the user edits. Their edit must land on top of the loaded body —
    // and the echo back through onChange must not revert it.
    userInsertsDivider();

    expect(JSON.stringify(seen.content)).toContain(BODY_TEXT);
    expect(JSON.stringify(seen.content)).toContain('horizontalRule');
    expect(docText(container)).toContain(BODY_TEXT);

    // A second edit must accumulate, not be undone by the sync effect.
    userInsertsDivider();

    expect(docHTML(container).match(/<hr/g)?.length).toBe(2);
    expect(docText(container)).toContain(BODY_TEXT);
  });

  it('applies an external revert back to a document it already loaded once', () => {
    // Guards against the "already applied this payload" check going stale: a
    // parent discarding the user's edits by re-supplying the loaded body must
    // still reach the editor, even though that exact payload was applied
    // before.
    const seen: { set?: (c: Record<string, unknown>) => void } = {};

    function Harness() {
      const [content, setContent] = useState<Record<string, unknown>>(EMPTY_DOC);
      seen.set = setContent;
      return <BlogEditor content={content} onChange={setContent} />;
    }

    const { container } = render(<Harness />);
    act(() => seen.set!(LOADED_DOC));

    userInsertsDivider();
    expect(docHTML(container)).toContain('<hr');

    // Parent discards the edit by re-supplying the originally loaded body.
    act(() => seen.set!(LOADED_DOC));

    expect(docHTML(container)).not.toContain('<hr');
    expect(docText(container)).toContain(BODY_TEXT);
  });
});

describe('BlogEditor autosave', () => {
  it('does not autosave when the user has made no edit', () => {
    vi.useFakeTimers();
    const onSave = vi.fn();

    render(
      <BlogEditor content={LOADED_DOC} onSave={onSave} autosaveInterval={AUTOSAVE_INTERVAL} />
    );

    act(() => {
      vi.advanceTimersByTime(AUTOSAVE_INTERVAL * 3 + 1000);
    });

    expect(onSave).not.toHaveBeenCalled();
  });

  it('does not autosave an empty document when content arrives after mount', () => {
    // This is the live data-loss path: mount empty, body arrives, timer ticks,
    // and the pre-fix editor PUT `content: []` over the real post.
    vi.useFakeTimers();
    const onSave = vi.fn();

    const { rerender } = render(
      <BlogEditor content={EMPTY_DOC} onSave={onSave} autosaveInterval={AUTOSAVE_INTERVAL} />
    );
    rerender(
      <BlogEditor content={LOADED_DOC} onSave={onSave} autosaveInterval={AUTOSAVE_INTERVAL} />
    );

    act(() => {
      vi.advanceTimersByTime(AUTOSAVE_INTERVAL + 1000);
    });

    expect(onSave).not.toHaveBeenCalled();
  });

  it('still autosaves after a genuine user edit by a controlled parent', () => {
    // MUST be a controlled parent (`onChange={setContent}` — the shape
    // PostEditor uses). With a static `content` prop and no `onChange` the
    // sync effect never re-runs after the edit, so its echo branch never
    // executes and this test cannot see whether that branch wrongly seeds the
    // autosave baseline. Seeding `lastSavedRef` on the echo path marks the
    // user's own keystrokes as "already saved" and disables autosave
    // completely; this test is the thing that catches that.
    vi.useFakeTimers();
    const onSave = vi.fn();

    function Harness() {
      const [content, setContent] = useState<Record<string, unknown>>(LOADED_DOC);
      return (
        <BlogEditor
          content={content}
          onChange={setContent}
          onSave={onSave}
          autosaveInterval={AUTOSAVE_INTERVAL}
        />
      );
    }

    render(<Harness />);

    userInsertsDivider();

    act(() => {
      vi.advanceTimersByTime(AUTOSAVE_INTERVAL + 1000);
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = JSON.stringify(onSave.mock.calls[0][0]);
    expect(saved).toContain('horizontalRule');
    expect(saved).toContain(BODY_TEXT);
  });

  it('keeps autosaving on later edits by a controlled parent', () => {
    // Second line of defence on the same branch: even if the first tick fired,
    // a baseline wrongly advanced by the echo path would stop subsequent ones.
    vi.useFakeTimers();
    const onSave = vi.fn();

    function Harness() {
      const [content, setContent] = useState<Record<string, unknown>>(LOADED_DOC);
      return (
        <BlogEditor
          content={content}
          onChange={setContent}
          onSave={onSave}
          autosaveInterval={AUTOSAVE_INTERVAL}
        />
      );
    }

    render(<Harness />);

    userInsertsDivider();
    act(() => vi.advanceTimersByTime(AUTOSAVE_INTERVAL + 1000));
    expect(onSave).toHaveBeenCalledTimes(1);

    userInsertsDivider();
    act(() => vi.advanceTimersByTime(AUTOSAVE_INTERVAL + 1000));
    expect(onSave).toHaveBeenCalledTimes(2);
  });
});

describe('BlogEditor uncontrolled usage', () => {
  it('does not discard the user edit when an unrelated re-render rebuilds the content prop', () => {
    // The public uncontrolled shape: `content` is an inline object literal and
    // there is no `onChange`, so the parent never learns about the edit and
    // keeps handing back the original document with a fresh object identity on
    // every render. Reacting to identity rather than value would silently
    // destroy the user's unsaved work on any unrelated parent state change.
    const blocks = LOADED_DOC.content;
    let bump: () => void = () => undefined;

    function Harness() {
      const [tick, setTick] = useState(0);
      bump = () => setTick((n) => n + 1);
      return (
        <div>
          <span data-testid="tick">{tick}</span>
          <BlogEditor content={{ type: 'doc', content: blocks }} onSave={vi.fn()} />
        </div>
      );
    }

    const { container } = render(<Harness />);
    expect(docText(container)).toContain(BODY_TEXT);

    userInsertsDivider();
    expect(docHTML(container)).toContain('<hr');

    // Unrelated parent state changes; `content` is rebuilt but unchanged.
    act(() => bump());
    act(() => bump());

    expect(screen.getByTestId('tick').textContent).toBe('2');
    expect(docHTML(container)).toContain('<hr');
    expect(docText(container)).toContain(BODY_TEXT);
  });
});
