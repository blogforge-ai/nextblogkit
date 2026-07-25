import { GridFSBucket } from 'mongodb';
import { Readable } from 'node:stream';
import { getDb } from '../lib/db';
import { GRIDFS_BUCKET } from '../lib/storage';

/**
 * Public, unauthenticated read route for GridFS-backed media.
 *
 * Images are public assets referenced from published posts, so this route has
 * no auth check by design — every *other* media operation stays behind
 * requireAuth. Do not "fix" this by adding requireAuth; it would break every
 * <img> on the public blog.
 *
 * Because objects are served from the application's own origin (unlike R2,
 * which serves from a separate host), an uploaded SVG carrying <script> would
 * otherwise be same-origin stored XSS. The CSP and nosniff headers below
 * neutralise script execution without dropping SVG support.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ key: string[] }> }
): Promise<Response> {
  const { key } = await context.params;
  const objectKey = key.join('/');

  const db = await getDb();
  const bucket = new GridFSBucket(db, { bucketName: GRIDFS_BUCKET });

  const files = await bucket.find({ filename: objectKey }).limit(1).toArray();
  const file = files[0];
  if (!file) {
    return new Response('Not found', { status: 404 });
  }

  const contentType = file.contentType || 'application/octet-stream';

  // bucket.openDownloadStream() returns a Node.js Readable (a
  // GridFSBucketReadStream), not a web ReadableStream — they are different
  // objects with different interfaces. Response bodies require a web
  // ReadableStream, so Readable.toWeb() performs the actual conversion
  // (rather than just asserting one type is the other). It also wires the
  // resulting stream's cancel() back to the source Readable's destroy(), so
  // if the HTTP client disconnects mid-download, the underlying GridFS
  // cursor is released instead of leaking. The `as unknown as ReadableStream`
  // below is only needed because @types/node's `stream/web` ReadableStream
  // and lib.dom's ReadableStream are two structurally-incompatible
  // declarations of the same real runtime type — it casts an actual
  // ReadableStream instance across that declaration gap, not a Readable
  // pretending to be one.
  const stream = Readable.toWeb(
    bucket.openDownloadStream(file._id)
  ) as unknown as ReadableStream;

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(file.length),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': 'inline',
    },
  });
}
