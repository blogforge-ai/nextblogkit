'use client';

import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { BlogEditor } from '../editor/Editor';
import { renderBlocksToHTML } from '../editor/renderer';
import { SEOPanel } from './SEOPanel';
import { useAdminApi, getBasePath, getAdminPath } from './hooks';
import { calculateSEOScore } from '../lib/seo-scorer';
import { extractTextFromBlocks, countWords } from '../lib/reading-time';
import type { BlogPost } from '../lib/types';

interface PostEditorProps {
  postId?: string;
}

/** Prefix identifying autosave failures in the shared `error` banner. */
const AUTOSAVE_ERROR_PREFIX = 'Autosave failed:';

const DEFAULT_CONTENT: Record<string, unknown> = { type: 'doc', content: [{ type: 'paragraph' }] };

/**
 * Every form field whose loss the `beforeunload` guard below cares about.
 * Deliberately everything a save actually persists — title, SEO, categories,
 * cover image and so on, not just the TipTap document — because a user can
 * lose a title or category edit exactly as silently as a body edit, and
 * restricting this to editor content would just relocate the bug rather than
 * fix it.
 */
interface FormSnapshot {
  title: string;
  slug: string;
  excerpt: string;
  content: Record<string, unknown>;
  status: string;
  categories: string[];
  tags: string;
  coverImageUrl: string;
  seo: Record<string, unknown>;
  authorName: string;
  scheduledAt: string;
}

