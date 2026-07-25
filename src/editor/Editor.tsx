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
import { TableOfContents } from './extensions/toc';
import { CodeBlockEnhanced } from './extensions/code-block';
import { SlashCommand, defaultSlashCommands, type SlashCommandState, type SlashCommandItem } from './extensions/slash-command';

export interface BlogEditorProps {
  content?: Record<string, unknown>;
  onChange?: (content: Record<string, unknown>) => void;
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
  const lastSavedRef = useRef<string>('');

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
      TableOfContents,
      SlashCommand.configure({
        commands: slashCommands,
        onStateChange: setSlashState,
      }),
    ],
    content: content || { type: 'doc', content: [{ type: 'paragraph' }] },
    onUpdate: ({ editor }) => {
      const json = editor.getJSON();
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
