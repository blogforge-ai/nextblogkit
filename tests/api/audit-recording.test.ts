/**
 * Task 6 — every mutation of posts, categories, media, settings and tokens
 * records an audit entry; reads never do.
 *
 * `recordAudit` itself is covered in tests/lib/audit.test.ts (including the
 * forced write-failure case). This file proves the wiring: the right route
 * handlers call it, with the right action/resource/label, and the read
 * handlers do not call it at all.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { GET as postsGET, POST as postsPOST, PUT as postsPUT, DELETE as postsDELETE } from '../../src/api/posts';
import {
  GET as categoriesGET,
  POST as categoriesPOST,
  PUT as categoriesPUT,
  DELETE as categoriesDELETE,
} from '../../src/api/categories';
import { GET as mediaGET, POST as mediaPOST, DELETE as mediaDELETE } from '../../src/api/media';
import { GET as settingsGET, PUT as settingsPUT } from '../../src/api/settings';
import { GET as tokensGET, POST as tokensPOST, DELETE as tokensDELETE } from '../../src/api/tokens';
import { getCollection, createApiToken } from '../../src/lib/db';
import type { AuditEntry } from '../../src/lib/types';

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

function authedRequest(url: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${API_KEY}`);
  if (init.body !== undefined && !(init.body instanceof FormData)) {
    headers.set('content-type', 'application/json');
  }
  return new Request(url, { ...init, headers });
}

function tokenRequest(url: string, token: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${token}`);
  if (init.body !== undefined && !(init.body instanceof FormData)) {
    headers.set('content-type', 'application/json');
  }
  return new Request(url, { ...init, headers });
}

async function auditCount(): Promise<number> {
  const col = await getCollection('nbk_audit');
  return col.countDocuments({});
}

async function latestAudit(): Promise<AuditEntry> {
  const col = await getCollection('nbk_audit');
  // Tie-broken on `_id` for the same reason `listAudit` is: every case here
  // writes two entries (a create, then the update or delete under test), and
  // on a fast machine both land in the same millisecond. `{ at: -1 }` alone
  // then returns either one, which made these tests fail roughly one run in
  // six regardless of the code under test.
  const [entry] = await col.find({}).sort({ at: -1, _id: -1 }).limit(1).toArray();
  return entry as unknown as AuditEntry;
}

beforeEach(async () => {
  const audit = await getCollection('nbk_audit');
  await audit.deleteMany({});
  const posts = await getCollection('nbk_posts');
  await posts.deleteMany({});
  const categories = await getCollection('nbk_categories');
  await categories.deleteMany({});
});

describe('posts — audit recording', () => {
  it('POST records posts:create with the post title as label', async () => {
    const res = await postsPOST(
      authedRequest('http://localhost/api/blog/posts', {
        method: 'POST',
        body: JSON.stringify({ title: 'Audit Me', content: [] }),
      })
    );
    expect(res.status).toBe(201);

    const entry = await latestAudit();
    expect(entry.action).toBe('posts:create');
    expect(entry.resource.type).toBe('post');
    expect(entry.resource.label).toBe('Audit Me');
    expect(entry.principal.kind).toBe('master');
  });

  it('PUT records posts:update:any with the updated title as label', async () => {
    const created = await postsPOST(
      authedRequest('http://localhost/api/blog/posts', {
        method: 'POST',
        body: JSON.stringify({ title: 'Before Update', content: [] }),
      })
    );
    const { data } = await created.json();

    const res = await postsPUT(
      authedRequest(`http://localhost/api/blog/posts?id=${data._id}`, {
        method: 'PUT',
        body: JSON.stringify({ title: 'After Update' }),
      })
    );
    expect(res.status).toBe(200);

    const entry = await latestAudit();
    expect(entry.action).toBe('posts:update:any');
    expect(entry.resource.label).toBe('After Update');
  });

  it('DELETE records posts:delete with the post title as label', async () => {
    const created = await postsPOST(
      authedRequest('http://localhost/api/blog/posts', {
        method: 'POST',
        body: JSON.stringify({ title: 'To Be Archived', content: [] }),
      })
    );
    const { data } = await created.json();

    const res = await postsDELETE(
      authedRequest(`http://localhost/api/blog/posts?id=${data._id}`, { method: 'DELETE' })
    );
    expect(res.status).toBe(200);

    const entry = await latestAudit();
    expect(entry.action).toBe('posts:delete');
    expect(entry.resource.type).toBe('post');
    expect(entry.resource.label).toBe('To Be Archived');
  });

  it('GET (list and single) never records an entry', async () => {
    const created = await postsPOST(
      authedRequest('http://localhost/api/blog/posts', {
        method: 'POST',
        body: JSON.stringify({ title: 'Read Only', content: [] }),
      })
    );
    const { data } = await created.json();

    const before = await auditCount();
    await postsGET(authedRequest('http://localhost/api/blog/posts'));
    await postsGET(authedRequest(`http://localhost/api/blog/posts?id=${data._id}`));
    await postsGET(authedRequest(`http://localhost/api/blog/posts?slug=${data.slug}`));
    const after = await auditCount();

    expect(after).toBe(before);
  });
});

/**
 * An `author` reaching `PUT /posts` succeeds through the *ownership* branch —
 * `canEditPost` — never through `posts:update:any`, which `GRANTS` refuses
 * every author outright. Recording the request as `posts:update:any` was a
 * misreport of the one thing this log exists to answer: an admin reading the
 * trail would see an `author` performing an action the permission matrix
 * denies them, and reasonably conclude the matrix had been bypassed.
 */
