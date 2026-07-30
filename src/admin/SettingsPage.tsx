'use client';

import { useEffect, useState, useCallback } from 'react';
import { useAdminApi, getApiBase } from './hooks';
import { KNOWN_AI_CRAWLERS } from '../lib/robots';
import { VariantPicker } from './VariantPicker';
import type { ListingVariant, PostVariant } from '../lib/types';

type TokenRole = 'admin' | 'editor' | 'author';

interface TokenItem {
  _id: string;
  name: string;
  prefix: string;
  role?: TokenRole;
  lastUsedAt?: string;
  createdAt: string;
}

function ApiTokensSection() {
  const api = useAdminApi();
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [tokenName, setTokenName] = useState('');
  // The least-privileged role is the deliberate default here: provisioning
  // an `admin` token — one that can manage other tokens and settings — should
  // require an operator to choose it, not fall out of an unrelated typo.
  const [tokenRole, setTokenRole] = useState<TokenRole>('author');
  const [generating, setGenerating] = useState(false);
  const [newToken, setNewToken] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [showDialog, setShowDialog] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);

  const fetchTokens = useCallback(async () => {
    try {
      const res = await api.get('/tokens');
      setTokens(res.data || []);
    } catch (err: any) {
      setError(err.message || 'Failed to load tokens');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void fetchTokens();
  }, [fetchTokens]);

  const handleGenerate = async () => {
    if (!tokenName.trim()) return;
    setGenerating(true);
    setError('');
    try {
      const res = await api.post('/tokens', { name: tokenName.trim(), role: tokenRole });
      setNewToken(res.data.plainToken);
      setTokenName('');
      setTokenRole('author');
      void fetchTokens();
    } catch (err: any) {
      setError(err.message || 'Failed to generate token');
    } finally {
      setGenerating(false);
    }
  };

  const handleRevoke = async (id: string) => {
    if (!confirm('Are you sure you want to revoke this token? Any integrations using it will stop working.')) return;
    setRevoking(id);
    setError('');
    try {
      await api.del(`/tokens?id=${id}`);
      setTokens((prev) => prev.filter((t) => t._id !== id));
    } catch (err: any) {
      setError(err.message || 'Failed to revoke token');
    } finally {
      setRevoking(null);
    }
  };

  const copyToken = () => {
    void navigator.clipboard.writeText(newToken);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const formatDate = (d?: string) => {
    if (!d) return 'Never';
    return new Date(d).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="nbp-settings-section">
      <h2 className="nbp-section-title">API Tokens</h2>
      <p style={{ color: 'var(--nbp-text-muted)', fontSize: '0.875rem', marginBottom: '1rem' }}>
        Generate tokens for external services (CI pipelines, automation tools, CMS integrations).
        Each token has a role — Author, Editor or Admin — that governs what it can do; only Admin
        tokens (and the master key) can manage other tokens.
      </p>

      {error && <div className="nbp-error" style={{ marginBottom: '1rem' }}>{error}</div>}

      {newToken && (
        <div style={{
          background: 'var(--nbp-bg-secondary)',
          border: '1px solid var(--nbp-warning, #f59e0b)',
          borderRadius: 'var(--nbp-radius)',
          padding: '1rem',
          marginBottom: '1rem',
        }}>
          <div style={{ fontWeight: 600, marginBottom: '0.5rem', color: 'var(--nbp-warning, #f59e0b)' }}>
            Save this token — it will only be shown once
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <code style={{
              flex: 1,
              background: 'var(--nbp-bg)',
              padding: '0.5rem 0.75rem',
              borderRadius: 'var(--nbp-radius)',
              border: '1px solid var(--nbp-border)',
              fontSize: '0.813rem',
              fontFamily: 'var(--nbp-font-code)',
              wordBreak: 'break-all',
            }}>
              {newToken}
            </code>
            <button onClick={copyToken} className="nbp-btn nbp-btn-primary" style={{ whiteSpace: 'nowrap' }}>
              {copied ? 'Copied!' : 'Copy'}
            </button>
          </div>
          <button
            onClick={() => setNewToken('')}
            style={{
              marginTop: '0.5rem',
              background: 'none',
              border: 'none',
              color: 'var(--nbp-text-muted)',
              cursor: 'pointer',
              fontSize: '0.813rem',
              padding: 0,
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {!showDialog ? (
        <button onClick={() => setShowDialog(true)} className="nbp-btn nbp-btn-primary" style={{ marginBottom: '1rem' }}>
          Generate New Token
        </button>
      ) : (
        <div style={{
          display: 'flex',
          gap: '0.5rem',
          marginBottom: '1rem',
          alignItems: 'flex-end',
        }}>
          <div style={{ flex: 1 }}>
            <label className="nbp-label">Token Name</label>
            <input
              type="text"
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
              className="nbp-input"
              placeholder="e.g. CI Pipeline, n8n Automation"
              onKeyDown={(e) => e.key === 'Enter' && handleGenerate()}
              autoFocus
            />
          </div>
          <div>
            <label className="nbp-label">Role</label>
            <select
              value={tokenRole}
              onChange={(e) => setTokenRole(e.target.value as TokenRole)}
              className="nbp-select"
            >
              <option value="author">Author — create &amp; edit own posts</option>
              <option value="editor">Editor — manage all posts, categories &amp; media</option>
              <option value="admin">Admin — everything, including settings &amp; tokens</option>
            </select>
          </div>
          <button onClick={handleGenerate} className="nbp-btn nbp-btn-primary" disabled={generating || !tokenName.trim()}>
            {generating ? 'Generating...' : 'Generate'}
          </button>
          <button
            onClick={() => { setShowDialog(false); setTokenName(''); }}
            className="nbp-btn"
            style={{ background: 'var(--nbp-bg-secondary)', border: '1px solid var(--nbp-border)' }}
          >
            Cancel
          </button>
        </div>
      )}

      {loading ? (
        <div style={{ color: 'var(--nbp-text-muted)' }}>Loading tokens...</div>
      ) : tokens.length === 0 ? (
        <div style={{ color: 'var(--nbp-text-muted)', fontSize: '0.875rem' }}>
          No API tokens generated yet.
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: '0.875rem',
          }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--nbp-border)' }}>
                <th style={{ textAlign: 'left', padding: '0.5rem 0.75rem', fontWeight: 600 }}>Name</th>
                <th style={{ textAlign: 'left', padding: '0.5rem 0.75rem', fontWeight: 600 }}>Role</th>
                <th style={{ textAlign: 'left', padding: '0.5rem 0.75rem', fontWeight: 600 }}>Key Prefix</th>
                <th style={{ textAlign: 'left', padding: '0.5rem 0.75rem', fontWeight: 600 }}>Last Used</th>
                <th style={{ textAlign: 'left', padding: '0.5rem 0.75rem', fontWeight: 600 }}>Created</th>
                <th style={{ textAlign: 'right', padding: '0.5rem 0.75rem', fontWeight: 600 }}></th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => (
                <tr key={t._id} style={{ borderBottom: '1px solid var(--nbp-border)' }}>
                  <td style={{ padding: '0.5rem 0.75rem' }}>{t.name}</td>
                  <td style={{ padding: '0.5rem 0.75rem', color: 'var(--nbp-text-muted)' }}>{t.role ?? 'admin'}</td>
                  <td style={{ padding: '0.5rem 0.75rem' }}>
                    <code style={{ fontFamily: 'var(--nbp-font-code)', fontSize: '0.813rem' }}>{t.prefix}...</code>
                  </td>
                  <td style={{ padding: '0.5rem 0.75rem', color: 'var(--nbp-text-muted)' }}>{formatDate(t.lastUsedAt)}</td>
                  <td style={{ padding: '0.5rem 0.75rem', color: 'var(--nbp-text-muted)' }}>{formatDate(t.createdAt)}</td>
                  <td style={{ padding: '0.5rem 0.75rem', textAlign: 'right' }}>
                    <button
                      onClick={() => handleRevoke(t._id)}
                      disabled={revoking === t._id}
                      style={{
                        background: 'none',
                        border: '1px solid var(--nbp-danger, #ef4444)',
                        color: 'var(--nbp-danger, #ef4444)',
                        padding: '0.25rem 0.75rem',
                        borderRadius: 'var(--nbp-radius)',
                        cursor: 'pointer',
                        fontSize: '0.813rem',
                      }}
                    >
                      {revoking === t._id ? 'Revoking...' : 'Revoke'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

interface AppearanceSectionProps {
  settings: Record<string, unknown>;
  update: (key: string, value: unknown) => void;
}

/**
 * Task 4 — "Appearance". Binds into the same `settings` object every other
 * section on this page reads/writes (see `update` below), exactly the way
 * `CrawlersSection` does, rather than keeping its own state or a separate
 * save path. `VariantPicker`'s `onChange` patch always carries exactly one
 * of `listingVariant`/`postVariant` per call, so each key present in it is
 * threaded through `update` individually.
 */
function AppearanceSection({ settings, update }: AppearanceSectionProps) {
  return (
    <div className="nbp-settings-section">
      <h2 className="nbp-section-title">Appearance</h2>
      <VariantPicker
        listingVariant={settings.listingVariant as ListingVariant | undefined}
        postVariant={settings.postVariant as PostVariant | undefined}
        onChange={(patch) => {
          for (const [key, value] of Object.entries(patch)) {
            update(key, value);
          }
        }}
      />
    </div>
  );
}

interface CrawlersSectionProps {
  settings: Record<string, unknown>;
  update: (key: string, value: unknown) => void;
  setCrawlerPolicy: (userAgent: string, value: 'allow' | 'block') => void;
}

/**
 * Task 12 — "Crawlers & AI". Binds straight into the same `settings` object
 * every other section on this page reads/writes (see `update` in
 * `SettingsPage`), rather than keeping its own state, so a single "Save
 * Settings" click persists this section along with General/SEO/etc.
 *
 * Per-bot toggles are the one field here that doesn't go through `update`:
 * per Task 1's schema comment, `crawlerPolicy` stores only overrides
 * (absent key = allow), so choosing "Allow" has to delete the key rather
 * than write `'allow'` into it — `setCrawlerPolicy` (defined in
 * `SettingsPage`) does that; everything else here is a plain bound field.
 */
function CrawlersSection({ settings, update, setCrawlerPolicy }: CrawlersSectionProps) {
  const crawlerPolicy = (settings.crawlerPolicy as Record<string, 'allow' | 'block'>) || {};

  return (
    <div className="nbp-settings-section">
      <h2 className="nbp-section-title">Crawlers & AI</h2>

      <div className="nbp-field">
        <label className="nbp-label">AI Crawlers</label>
        <p style={{ color: 'var(--nbp-text-muted)', fontSize: '0.813rem', marginBottom: '0.75rem' }}>
          Every AI crawler is welcomed by default. Set one to &quot;Block&quot; to keep it out via robots.txt.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem' }}>
          {KNOWN_AI_CRAWLERS.map((bot) => (
            <div
              key={bot.userAgent}
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}
            >
              <div>
                <div style={{ fontSize: '0.875rem' }}>{bot.label}</div>
                <div style={{ color: 'var(--nbp-text-muted)', fontSize: '0.75rem' }}>{bot.userAgent}</div>
              </div>
              <select
                value={crawlerPolicy[bot.userAgent] ?? 'allow'}
                onChange={(e) => setCrawlerPolicy(bot.userAgent, e.target.value as 'allow' | 'block')}
                className="nbp-select"
                style={{ width: 'auto' }}
                aria-label={`${bot.label} crawler access`}
              >
                <option value="allow">Allow</option>
                <option value="block">Block</option>
              </select>
            </div>
          ))}
        </div>
      </div>

      <div className="nbp-field">
        <label className="nbp-label">llms.txt Summary</label>
        <textarea
          value={(settings.llmsSummary as string) || ''}
          onChange={(e) => update('llmsSummary', e.target.value)}
          className="nbp-textarea"
          rows={3}
          placeholder="A sentence or two describing your site to AI crawlers"
        />
        <p style={{ color: 'var(--nbp-text-muted)', fontSize: '0.75rem', marginTop: '0.25rem' }}>
          Shown to AI crawlers at the top of llms.txt
        </p>
      </div>

      <div className="nbp-form-row">
        <div className="nbp-field" style={{ flex: 1 }}>
          <label className="nbp-label">OG Card Background</label>
          <input
            type="color"
            value={(settings.ogBackground as string) || '#0f172a'}
            onChange={(e) => update('ogBackground', e.target.value)}
            className="nbp-input"
          />
        </div>
        <div className="nbp-field" style={{ flex: 1 }}>
          <label className="nbp-label">OG Card Accent</label>
          <input
            type="color"
            value={(settings.ogAccent as string) || '#2563eb'}
            onChange={(e) => update('ogAccent', e.target.value)}
            className="nbp-input"
          />
        </div>
      </div>

      <div className="nbp-field">
        <label className="nbp-checkbox-label">
          <input
            type="checkbox"
            checked={(settings.indexNowEnabled as boolean | undefined) ?? true}
            onChange={(e) => update('indexNowEnabled', e.target.checked)}
          />
          Enable IndexNow
        </label>
        <p style={{ color: 'var(--nbp-text-muted)', fontSize: '0.75rem', marginTop: '0.25rem' }}>
          Notify Bing/Yandex/Naver/Seznam the moment content changes
        </p>
      </div>
    </div>
  );
}

function ApiReferenceSection() {
  const [open, setOpen] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);

  const sampleJson = `{
  "title": "My Blog Post",
  "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "Hello world!" }] }],
  "contentHTML": "<p>Hello world!</p>",
  "excerpt": "A short summary of the post",
  "status": "published",
  "categories": ["tech"],
  "tags": ["nextjs", "blog"],
  "author": {
    "name": "John Doe",
    "bio": "Software engineer",
    "avatar": "https://example.com/avatar.jpg"
  },
  "seo": {
    "metaTitle": "My Blog Post | MySite",
    "metaDescription": "A short summary for search engines",
    "focusKeyword": "blog post"
  }
}`;

  const sampleCurl = `curl -X POST https://yoursite.com${getApiBase()}/posts \\
  -H "Authorization: Bearer nbk_your-token-here" \\
  -H "Content-Type: application/json" \\
  -d '{ "title": "My Post", "content": [{"type":"paragraph","content":[{"type":"text","text":"Hello!"}]}], "contentHTML": "<p>Hello!</p>", "status": "published" }'`;

  const copyText = (text: string, setCopied: (v: boolean) => void) => {
    void navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="nbp-settings-section">
      <h2
        className="nbp-section-title"
        onClick={() => setOpen(!open)}
        style={{ cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
      >
        <span style={{ transform: open ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 0.2s', display: 'inline-block' }}>
          &#9654;
        </span>
        API Reference
      </h2>

      {open && (
        <div style={{ marginTop: '1rem' }}>
          <h3 style={{ fontSize: '0.938rem', fontWeight: 600, marginBottom: '0.75rem' }}>
            Create Post — POST {getApiBase()}/posts
          </h3>

          <div style={{ marginBottom: '1rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
              <span style={{ fontSize: '0.813rem', fontWeight: 600, color: 'var(--nbp-text-muted)' }}>Sample JSON Body</span>
              <button
                onClick={() => copyText(sampleJson, setCopiedJson)}
                style={{
                  background: 'none',
                  border: '1px solid var(--nbp-border)',
                  borderRadius: 'var(--nbp-radius)',
                  padding: '0.125rem 0.5rem',
                  cursor: 'pointer',
                  fontSize: '0.75rem',
                  color: 'var(--nbp-text-muted)',
                }}
              >
                {copiedJson ? 'Copied!' : 'Copy'}
              </button>
            </div>
            <pre style={{
              background: 'var(--nbp-bg-secondary)',
              border: '1px solid var(--nbp-border)',
              borderRadius: 'var(--nbp-radius)',
              padding: '0.75rem',
              overflow: 'auto',
              fontSize: '0.813rem',
              fontFamily: 'var(--nbp-font-code)',
              lineHeight: 1.5,
              maxHeight: '400px',
            }}>
              {sampleJson}
            </pre>
          </div>

          <div style={{ marginBottom: '1rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
              <span style={{ fontSize: '0.813rem', fontWeight: 600, color: 'var(--nbp-text-muted)' }}>Sample curl Command</span>
              <button
                onClick={() => copyText(sampleCurl, setCopiedCurl)}
                style={{
                  background: 'none',
                  border: '1px solid var(--nbp-border)',
                  borderRadius: 'var(--nbp-radius)',
                  padding: '0.125rem 0.5rem',
                  cursor: 'pointer',
                  fontSize: '0.75rem',
                  color: 'var(--nbp-text-muted)',
                }}
              >
                {copiedCurl ? 'Copied!' : 'Copy'}
              </button>
            </div>
            <pre style={{
              background: 'var(--nbp-bg-secondary)',
              border: '1px solid var(--nbp-border)',
              borderRadius: 'var(--nbp-radius)',
              padding: '0.75rem',
              overflow: 'auto',
              fontSize: '0.813rem',
              fontFamily: 'var(--nbp-font-code)',
              lineHeight: 1.5,
            }}>
              {sampleCurl}
            </pre>
          </div>

          <h3 style={{ fontSize: '0.938rem', fontWeight: 600, marginBottom: '0.75rem' }}>Field Reference</h3>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.813rem' }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--nbp-border)' }}>
                  <th style={{ textAlign: 'left', padding: '0.5rem 0.75rem', fontWeight: 600 }}>Field</th>
                  <th style={{ textAlign: 'left', padding: '0.5rem 0.75rem', fontWeight: 600 }}>Type</th>
                  <th style={{ textAlign: 'left', padding: '0.5rem 0.75rem', fontWeight: 600 }}>Required</th>
                  <th style={{ textAlign: 'left', padding: '0.5rem 0.75rem', fontWeight: 600 }}>Description</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['title', 'string', 'Yes', 'Post title'],
                  ['content', 'BlockContent[]', 'No', 'TipTap JSON content blocks'],
                  ['contentHTML', 'string', 'No', 'HTML version of the content'],
                  ['excerpt', 'string', 'No', 'Short summary (auto-generated if omitted)'],
                  ['slug', 'string', 'No', 'URL slug (auto-generated from title if omitted)'],
                  ['status', '"draft" | "published" | "scheduled"', 'No', 'Defaults to "draft"'],
                  ['categories', 'string[]', 'No', 'Category slugs'],
                  ['tags', 'string[]', 'No', 'Tag strings'],
                  ['author', '{ name, bio?, avatar?, url? }', 'No', 'Post author info'],
                  ['seo', '{ metaTitle?, metaDescription?, focusKeyword?, ... }', 'No', 'SEO metadata'],
                  ['coverImage', 'string | { url, _id?, alt?, caption? }', 'No', 'Cover image reference — a bare URL string is coerced to { url }'],
                  ['publishedAt', 'ISO date string', 'No', 'Publish date (auto-set when status is "published")'],
                  ['scheduledAt', 'ISO date string', 'No', 'Schedule date for future publishing'],
                ].map(([field, type, required, desc]) => (
                  <tr key={field} style={{ borderBottom: '1px solid var(--nbp-border)' }}>
                    <td style={{ padding: '0.5rem 0.75rem' }}>
                      <code style={{ fontFamily: 'var(--nbp-font-code)', fontSize: '0.813rem' }}>{field}</code>
                    </td>
                    <td style={{ padding: '0.5rem 0.75rem', color: 'var(--nbp-text-muted)' }}>{type}</td>
                    <td style={{ padding: '0.5rem 0.75rem' }}>{required}</td>
                    <td style={{ padding: '0.5rem 0.75rem', color: 'var(--nbp-text-muted)' }}>{desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export function SettingsPage() {
  const api = useAdminApi();
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/settings')
      .then((res) => setSettings(res.data || {}))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [api]);

  const handleSave = async () => {
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      await api.put('/settings', settings);
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (err: any) {
      setError(err.message || 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const update = (key: string, value: unknown) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const updateNested = (parent: string, key: string, value: unknown) => {
    setSettings((prev) => ({
      ...prev,
      [parent]: { ...(prev[parent] as Record<string, unknown> || {}), [key]: value },
    }));
  };

  /**
   * `crawlerPolicy` stores only overrides (Task 1's schema comment: "absent
   * key = allow"), so setting a bot back to `'allow'` has to remove its key
   * rather than write `'allow'` into it — a plain `updateNested` call
   * couldn't do that without leaving a stray key behind.
   */
  const setCrawlerPolicy = (userAgent: string, value: 'allow' | 'block') => {
    setSettings((prev) => {
      const policy = { ...((prev.crawlerPolicy as Record<string, 'allow' | 'block'>) || {}) };
      if (value === 'allow') {
        delete policy[userAgent];
      } else {
        policy[userAgent] = value;
      }
      return { ...prev, crawlerPolicy: policy };
    });
  };

  if (loading) return <div className="nbp-loading">Loading settings...</div>;

  return (
    <div className="nbp-settings">
      <div className="nbp-page-header">
        <h1 className="nbp-page-title">Settings</h1>
        <button
          onClick={handleSave}
          className="nbp-btn nbp-btn-primary"
          disabled={saving}
        >
          {saving ? 'Saving...' : saved ? 'Saved!' : 'Save Settings'}
        </button>
      </div>

      {error && <div className="nbp-error">{error}</div>}

      {/* General */}
      <div className="nbp-settings-section">
        <h2 className="nbp-section-title">General</h2>

        <div className="nbp-field">
          <label className="nbp-label">Posts Per Page</label>
          <input
            type="number"
            value={(settings.postsPerPage as number) || 10}
            onChange={(e) => update('postsPerPage', parseInt(e.target.value) || 10)}
            className="nbp-input"
            min="1"
            max="100"
          />
        </div>
      </div>

      {/* Default Author */}
      <div className="nbp-settings-section">
        <h2 className="nbp-section-title">Default Author</h2>

        <div className="nbp-field">
          <label className="nbp-label">Name</label>
          <input
            type="text"
            value={(settings.defaultAuthor as any)?.name || ''}
            onChange={(e) => updateNested('defaultAuthor', 'name', e.target.value)}
            className="nbp-input"
          />
        </div>
        <div className="nbp-field">
          <label className="nbp-label">Bio</label>
          <textarea
            value={(settings.defaultAuthor as any)?.bio || ''}
            onChange={(e) => updateNested('defaultAuthor', 'bio', e.target.value)}
            className="nbp-textarea"
            rows={2}
          />
        </div>
        <div className="nbp-field">
          <label className="nbp-label">Avatar URL</label>
          <input
            type="url"
            value={(settings.defaultAuthor as any)?.avatar || ''}
            onChange={(e) => updateNested('defaultAuthor', 'avatar', e.target.value)}
            className="nbp-input"
          />
        </div>
        <div className="nbp-field">
          <label className="nbp-label">Profile URL</label>
          <input
            type="url"
            value={(settings.defaultAuthor as any)?.url || ''}
            onChange={(e) => updateNested('defaultAuthor', 'url', e.target.value)}
            className="nbp-input"
          />
        </div>
      </div>

      {/* SEO */}
      <div className="nbp-settings-section">
        <h2 className="nbp-section-title">SEO</h2>

        <div className="nbp-field">
          <label className="nbp-label">Default OG Image URL</label>
          <input
            type="url"
            value={(settings.defaultOgImage as string) || ''}
            onChange={(e) => update('defaultOgImage', e.target.value)}
            className="nbp-input"
            placeholder="https://..."
          />
        </div>
      </div>

      {/* Comments */}
      <div className="nbp-settings-section">
        <h2 className="nbp-section-title">Comments</h2>

        <div className="nbp-field">
          <label className="nbp-label">Comment System</label>
          <select
            value={(settings.commentSystem as string) || 'none'}
            onChange={(e) => update('commentSystem', e.target.value)}
            className="nbp-select"
          >
            <option value="none">None</option>
            <option value="giscus">Giscus</option>
            <option value="disqus">Disqus</option>
          </select>
        </div>
      </div>

      {/* Analytics */}
      <div className="nbp-settings-section">
        <h2 className="nbp-section-title">Analytics</h2>

        <div className="nbp-field">
          <label className="nbp-label">Google Analytics ID</label>
          <input
            type="text"
            value={(settings.analytics as any)?.gaId || ''}
            onChange={(e) => updateNested('analytics', 'gaId', e.target.value)}
            className="nbp-input"
            placeholder="G-XXXXXXXXXX"
          />
        </div>
        <div className="nbp-field">
          <label className="nbp-label">Plausible Domain</label>
          <input
            type="text"
            value={(settings.analytics as any)?.plausibleDomain || ''}
            onChange={(e) => updateNested('analytics', 'plausibleDomain', e.target.value)}
            className="nbp-input"
            placeholder="yourdomain.com"
          />
        </div>
      </div>

      {/* Custom CSS */}
      <div className="nbp-settings-section">
        <h2 className="nbp-section-title">Custom CSS</h2>

        <div className="nbp-field">
          <textarea
            value={(settings.customCSS as string) || ''}
            onChange={(e) => update('customCSS', e.target.value)}
            className="nbp-textarea nbp-code-textarea"
            rows={6}
            placeholder="/* Custom CSS styles */"
          />
        </div>
      </div>

      {/* Appearance */}
      <AppearanceSection settings={settings} update={update} />

      {/* Crawlers & AI */}
      <CrawlersSection settings={settings} update={update} setCrawlerPolicy={setCrawlerPolicy} />

      {/* API Access */}
      <div style={{ marginTop: '2rem' }}>
        <h2 className="nbp-page-title" style={{ fontSize: '1.25rem', marginBottom: '1rem' }}>API Access</h2>
        <ApiTokensSection />
        <ApiReferenceSection />
      </div>
    </div>
  );
}
