'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useEditor, EditorContent, BubbleMenu } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Link from '@tiptap/extension-link';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import Typography from '@tiptap/extension-typography';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';

import { ImageUpload } from './extensions/image-upload';
import { Callout } from './extensions/callout';
import { FAQ, FAQItem, FAQQuestion, FAQAnswer } from './extensions/faq';
import { HowTo, HowToTitle, HowToStep } from './extensions/how-to';
import { TableOfContents } from './extensions/toc';
import { CodeBlockEnhanced } from './extensions/code-block';
import { SlashCommand, defaultSlashCommands, type SlashCommandState, type SlashCommandItem } from './extensions/slash-command';

export interface BlogEditorProps {
  /**
   * The document to edit, as TipTap/ProseMirror JSON (`{ type: 'doc', content: [...] }`).
   *
   * Changing this prop's **value** replaces the editor's document — that is how
   * content arriving after mount (a post fetched from the API, or a different
   * post opened without remounting) reaches the editor. Changing only its
   * object *identity* does nothing, so rebuilding the literal inline on every
   * render is safe and will not disturb the user's edits.
   *
   * Two usage shapes are supported:
   *
   * - **Controlled** — pass `onChange` and feed the value it gives you straight
   *   back in as `content` (this is what the admin PostEditor does). `onChange`
   *   must be applied synchronously; a parent that debounces or otherwise
   *   defers it can hand back a document that is stale relative to what the
   *   user has typed, and that stale document will be applied.
   *
   * - **Uncontrolled** — pass `content` once (or a value that only changes when
   *   you genuinely want to replace the document) and omit `onChange`. The
   *   editor owns the document from then on; use `onSave` to persist it.
   *
   * Omit entirely to start from an empty document.
   */
  content?: Record<string, unknown>;
  /**
   * Called on every document change with the new TipTap JSON. Makes the editor
   * controlled — see {@link BlogEditorProps.content} for the contract, in
   * particular that the value must be stored synchronously.
   */
  onChange?: (content: Record<string, unknown>) => void;
  /**
   * Autosave callback, invoked at most once per `autosaveInterval` and only
   * when the user has actually changed the document since the last save or
   * since content was last supplied through `content`.
   */
  onSave?: (content: Record<string, unknown>) => void;
  uploadImage?: (file: File) => Promise<{ url: string; alt?: string }>;
  onBrowseMedia?: () => Promise<{ url: string; alt?: string } | null>;
  placeholder?: string;
  autosaveInterval?: number;
  className?: string;
}