describe('posts — the ownership fallback is recorded as what actually happened', () => {
  it('records an author editing their own post as posts:update:own', async () => {
    const { token, plainToken } = await createApiToken('Owning Author', 'author');

    const created = await postsPOST(
      tokenRequest('http://localhost/api/blog/posts', plainToken, {
        method: 'POST',
        body: JSON.stringify({ title: 'Mine To Edit', content: [] }),
      })
    );
    expect(created.status).toBe(201);
    const { data } = await created.json();
    expect(data.ownerId).toBe(String(token._id));

    const res = await postsPUT(
      tokenRequest(`http://localhost/api/blog/posts?id=${data._id}`, plainToken, {
        method: 'PUT',
        body: JSON.stringify({ title: 'Edited By Its Owner' }),
      })
    );
    expect(res.status).toBe(200);

    const entry = await latestAudit();
    expect(entry.action).toBe('posts:update:own');
    // The whole point: the action an author is explicitly denied must never
    // appear against them.
    expect(entry.action).not.toBe('posts:update:any');
    expect(entry.principal.role).toBe('author');
    expect(entry.principal.id).toBe(String(token._id));
    expect(entry.resource.label).toBe('Edited By Its Owner');
  });

  it('still records posts:update:any when an editor updates a post they do not own', async () => {
    const { plainToken: authorToken } = await createApiToken('Some Author', 'author');
    const { plainToken: editorToken } = await createApiToken('An Editor', 'editor');

    const created = await postsPOST(
      tokenRequest('http://localhost/api/blog/posts', authorToken, {
        method: 'POST',
        body: JSON.stringify({ title: 'Not The Editors', content: [] }),
      })
    );
    const { data } = await created.json();

    const res = await postsPUT(
      tokenRequest(`http://localhost/api/blog/posts?id=${data._id}`, editorToken, {
        method: 'PUT',
        body: JSON.stringify({ title: 'Edited By An Editor' }),
      })
    );
    expect(res.status).toBe(200);

    const entry = await latestAudit();
    expect(entry.action).toBe('posts:update:any');
    expect(entry.principal.role).toBe('editor');
  });
});

describe('categories — audit recording', () => {
  it('POST records categories:write with the category name as label', async () => {
    const res = await categoriesPOST(
      authedRequest('http://localhost/api/blog/categories', {
        method: 'POST',
        body: JSON.stringify({ name: 'Audit Category' }),
      })
    );
    expect(res.status).toBe(201);

    const entry = await latestAudit();
    expect(entry.action).toBe('categories:write');
    expect(entry.resource.type).toBe('category');
    expect(entry.resource.label).toBe('Audit Category');
  });

  it('PUT records categories:write with the updated name as label', async () => {
    const created = await categoriesPOST(
      authedRequest('http://localhost/api/blog/categories', {
        method: 'POST',
        body: JSON.stringify({ name: 'Original Name' }),
      })
    );
    const { data } = await created.json();

    const res = await categoriesPUT(
      authedRequest(`http://localhost/api/blog/categories?id=${data._id}`, {
        method: 'PUT',
        body: JSON.stringify({ name: 'Renamed' }),
      })
    );
    expect(res.status).toBe(200);

    const entry = await latestAudit();
    expect(entry.action).toBe('categories:write');
    expect(entry.resource.label).toBe('Renamed');
  });

  it('DELETE records categories:write with the deleted category name as label', async () => {
    const created = await categoriesPOST(
      authedRequest('http://localhost/api/blog/categories', {
        method: 'POST',
        body: JSON.stringify({ name: 'Doomed Category' }),
      })
    );
    const { data } = await created.json();

    const res = await categoriesDELETE(
      authedRequest(`http://localhost/api/blog/categories?id=${data._id}`, { method: 'DELETE' })
    );
    expect(res.status).toBe(200);

    const entry = await latestAudit();
    expect(entry.action).toBe('categories:write');
    expect(entry.resource.type).toBe('category');
    expect(entry.resource.label).toBe('Doomed Category');
  });

  it('GET never records an entry', async () => {
    await categoriesPOST(
      authedRequest('http://localhost/api/blog/categories', {
        method: 'POST',
        body: JSON.stringify({ name: 'Read Only Category' }),
      })
    );

    const before = await auditCount();
    await categoriesGET(authedRequest('http://localhost/api/blog/categories'));
    const after = await auditCount();

    expect(after).toBe(before);
  });
});