export function PostEditor({ postId }: PostEditorProps) {
  const api = useAdminApi();
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [content, setContent] = useState<Record<string, unknown>>(DEFAULT_CONTENT);
  const [excerpt, setExcerpt] = useState('');
  const [status, setStatus] = useState<string>('draft');
  const [categories, setCategories] = useState<string[]>([]);
  const [tags, setTags] = useState<string>('');
  const [coverImageUrl, setCoverImageUrl] = useState('');
  const [seo, setSeo] = useState<Record<string, unknown>>({});
  const [authorName, setAuthorName] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');

  const [allCategories, setAllCategories] = useState<{ slug: string; name: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState<string>('');
  const [error, setError] = useState('');
  const [seoExpanded, setSeoExpanded] = useState(false);
  const [loading, setLoading] = useState(!!postId);
  // Set when the initial GET for an existing post fails. The editor must not
  // be rendered in that state: it would show an empty (or, after navigating
  // between posts, the *previous* post's) document over a body that merely
  // failed to load, and a single edit would then autosave that over the real
  // one. See the loadFailed gate below.
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  // Media picker state
  const [showMediaPicker, setShowMediaPicker] = useState(false);
  const [mediaItems, setMediaItems] = useState<{ _id: string; url: string; alt?: string; originalName: string }[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaPickerTarget, setMediaPickerTarget] = useState<'cover' | 'editor'>('cover');
  const [mediaPickerResolve, setMediaPickerResolve] = useState<((result: { url: string; alt?: string } | null) => void) | null>(null);

  // The form state as of the last time it is known to match what is
  // persisted: the initial defaults (a brand-new, untouched post), the just-
  // loaded post, or the fields as they stood at the moment a save last
  // succeeded. Compared against the live fields below to decide whether
  // `beforeunload` needs to warn. Starts equal to the initial `useState`
  // defaults above so a pristine new-post editor is never reported dirty.
  const savedSnapshotRef = useRef<FormSnapshot>({
    title: '',
    slug: '',
    excerpt: '',
    content: DEFAULT_CONTENT,
    status: 'draft',
    categories: [],
    tags: '',
    coverImageUrl: '',
    seo: {},
    authorName: '',
    scheduledAt: '',
  });
  // Kept current every render (see the effect below) and read only from the
  // `beforeunload` handler, which is registered once on mount. Without this
  // indirection the handler would close over the field values from whichever
  // render happened to be current when it was attached, and never see a
  // later edit.
  const isDirtyRef = useRef(false);

  useEffect(() => {
    // Nothing is editable while the load is in flight or has failed (the
    // gates further down don't render the form at all), so there is nothing
    // genuine to warn about regardless of what the fields transiently hold.
    if (loading || loadFailed) {
      isDirtyRef.current = false;
      return;
    }
    const current: FormSnapshot = {
      title,
      slug,
      excerpt,
      content,
      status,
      categories,
      tags,
      coverImageUrl,
      seo,
      authorName,
      scheduledAt,
    };
    isDirtyRef.current = JSON.stringify(current) !== JSON.stringify(savedSnapshotRef.current);
  });

  // A native prompt is the only mechanism available here: every admin
  // navigation is a plain `<a href>` (see Dashboard.tsx / PostList.tsx), so
  // leaving this page is a full browser navigation, not a client-side route
  // change React could intercept on its own. `beforeunload` fires for that
  // and for tab/window close alike, and blocks the unload until the user
  // responds — a stronger guarantee than trying to fire a save from an
  // unmount handler, which for a real navigation may not run at all (the
  // document can simply be torn down) and, even attached directly to this
  // event instead, cannot be awaited: the handler must return synchronously,
  // and any in-flight request has no guarantee of completing before the
  // browser proceeds. Registered once; the live dirty state is read from a
  // ref (above) so this closure never goes stale.
  useEffect(() => {
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      if (!isDirtyRef.current) return;
      event.preventDefault();
      // Chrome requires `returnValue` to be set; other browsers act on
      // `preventDefault()` alone. Neither browser shows the string itself —
      // both use their own fixed "leave site?" wording — so its content
      // never matters.
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  useEffect(() => {
    api.get('/categories').then((res) => {
      setAllCategories(res.data || []);
    }).catch(() => {});

    if (!postId) return;

    // Re-gate on every load, including when `postId` changes without this
    // component unmounting. Without this the editor keeps showing the previous
    // post's body while autosave has already retargeted the new post id.
    setLoading(true);
    setLoadFailed(false);
    setError('');

    // A slow response for the post we have navigated away from must not land
    // on top of the one we are now editing.
    let cancelled = false;

    api.get(`/posts?id=${postId}`).then((res) => {
        if (cancelled) return;
        const post = res.data;
        // Built once so the state that gets rendered and the snapshot dirty
        // tracking compares against can never drift apart — reading the
        // `title`/`slug`/... state variables back right after calling their
        // setters would not work, since state updates do not apply until the
        // next render.
        const loaded: FormSnapshot = {
          title: post.title || '',
          slug: post.slug || '',
          excerpt: post.excerpt || '',
          content: post.content?.length ? { type: 'doc', content: post.content } : DEFAULT_CONTENT,
          status: post.status || 'draft',
          categories: post.categories || [],
          tags: (post.tags || []).join(', '),
          coverImageUrl: post.coverImage?.url || '',
          seo: post.seo || {},
          authorName: post.author?.name || '',
          scheduledAt: post.scheduledAt ? new Date(post.scheduledAt).toISOString().slice(0, 16) : '',
        };
        setTitle(loaded.title);
        setSlug(loaded.slug);
        setContent(loaded.content);
        setExcerpt(loaded.excerpt);
        setStatus(loaded.status);
        setCategories(loaded.categories);
        setTags(loaded.tags);
        setCoverImageUrl(loaded.coverImageUrl);
        setSeo(loaded.seo);
        setAuthorName(loaded.authorName);
        setScheduledAt(loaded.scheduledAt);
        savedSnapshotRef.current = loaded;
      }).catch((err) => {
        if (cancelled) return;
        setLoadFailed(true);
        setError(err.message);
      }).finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [postId, api, loadAttempt]);

  const retryLoad = () => {
    setLoadAttempt((n) => n + 1);
  };

  const generateSlug = (text: string) => {
    return text
      .toLowerCase()
      .trim()
      .replace(/[^\w\s-]/g, '')
      .replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
  };

  const handleTitleChange = (value: string) => {
    setTitle(value);
    if (!postId) {
      setSlug(generateSlug(value));
    }
  };

  const handleSave = async (targetStatus?: string) => {
    setSaving(true);
    setError('');

    const effectiveStatus = targetStatus || status;

    try {
      const contentArray = (content as any).content || [];
      const html = renderBlocksToHTML(content as any);

      const body: Record<string, unknown> = {
        title,
        slug,
        excerpt,
        content: contentArray,
        contentHTML: html,
        status: effectiveStatus,
        categories,
        tags: tags.split(',').map((t) => t.trim()).filter(Boolean),
        seo,
      };

      if (coverImageUrl) {
        // `_id` is omitted, not sent as `''`: the admin panel has no media
        // library id for a URL typed or pasted directly into this field (only
        // "Choose from Library" resolves to a real one, and even that only
        // hands back { url, alt }, never an _id). `_id` is optional on the
        // schema precisely so a real id is unnecessary here, and nothing
        // downstream reads `coverImage._id`.
        body.coverImage = { url: coverImageUrl, alt: title };
      }

      if (authorName) {
        body.author = { name: authorName };
      }

      if (scheduledAt && effectiveStatus === 'scheduled') {
        body.scheduledAt = new Date(scheduledAt).toISOString();
      }

      // Whatever the form holds right now is exactly what was just sent, so
      // it becomes the new "known persisted" baseline for the beforeunload
      // guard.
      const savedNow: FormSnapshot = {
        title,
        slug,
        excerpt,
        content,
        status: effectiveStatus,
        categories,
        tags,
        coverImageUrl,
        seo,
        authorName,
        scheduledAt,
      };

      if (postId) {
        await api.put(`/posts?id=${postId}`, body);
        savedSnapshotRef.current = savedNow;
        // Keeps the status <select> consistent with what a Publish/Save Draft
        // click (which need not have touched the dropdown) actually just
        // persisted, so a later dirty check never compares against a status
        // this render never had a chance to reflect.
        setStatus(effectiveStatus);
      } else {
        const res = await api.post('/posts', body);
        // Redirect to edit page
        if (res.data?._id) {
          savedSnapshotRef.current = savedNow;
          // This navigation is a full page unload too, and there is no
          // further render of this component coming to let the usual
          // per-render dirty check run before it happens — set it directly so
          // `beforeunload` does not fire a spurious prompt on a save that just
          // succeeded.
          isDirtyRef.current = false;
          window.location.href = `${getAdminPath()}/${res.data._id}/edit`;
          return;
        }
      }

      setLastSaved(new Date().toLocaleTimeString());
    } catch (err: any) {
      setError(err.message || 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const handleAutosave = useCallback(
    (editorContent: Record<string, unknown>) => {
      if (!postId) return;
      const contentArray = (editorContent as any).content || [];
      const html = renderBlocksToHTML(editorContent as any);
      api.put(`/posts?id=${postId}`, {
        content: contentArray,
        contentHTML: html,
      }).then(() => {
        // Only the document moves the "known persisted" baseline here — this
        // request never sends title/slug/categories/etc., so nothing else is
        // safe to mark saved. Merged into the existing ref rather than
        // rebuilt from this closure's other state, which — `handleAutosave` is
        // memoized on `[postId, api]` alone — could otherwise be stale by the
        // time an autosave actually fires.
        savedSnapshotRef.current = { ...savedSnapshotRef.current, content: editorContent };
        setLastSaved(new Date().toLocaleTimeString());
        // Clear a stale autosave banner once a later autosave succeeds —
        // otherwise a single transient failure leaves the warning up forever.
        // Scoped by prefix so it never swallows a manual-save error.
        setError((prev) => (prev.startsWith(AUTOSAVE_ERROR_PREFIX) ? '' : prev));
      }).catch((err: unknown) => {
        // A silently swallowed autosave is indistinguishable from a successful
        // one: the user keeps typing believing their work is being persisted.
        // Log it with the post id for diagnosis and surface it in the same
        // banner manual saves use, so the failure is actionable.
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[Next BlogPanel] Autosave failed for post ${postId}:`, err);
        setError(`${AUTOSAVE_ERROR_PREFIX} ${message}. Your latest changes are not saved — use "Save Draft".`);
      });
    },
    [postId, api]
  );

  /**
   * Task 12 — feeds `calculateSEOScore` (Task 11) into `SEOPanel`'s `checks`
   * prop. Without this the AEO panel is unreachable dead code: it renders
   * whatever `checks` it is given, and until now nothing ever gave it any.
   *
   * Built from the same fields `handleSave`'s `body` above assembles for a
   * real save — title/slug/excerpt/content/seo/coverImage/author — so the
   * score always reflects what a save right now would actually persist, not
   * a stale snapshot from the last load or save. Cast to `BlogPost`: the
   * scorer only reads a subset of that interface (see
   * `src/lib/seo-scorer.ts`), and this editor has no `_id`/`version`/
   * `revisions`/`readingTime`/etc. to supply for a post that may not even
   * exist yet (a new, unsaved post has no server-assigned fields at all).
   * `updatedAt` is set to "now" for the same reason — there is no loaded
   * `updatedAt` in this component's state to reuse — which only affects the
   * scorer's freshness check, and only in the direction of reporting a
   * mid-edit draft as fresh, never as stale.
   *
   * Skipped entirely (returns `[]`) while the SEO section is collapsed, so a
   * keystroke in the body doesn't re-run the scorer (including an HTML
   * render pass) when nothing is on screen to show the result.
   */
  const seoChecks = useMemo(() => {
    if (!seoExpanded) return [];
    const contentArray = (content as any).content || [];
    const contentText = extractTextFromBlocks(contentArray);
    const postForScoring = {
      title,
      slug,
      excerpt,
      content: contentArray,
      contentHTML: renderBlocksToHTML(content as any),
      contentText,
      wordCount: countWords(contentText),
      coverImage: coverImageUrl ? { url: coverImageUrl } : undefined,
      author: { name: authorName },
      seo,
      status,
      updatedAt: new Date(),
    } as unknown as BlogPost;
    return calculateSEOScore(postForScoring).checks;
  }, [seoExpanded, title, slug, excerpt, content, coverImageUrl, authorName, seo, status]);

  const uploadImage = async (file: File) => {
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await api.post('/media', formData);
      return { url: res.data.url, alt: res.data.alt || file.name };
    } catch (err: any) {
      // Storage is no longer gated behind R2 configuration (GridFS is the
      // zero-config default), so upload failures are now the media API's
      // own error messages — e.g. FILE_TOO_LARGE / IMAGE_TOO_LARGE from
      // src/api/media.ts, which are already specific enough to show as-is.
      setError(err.message || 'Upload failed');
      throw err;
    }
  };

  const openMediaPicker = async (target: 'cover' | 'editor') => {
    setMediaPickerTarget(target);
    setShowMediaPicker(true);
    setMediaLoading(true);
    try {
      const res = await api.get('/media?limit=50');
      setMediaItems(res.data || []);
    } catch {
      setMediaItems([]);
    } finally {
      setMediaLoading(false);
    }
  };

  const selectMedia = (item: { url: string; alt?: string }) => {
    if (mediaPickerTarget === 'cover') {
      setCoverImageUrl(item.url);
    }
    if (mediaPickerTarget === 'editor' && mediaPickerResolve) {
      mediaPickerResolve(item);
      setMediaPickerResolve(null);
    }
    setShowMediaPicker(false);
  };

  const closeMediaPicker = () => {
    setShowMediaPicker(false);
    if (mediaPickerResolve) {
      mediaPickerResolve(null);
      setMediaPickerResolve(null);
    }
  };

  const handleBrowseMedia = (): Promise<{ url: string; alt?: string } | null> => {
    return new Promise((resolve) => {
      setMediaPickerResolve(() => resolve);
      void openMediaPicker('editor');
    });
  };

  if (loading) {
    return (
      <div className="nbp-post-editor">
        <div className="nbp-editor-header">
          <h1 className="nbp-page-title">Loading...</h1>
        </div>
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--nbp-text-muted)' }}>
          Loading post...
        </div>
      </div>
    );
  }

  // The post could not be loaded. Rendering the editor here would put an empty
  // document (or, after navigating between posts, the previous post's body) in
  // front of the user under this post's id — one edit and autosave writes it
  // over the real content. Refuse to edit what we could not read.
  if (postId && loadFailed) {
    return (
      <div className="nbp-post-editor">
        <div className="nbp-editor-header">
          <h1 className="nbp-page-title">Edit Post</h1>
        </div>
        <div className="nbp-error">{error || 'Failed to load this post.'}</div>
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--nbp-text-muted)' }}>
          <p>
            This post could not be loaded, so the editor is hidden to protect its
            content — editing now would risk overwriting the saved version.
          </p>
          <button onClick={retryLoad} className="nbp-btn nbp-btn-primary">
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="nbp-post-editor">
      <div className="nbp-editor-header">
        <h1 className="nbp-page-title">{postId ? 'Edit Post' : 'New Post'}</h1>
        <div className="nbp-editor-actions">
          {lastSaved && <span className="nbp-last-saved">Last saved: {lastSaved}</span>}
          <button
            onClick={() => handleSave('draft')}
            className="nbp-btn nbp-btn-secondary"
            disabled={saving}
          >
            {saving ? 'Saving...' : 'Save Draft'}
          </button>
          <button
            onClick={() => handleSave('published')}
            className="nbp-btn nbp-btn-primary"
            disabled={saving}
          >
            {saving ? 'Publishing...' : 'Publish'}
          </button>
          <button
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="nbp-btn nbp-btn-ghost"
            title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          >
            {sidebarOpen ? '⇥' : '⇤'}
          </button>
        </div>
      </div>

      {error && <div className="nbp-error">{error}</div>}

      <div className={`nbp-editor-layout ${sidebarOpen ? '' : 'nbp-sidebar-collapsed'}`}>
        {/* Main Editor */}
        <div className="nbp-editor-main">
          <input
            type="text"
            value={title}
            onChange={(e) => handleTitleChange(e.target.value)}
            placeholder="Post title..."
            className="nbp-title-input"
          />

          <BlogEditor
            content={content}
            onChange={setContent}
            onSave={postId ? handleAutosave : undefined}
            uploadImage={uploadImage}
            onBrowseMedia={handleBrowseMedia}
          />
        </div>

        {/* Sidebar */}
        {sidebarOpen && (
          <div className="nbp-editor-sidebar">
            {/* Status */}
            <div className="nbp-sidebar-section">
              <h3 className="nbp-sidebar-heading">Publish</h3>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="nbp-select"
              >
                <option value="draft">Draft</option>
                <option value="published">Published</option>
                <option value="scheduled">Scheduled</option>
              </select>
              {status === 'scheduled' && (
                <input
                  type="datetime-local"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  className="nbp-input"
                />
              )}
            </div>

            {/* Slug */}
            <div className="nbp-sidebar-section">
              <h3 className="nbp-sidebar-heading">URL Slug</h3>
              <input
                type="text"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                className="nbp-input"
                placeholder="post-url-slug"
              />
            </div>

            {/* Categories */}
            <div className="nbp-sidebar-section">
              <h3 className="nbp-sidebar-heading">Categories</h3>
              <div className="nbp-checkbox-list">
                {allCategories.map((cat) => (
                  <label key={cat.slug} className="nbp-checkbox-label">
                    <input
                      type="checkbox"
                      checked={categories.includes(cat.slug)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setCategories([...categories, cat.slug]);
                        } else {
                          setCategories(categories.filter((c) => c !== cat.slug));
                        }
                      }}
                    />
                    {cat.name}
                  </label>
                ))}
              </div>
            </div>

            {/* Tags */}
            <div className="nbp-sidebar-section">
              <h3 className="nbp-sidebar-heading">Tags</h3>
              <input
                type="text"
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                className="nbp-input"
                placeholder="tag1, tag2, tag3"
              />
            </div>

            {/* Cover Image */}
            <div className="nbp-sidebar-section">
              <h3 className="nbp-sidebar-heading">Cover Image</h3>
              {coverImageUrl && (
                <img src={coverImageUrl} alt="Cover" className="nbp-cover-preview" />
              )}
              <input
                type="text"
                value={coverImageUrl}
                onChange={(e) => setCoverImageUrl(e.target.value)}
                className="nbp-input"
                placeholder="Image URL"
              />
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  onClick={async () => {
                    const input = document.createElement('input');
                    input.type = 'file';
                    input.accept = 'image/*';
                    input.onchange = async () => {
                      const file = input.files?.[0];
                      if (!file) return;
                      try {
                        const result = await uploadImage(file);
                        setCoverImageUrl(result.url);
                      } catch (err) {
                        console.error('Cover upload failed:', err);
                      }
                    };
                    input.click();
                  }}
                  className="nbp-btn nbp-btn-sm nbp-btn-secondary"
                >
                  Upload New
                </button>
                <button
                  onClick={() => openMediaPicker('cover')}
                  className="nbp-btn nbp-btn-sm nbp-btn-secondary"
                >
                  Choose from Library
                </button>
              </div>
            </div>

            {/* Author */}
            <div className="nbp-sidebar-section">
              <h3 className="nbp-sidebar-heading">Author</h3>
              <input
                type="text"
                value={authorName}
                onChange={(e) => setAuthorName(e.target.value)}
                className="nbp-input"
                placeholder="Author name"
              />
            </div>

            {/* Excerpt */}
            <div className="nbp-sidebar-section">
              <h3 className="nbp-sidebar-heading">Excerpt</h3>
              <textarea
                value={excerpt}
                onChange={(e) => setExcerpt(e.target.value)}
                className="nbp-textarea"
                rows={3}
                placeholder="Short description..."
              />
            </div>

            {/* SEO Panel */}
            <div className="nbp-sidebar-section">
              <button
                onClick={() => setSeoExpanded(!seoExpanded)}
                className="nbp-sidebar-heading nbp-expandable"
              >
                SEO Settings {seoExpanded ? '▼' : '▶'}
              </button>
              {seoExpanded && (
                <SEOPanel
                  seo={seo}
                  onChange={setSeo}
                  title={title}
                  slug={slug}
                  excerpt={excerpt}
                  basePath={getBasePath()}
                  checks={seoChecks}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {/* Media Picker Modal */}
      {showMediaPicker && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.5)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
          onClick={closeMediaPicker}
        >
          <div
            style={{
              background: 'var(--nbp-bg, #fff)',
              borderRadius: 'var(--nbp-radius, 0.5rem)',
              width: '90%',
              maxWidth: '800px',
              maxHeight: '80vh',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '1rem 1.25rem',
              borderBottom: '1px solid var(--nbp-border, #e5e7eb)',
            }}>
              <h2 style={{ margin: 0, fontSize: '1.125rem', fontWeight: 600 }}>
                Choose from Media Library
              </h2>
              <button
                onClick={closeMediaPicker}
                style={{
                  background: 'none',
                  border: 'none',
                  fontSize: '1.5rem',
                  cursor: 'pointer',
                  color: 'var(--nbp-text-muted)',
                  lineHeight: 1,
                }}
              >
                &times;
              </button>
            </div>
            <div style={{ padding: '1rem 1.25rem', overflowY: 'auto', flex: 1 }}>
              {mediaLoading ? (
                <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--nbp-text-muted)' }}>
                  Loading media...
                </div>
              ) : mediaItems.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--nbp-text-muted)' }}>
                  No media files found. Upload images via the Media Library first.
                </div>
              ) : (
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))',
                  gap: '0.75rem',
                }}>
                  {mediaItems.filter((m) => m.url).map((item) => (
                    <button
                      key={item._id}
                      onClick={() => selectMedia({ url: item.url, alt: item.alt || item.originalName })}
                      style={{
                        background: 'none',
                        border: '2px solid var(--nbp-border, #e5e7eb)',
                        borderRadius: 'var(--nbp-radius, 0.5rem)',
                        padding: '0.25rem',
                        cursor: 'pointer',
                        overflow: 'hidden',
                        aspectRatio: '1',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.borderColor = 'var(--nbp-primary, #2563eb)')}
                      onMouseLeave={(e) => (e.currentTarget.style.borderColor = 'var(--nbp-border, #e5e7eb)')}
                      title={item.originalName}
                    >
                      <img
                        src={item.url}
                        alt={item.alt || item.originalName}
                        style={{
                          width: '100%',
                          height: '100%',
                          objectFit: 'cover',
                          borderRadius: 'calc(var(--nbp-radius, 0.5rem) - 4px)',
                        }}
                        loading="lazy"
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