export function BlogEditor({
  content,
  onChange,
  onSave,
  uploadImage,
  onBrowseMedia,
  placeholder = 'Start writing your post... Type "/" for commands',
  autosaveInterval = 30000,
  className = '',
}: BlogEditorProps) {
  const [slashState, setSlashState] = useState<SlashCommandState>({
    isOpen: false,
    query: '',
    position: null,
    selectedIndex: 0,
    items: [],
  });
  const [wordCount, setWordCount] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const autosaveTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Serialised document that autosave considers already persisted. Seeded from
  // whatever content is synced in (see the sync effect) so the timer only ever
  // fires for genuine user edits — never for a document the user never touched.
  const lastSavedRef = useRef<string>('');
  // Serialised JSON the editor itself last emitted through `onUpdate`.
  const lastEmittedRef = useRef<string | null>(null);
  // Serialised value of the previous `content` prop, exactly as the parent
  // passed it (before TipTap normalisation). Lets the sync effect react to the
  // prop's *value* changing rather than merely its object identity.
  const lastPropRef = useRef<string | null>(null);

  const defaultUpload = useCallback(async (file: File) => {
    if (!uploadImage) {
      console.warn('[Next BlogPanel] No uploadImage handler provided. Using blob URL — image will not persist across page reloads. Pass an uploadImage handler (e.g. one that POSTs to your /media API route) to persist images via GridFS or Cloudflare R2.');
      return { url: URL.createObjectURL(file), alt: file.name };
    }
    return uploadImage(file);
  }, [uploadImage]);

  const slashCommands = React.useMemo(() => {
    if (!onBrowseMedia) return defaultSlashCommands;
    const imageIndex = defaultSlashCommands.findIndex((c) => c.title === 'Image');
    const mediaItem: SlashCommandItem = {
      title: 'Media Library',
      description: 'Choose from uploaded images',
      icon: '📁',
      command: (editor) => {
        onBrowseMedia()
          .then((result) => {
            if (result) {
              editor.chain().focus().setImage({ src: result.url, alt: result.alt || '' }).run();
            }
          })
          .catch((err) => {
            console.error('[Next BlogPanel] onBrowseMedia failed:', err);
          });
      },
    };
    const cmds = [...defaultSlashCommands];
    cmds.splice(imageIndex + 1, 0, mediaItem);
    return cmds;
  }, [onBrowseMedia]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        codeBlock: false,
        dropcursor: { color: '#2563eb', width: 2 },
      }),
      Placeholder.configure({ placeholder }),
      Link.configure({ openOnClick: false, HTMLAttributes: { class: 'nbp-link' } }),
      Underline,
      Highlight.configure({ multicolor: false }),
      Typography,
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: true }),
      TableRow,
      TableCell,
      TableHeader,
      ImageUpload.configure({ uploadFn: defaultUpload } as any),
      CodeBlockEnhanced,
      Callout,
      FAQ,
      FAQItem,
      FAQQuestion,
      FAQAnswer,
      HowTo,
      HowToTitle,
      HowToStep,
      TableOfContents,
      SlashCommand.configure({
        commands: slashCommands,
        onStateChange: setSlashState,
      }),
    ],
    content: content || { type: 'doc', content: [{ type: 'paragraph' }] },
    onUpdate: ({ editor }) => {
      const json = editor.getJSON();
      // Remember what we emitted: a controlled parent hands this straight back
      // as the `content` prop, and the sync effect must recognise that echo
      // rather than treat it as an external change.
      lastEmittedRef.current = JSON.stringify(json);
      onChange?.(json);
      const text = editor.getText();
      setWordCount(text.trim() ? text.trim().split(/\s+/).length : 0);
    },
    editorProps: {
      attributes: {
        class: `nbp-editor-content ${className}`,
      },
    },
  });

  // Sync a `content` prop that changed after mount into the document.
  //
  // TipTap reads `content` exactly once, when the editor is constructed.
  // Anything that arrives later — a post body fetched from the API, or a
  // different post opened without remounting this component — was previously
  // dropped on the floor, leaving the editor holding a stale (usually empty)
  // document that the autosave timer then wrote back over the real one.
  //
  // Re-entrancy is the whole difficulty here; the guards below, in order:
  //
  //  1. `lastEmittedRef` — when the user types, `onUpdate` fires, `onChange`
  //     hands the JSON to the parent, the parent stores it, and it comes back
  //     down as `content`. Pushing that echo back in would fight the user (and
  //     it can arrive stale if the parent defers the update). It is also
  //     crucial that this branch does NOT touch `lastSavedRef`: marking the
  //     user's own keystrokes as "already saved" would silently disable
  //     autosave altogether.
  //
  //  2. `lastPropRef` — the effect reacts to the prop's *value* changing, not
  //     its object identity. Two distinct problems need this.
  //
  //     First, TipTap normalises content on the way in: schema defaults are
  //     materialised into `attrs` (this schema is full of them — CodeBlock's
  //     `language: 'plaintext'`, TaskItem's `checked: false`), unknown nodes
  //     are dropped. The parent passes `{ type: 'doc', content: post.content }`
  //     straight from Mongo, so `editor.getJSON()` can legitimately differ in
  //     *shape* from a prop that is already correct. A naive
  //     `getJSON() !== prop` comparison would stay true forever, re-running
  //     `setContent` — and resetting the selection — on every render.
  //
  //     Second, and worse: an *uncontrolled* consumer
  //     (`<BlogEditor content={{type:'doc',content:blocks}} onSave={…} />`
  //     with no `onChange`) rebuilds that object literal on every render while
  //     its value never changes. Treating each new identity as an external
  //     change would silently destroy the user's unsaved edits on any
  //     unrelated parent re-render. Comparing values makes both cases a no-op.
  //
  //  3. The `getJSON()` comparison — the cheap, exact case: prop and document
  //     already agree, so there is nothing to push, but the autosave baseline
  //     still has to be established.
  //
  // Note that a parent deliberately reverting to a document it supplied
  // earlier still works: after the user edits, the prop's value has moved on
  // (a controlled parent stored the edit), so re-supplying the original is a
  // genuine value change and is applied.
  //
  // Known limitation: guard 1 recognises only the *most recent* emission, so a
  // parent that defers or debounces `onChange` (rather than applying it
  // synchronously, as the controlled-component contract and PostEditor both
  // do) could hand back a payload that is stale relative to the document, and
  // it would be applied. Distinguishing "stale echo" from "deliberate external
  // revert" is not possible without a version stamp from the parent, so the
  // synchronous contract is the supported one — see the `content`/`onChange`
  // docs on BlogEditorProps.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;

    if (!content) {
      // Uncontrolled usage. Nothing to reconcile, but the autosave baseline
      // must still start at the document the editor was built with, or the
      // first tick saves a document nobody edited.
      if (lastSavedRef.current === '') {
        lastSavedRef.current = JSON.stringify(editor.getJSON());
      }
      return;
    }

    const incoming = JSON.stringify(content);

    if (incoming === lastEmittedRef.current) {
      // Echo of the user's own edit. The prop genuinely moved to this value,
      // so record it — but do NOT fall through to the autosave baseline below.
      lastPropRef.current = incoming;
      return;
    }

    if (incoming === lastPropRef.current) return;

    lastPropRef.current = incoming;

    if (incoming !== JSON.stringify(editor.getJSON())) {
      // `false` suppresses the update emission. This is not a user edit, so it
      // must not be echoed back out through `onChange`.
      editor.commands.setContent(content, false);
    }

    // Whatever the document now holds came from the parent, not the user, so
    // it is the new autosave baseline.
    lastSavedRef.current = JSON.stringify(editor.getJSON());
  }, [editor, content]);

  // Autosave
  useEffect(() => {
    if (!onSave || !autosaveInterval || !editor) return;

    autosaveTimerRef.current = setInterval(() => {
      const json = JSON.stringify(editor.getJSON());
      if (json !== lastSavedRef.current) {
        setIsSaving(true);
        onSave(editor.getJSON());
        lastSavedRef.current = json;
        setTimeout(() => setIsSaving(false), 1000);
      }
    }, autosaveInterval);

    return () => {
      if (autosaveTimerRef.current) clearInterval(autosaveTimerRef.current);
    };
  }, [editor, onSave, autosaveInterval]);

  const readingTime = Math.max(1, Math.ceil(wordCount / 200));

  return (
    <div className="nbp-editor">
      {/* Toolbar */}
      {editor && (
        <div className="nbp-editor-toolbar">
          <div className="nbp-toolbar-group">
            <button
              onClick={() => editor.chain().focus().toggleBold().run()}
              className={editor.isActive('bold') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Bold"
            >
              <strong>B</strong>
            </button>
            <button
              onClick={() => editor.chain().focus().toggleItalic().run()}
              className={editor.isActive('italic') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Italic"
            >
              <em>I</em>
            </button>
            <button
              onClick={() => editor.chain().focus().toggleUnderline().run()}
              className={editor.isActive('underline') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Underline"
            >
              <u>U</u>
            </button>
            <button
              onClick={() => editor.chain().focus().toggleStrike().run()}
              className={editor.isActive('strike') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Strikethrough"
            >
              <s>S</s>
            </button>
            <button
              onClick={() => editor.chain().focus().toggleCode().run()}
              className={editor.isActive('code') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Inline Code"
            >
              {'</>'}
            </button>
            <button
              onClick={() => editor.chain().focus().toggleHighlight().run()}
              className={editor.isActive('highlight') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Highlight"
            >
              H
            </button>
          </div>

          <div className="nbp-toolbar-divider" />

          <div className="nbp-toolbar-group">
            {[2, 3, 4].map((level) => (
              <button
                key={level}
                onClick={() => editor.chain().focus().toggleHeading({ level: level as 2 | 3 | 4 }).run()}
                className={editor.isActive('heading', { level }) ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
                title={`Heading ${level}`}
              >
                H{level}
              </button>
            ))}
          </div>

          <div className="nbp-toolbar-divider" />

          <div className="nbp-toolbar-group">
            <button
              onClick={() => editor.chain().focus().toggleBulletList().run()}
              className={editor.isActive('bulletList') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Bullet List"
            >
              &#8226;
            </button>
            <button
              onClick={() => editor.chain().focus().toggleOrderedList().run()}
              className={editor.isActive('orderedList') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Numbered List"
            >
              1.
            </button>
            <button
              onClick={() => editor.chain().focus().toggleTaskList().run()}
              className={editor.isActive('taskList') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Task List"
            >
              &#9745;
            </button>
          </div>

          <div className="nbp-toolbar-divider" />

          <div className="nbp-toolbar-group">
            <button
              onClick={() => editor.chain().focus().toggleBlockquote().run()}
              className={editor.isActive('blockquote') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Quote"
            >
              &ldquo;
            </button>
            <button
              onClick={() => editor.chain().focus().toggleCodeBlock().run()}
              className={editor.isActive('codeBlock') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Code Block"
            >
              {'{ }'}
            </button>
            <button
              onClick={() => editor.chain().focus().setHorizontalRule().run()}
              className="nbp-toolbar-btn"
              title="Divider"
            >
              &mdash;
            </button>
            <button
              onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
              className="nbp-toolbar-btn"
              title="Table"
            >
              &#8862;
            </button>
          </div>

          <div className="nbp-toolbar-divider" />

          <div className="nbp-toolbar-group">
            <button
              onClick={() => {
                const url = window.prompt('Enter URL');
                if (url) editor.chain().focus().setLink({ href: url }).run();
              }}
              className={editor.isActive('link') ? 'nbp-toolbar-btn active' : 'nbp-toolbar-btn'}
              title="Link"
            >
              &#128279;
            </button>
            <button
              onClick={() => {
                const input = document.createElement('input');
                input.type = 'file';
                input.accept = 'image/*';
                input.onchange = () => {
                  const file = input.files?.[0];
                  if (file) editor.commands.uploadImage(file);
                };
                input.click();
              }}
              className="nbp-toolbar-btn"
              title="Upload Image"
            >
              &#128247;
            </button>
            {onBrowseMedia && (
              <button
                onClick={async () => {
                  const result = await onBrowseMedia();
                  if (result && editor) {
                    editor.chain().focus().setImage({ src: result.url, alt: result.alt || '' }).run();
                  }
                }}
                className="nbp-toolbar-btn"
                title="Choose from Media Library"
              >
                &#128444;
              </button>
            )}
          </div>
        </div>
      )}

      {/* Bubble Menu */}
      {editor && (
        <BubbleMenu editor={editor} tippyOptions={{ duration: 100 }}>
          <div className="nbp-bubble-menu">
            <button onClick={() => editor.chain().focus().toggleBold().run()} className={editor.isActive('bold') ? 'active' : ''}>B</button>
            <button onClick={() => editor.chain().focus().toggleItalic().run()} className={editor.isActive('italic') ? 'active' : ''}>I</button>
            <button onClick={() => editor.chain().focus().toggleCode().run()} className={editor.isActive('code') ? 'active' : ''}>{'</>'}</button>
            <button
              onClick={() => {
                const url = window.prompt('Enter URL');
                if (url) editor.chain().focus().setLink({ href: url }).run();
              }}
              className={editor.isActive('link') ? 'active' : ''}
            >
              Link
            </button>
          </div>
        </BubbleMenu>
      )}

      {/* Editor Content */}
      <EditorContent editor={editor} />

      {/* Slash Command Menu */}
      {slashState.isOpen && slashState.position && (
        <div
          className="nbp-slash-menu"
          style={{
            position: 'fixed',
            top: slashState.position.top,
            left: slashState.position.left,
          }}
        >
          {slashState.items.map((item: SlashCommandItem, index: number) => (
            <button
              key={item.title}
              className={`nbp-slash-item ${index === slashState.selectedIndex ? 'selected' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                editor!.storage.slashCommand.deleteSlashAndRun(item);
              }}
            >
              <span className="nbp-slash-icon">{item.icon}</span>
              <div>
                <div className="nbp-slash-title">{item.title}</div>
                <div className="nbp-slash-desc">{item.description}</div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Status Bar */}
      <div className="nbp-editor-status">
        <span>{wordCount} words</span>
        <span>{readingTime} min read</span>
        {isSaving && <span className="nbp-saving">Saving...</span>}
      </div>
    </div>
  );
}
