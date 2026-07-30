import { getCollection } from './db';
import type { Principal } from './permissions';
import type { AuditEntry, AuditListQuery } from './types';

/**
 * Maps an authenticated `Principal` to the shape stored on an `AuditEntry`.
 *
 * Not a re-export of `Principal`: the master key carries no `id`, `name` or
 * `role` at all, and the stored shape has to represent that faithfully
 * rather than inventing placeholder values for fields a master-key request
 * never had. Route handlers call this once, right before `recordAudit`,
 * rather than each building the object by hand.
 *
 * The `user` arm stores `name`, not `email`: `email` is the login
 * identifier, but this log's `name` field is read by an operator as "who did
 * this", the same human-readable role `name` already plays for `token` —
 * `Priya`, not `priya@example.com`. A `user` principal carries both; only
 * the readable one belongs here.
 */
export function toAuditPrincipal(principal: Principal): AuditEntry['principal'] {
  if (principal.kind === 'master') return { kind: 'master' };
  return { kind: principal.kind, id: principal.id, name: principal.name, role: principal.role };
}

/**
 * Best-effort by design. An audit write that throws would turn a successful
 * publish into a 500 — trading a worse failure for a lesser one. Every
 * statement that can fail lives inside the try, including resolving the
 * collection itself: a `getCollection` rejection (the connection, or the
 * collection, being unavailable) is exactly the kind of collection-level
 * failure this function exists to swallow, not just a failing `insertOne`.
 * Failures are logged to the console so they are diagnosable rather than
 * invisible.
 */
export async function recordAudit(entry: Omit<AuditEntry, '_id' | 'at'>): Promise<void> {
  try {
    const col = await getCollection('nbk_audit');
    await col.insertOne({ ...entry, at: new Date() });
  } catch (err) {
    console.error('[blogpanel] Audit write failed:', err);
  }
}

/**
 * Newest first — the default view for the admin audit log (Task 7) — and
 * filterable by the two facets an operator actually narrows by: who acted
 * (`principalId`) and what kind of resource it touched (`resourceType`).
 */
export async function listAudit(
  query: AuditListQuery = {}
): Promise<{ entries: AuditEntry[]; total: number }> {
  const col = await getCollection('nbk_audit');
  const { page = 1, limit = 20, principalId, resourceType } = query;

  const filter: Record<string, unknown> = {};
  if (principalId) filter['principal.id'] = principalId;
  if (resourceType) filter['resource.type'] = resourceType;

  const skip = (page - 1) * limit;
  const [entries, total] = await Promise.all([
    // `_id` breaks ties, and it is not cosmetic. `at` has millisecond
    // resolution, and a single request routinely writes entries inside one
    // millisecond, so `{ at: -1 }` alone is not a total order: MongoDB may
    // return tied documents in any order, and it need not be the same order
    // twice. Paging with skip/limit over an unstable sort is how a row shows
    // up on page 1 and page 2, or on neither. ObjectId is unique and
    // generation-time-ordered, so this makes the sort total and the pagination
    // repeatable, at no cost — ties are resolved newest-first either way.
    col.find(filter).sort({ at: -1, _id: -1 }).skip(skip).limit(limit).toArray(),
    col.countDocuments(filter),
  ]);

  return { entries: entries as unknown as AuditEntry[], total };
}