describe('media — audit recording', () => {
  function svgFile(name = 'test.svg'): File {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>';
    return new File([svg], name, { type: 'image/svg+xml' });
  }

  it('POST (upload) records media:upload with the original filename as label', async () => {
    const formData = new FormData();
    formData.append('file', svgFile('audit-upload.svg'));

    const res = await mediaPOST(
      authedRequest('http://localhost/api/blog/media', { method: 'POST', body: formData })
    );
    expect(res.status).toBe(201);

    const entry = await latestAudit();
    expect(entry.action).toBe('media:upload');
    expect(entry.resource.type).toBe('media');
    expect(entry.resource.label).toBe('audit-upload.svg');
  });

  it('DELETE records media:delete with the original filename as label', async () => {
    const formData = new FormData();
    formData.append('file', svgFile('to-delete.svg'));
    const uploaded = await mediaPOST(
      authedRequest('http://localhost/api/blog/media', { method: 'POST', body: formData })
    );
    const { data } = await uploaded.json();

    const res = await mediaDELETE(
      authedRequest(`http://localhost/api/blog/media?id=${data._id}`, { method: 'DELETE' })
    );
    expect(res.status).toBe(200);

    const entry = await latestAudit();
    expect(entry.action).toBe('media:delete');
    expect(entry.resource.type).toBe('media');
    expect(entry.resource.label).toBe('to-delete.svg');
  });

  it('GET never records an entry', async () => {
    const before = await auditCount();
    await mediaGET(authedRequest('http://localhost/api/blog/media'));
    const after = await auditCount();

    expect(after).toBe(before);
  });
});

describe('settings — audit recording', () => {
  it('PUT records settings:write', async () => {
    const res = await settingsPUT(
      authedRequest('http://localhost/api/blog/settings', {
        method: 'PUT',
        body: JSON.stringify({ postsPerPage: 7 }),
      })
    );
    expect(res.status).toBe(200);

    const entry = await latestAudit();
    expect(entry.action).toBe('settings:write');
    expect(entry.resource.type).toBe('settings');
  });

  it('GET never records an entry', async () => {
    const before = await auditCount();
    await settingsGET(authedRequest('http://localhost/api/blog/settings'));
    const after = await auditCount();

    expect(after).toBe(before);
  });
});

describe('tokens — audit recording', () => {
  it('POST records tokens:write with the token name as label', async () => {
    const res = await tokensPOST(
      authedRequest('http://localhost/api/blog/tokens', {
        method: 'POST',
        body: JSON.stringify({ name: 'Audit Token', role: 'author' }),
      })
    );
    expect(res.status).toBe(201);

    const entry = await latestAudit();
    expect(entry.action).toBe('tokens:write');
    expect(entry.resource.type).toBe('token');
    expect(entry.resource.label).toBe('Audit Token');
  });

  it('DELETE records tokens:write with the deleted token name as label', async () => {
    const created = await tokensPOST(
      authedRequest('http://localhost/api/blog/tokens', {
        method: 'POST',
        body: JSON.stringify({ name: 'Doomed Token', role: 'editor' }),
      })
    );
    const { data } = await created.json();

    const res = await tokensDELETE(
      authedRequest(`http://localhost/api/blog/tokens?id=${data._id}`, { method: 'DELETE' })
    );
    expect(res.status).toBe(200);

    const entry = await latestAudit();
    expect(entry.action).toBe('tokens:write');
    expect(entry.resource.type).toBe('token');
    expect(entry.resource.label).toBe('Doomed Token');
  });

  it('GET never records an entry', async () => {
    const before = await auditCount();
    await tokensGET(authedRequest('http://localhost/api/blog/tokens'));
    const after = await auditCount();

    expect(after).toBe(before);
  });
});
