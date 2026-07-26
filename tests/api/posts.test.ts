import { describe, it, expect } from 'vitest';
import { POST, PUT, GET } from '../../src/api/posts';

/**
 * Regression coverage for: `coverImage._id` was `z.string()` — required — on
 * both `CreatePostSchema` and `UpdatePostSchema`. A real content pipeline that
 * has a URL but no media-library `_id` (the common case for anything not
 * uploaded through this admin panel's own media picker) got a 400
 * `VALIDATION_ERROR` on both create and update. The admin panel itself only
 * got through by sending a hardcoded `_id: ''` (`PostEditor.tsx`), which is
 * exactly the "first-party client fills the trap with a dummy value" smell
 * this fix removes.
 */

const API_KEY = 'test-api-key-that-is-at-least-32-characters-long';

function authedRequest(url: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${API_KEY}`);
  headers.set('content-type', 'application/json');
  return new Request(url, { ...init, headers });
}

function createRequest(body: unknown): Request {
  return authedRequest('http://localhost/api/blog/posts', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

function updateRequest(id: string, body: unknown): Request {
  return authedRequest(`http://localhost/api/blog/posts?id=${id}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

async function createBarePost(title: string) {
  const response = await POST(createRequest({ title, content: [] }));
  expect(response.status).toBe(201);
  return (await response.json()).data;
}

describe('POST /api/blog/posts — coverImage without _id', () => {
  it('creates a post whose coverImage has a url but no _id', async () => {
    const response = await POST(
      createRequest({
        title: 'Cover image without an id',
        content: [],
        coverImage: { url: 'https://cdn.example.com/cover.jpg' },
      })
    );

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.data.coverImage).toEqual({ url: 'https://cdn.example.com/cover.jpg' });

    // Round-trips through GET, not just accepted on the way in.
    const getResponse = await GET(
      new Request(`http://localhost/api/blog/posts?id=${body.data._id}`)
    );
    const getBody = await getResponse.json();
    expect(getBody.data.coverImage).toEqual({ url: 'https://cdn.example.com/cover.jpg' });
  });

  it('still accepts a coverImage that explicitly sends _id', async () => {
    // Regression control: the widening must not break existing callers (e.g.
    // the admin panel pre-fix, or a client that legitimately has a media _id).
    const response = await POST(
      createRequest({
        title: 'Cover image with an explicit id',
        content: [],
        coverImage: { _id: 'media-123', url: 'https://cdn.example.com/cover2.jpg', alt: 'Cover' },
      })
    );

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.coverImage).toEqual({
      _id: 'media-123',
      url: 'https://cdn.example.com/cover2.jpg',
      alt: 'Cover',
    });
  });

  it('continues to accept a stored coverImage._id of empty string (pure widening, not a breaking change)', async () => {
    // This is exactly the shape PostEditor.tsx used to send pre-fix, and any
    // document already persisted with it must keep validating unchanged.
    const response = await POST(
      createRequest({
        title: 'Legacy empty-string id',
        content: [],
        coverImage: { _id: '', url: 'https://cdn.example.com/legacy.jpg' },
      })
    );

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.coverImage).toEqual({ _id: '', url: 'https://cdn.example.com/legacy.jpg' });
  });

  it('accepts a bare coverImage URL string and coerces it to { url }', async () => {
    const response = await POST(
      createRequest({
        title: 'Bare string cover image',
        content: [],
        coverImage: 'https://cdn.example.com/bare.jpg',
      })
    );

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.coverImage).toEqual({ url: 'https://cdn.example.com/bare.jpg' });
  });
});

describe('PUT /api/blog/posts — coverImage without _id', () => {
  it('updates a post to a coverImage with a url but no _id', async () => {
    const post = await createBarePost('Post to update with a cover image');

    const response = await PUT(
      updateRequest(post._id, { coverImage: { url: 'https://cdn.example.com/updated.jpg' } })
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.data.coverImage).toEqual({ url: 'https://cdn.example.com/updated.jpg' });

    const getResponse = await GET(
      new Request(`http://localhost/api/blog/posts?id=${post._id}`)
    );
    expect((await getResponse.json()).data.coverImage).toEqual({
      url: 'https://cdn.example.com/updated.jpg',
    });
  });

  it('still accepts an update payload that sends _id', async () => {
    const post = await createBarePost('Post to update with an explicit id');

    const response = await PUT(
      updateRequest(post._id, {
        coverImage: { _id: 'media-456', url: 'https://cdn.example.com/updated2.jpg' },
      })
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.coverImage).toEqual({
      _id: 'media-456',
      url: 'https://cdn.example.com/updated2.jpg',
    });
  });

  it('accepts a bare coverImage URL string on update and coerces it to { url }', async () => {
    const post = await createBarePost('Post to update with a bare string cover image');

    const response = await PUT(
      updateRequest(post._id, { coverImage: 'https://cdn.example.com/bare-update.jpg' })
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.coverImage).toEqual({ url: 'https://cdn.example.com/bare-update.jpg' });
  });
});
