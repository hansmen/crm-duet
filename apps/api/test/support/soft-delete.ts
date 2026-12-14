import request from 'supertest';
import type { App } from 'supertest/types.js';
import { workspaceRequest, type Actor } from './tenancy.js';

/**
 * Soft-delete guard for a resource (ADR 0006), shared by CRM-007 and CRM-036..039: a DELETED record must be invisible
 * on every read and write path of the resource and visible only in the trash.
 * `actor` must be admin or owner of the workspace (the trash and `?deleted=only` need it).
 * Checks, for the record `id` that is ALREADY deleted:
 *   - GET / PATCH (valid body) / DELETE `/:id` -> 404 `notFound`;
 *   - the list without parameters, with `q=searchText`, and with every `sort` x `order` (limit=100) does not contain
 *     it, and `total` equals the number of returned items (so `total` does not count it either);
 *   - `?deleted=only` contains it.
 * `patchBody` is a body that is valid for the resource's PATCH.
 */
export async function expectDeletedInvisible(opts: {
  server: App;
  actor: Actor;
  workspaceId: string;
  /** Collection path under the workspace, e.g. `/companies`. */
  resource: string;
  id: string;
  /** A `q` that surely finds the record if it were active. */
  searchText: string;
  notFound: string;
  sorts: readonly string[];
  patchBody: Record<string, unknown>;
}): Promise<void> {
  const { server, actor, workspaceId, resource, id, searchText, notFound, sorts, patchBody } = opts;
  const call = (method: 'get' | 'patch' | 'delete', path: string): request.Test =>
    workspaceRequest(server, actor, method, workspaceId, `${resource}${path}`);

  for (const [method, req] of [
    ['GET', call('get', `/${id}`)],
    ['PATCH', call('patch', `/${id}`).send(patchBody)],
    ['DELETE', call('delete', `/${id}`)],
  ] as const) {
    const res = await req;
    expect(res.status, `${method} /${id} of a deleted record`).toBe(404);
    expect(res.body, `${method} /${id} of a deleted record`).toMatchObject({ statusCode: 404, message: notFound });
  }

  const queries = [
    '',
    `?q=${encodeURIComponent(searchText)}`,
    ...sorts.flatMap((sort) => ['asc', 'desc'].map((order) => `?limit=100&sort=${sort}&order=${order}`)),
    ...sorts.flatMap((sort) => ['asc', 'desc'].map((order) => `?limit=100&sort=${sort}&order=${order}&q=${encodeURIComponent(searchText)}`)),
  ];
  for (const query of queries) {
    const res = await call('get', query);
    expect(res.status, `list ${query}`).toBe(200);
    const body = res.body as { items: { id: string }[]; total: number; limit: number };
    expect(
      body.items.map((i) => i.id),
      `list ${query}`,
    ).not.toContain(id);
    // total counts active rows only: with the whole result on one page it equals the item count
    if (body.total <= body.limit) expect(body.total, `list ${query}`).toBe(body.items.length);
  }

  const trash = await call('get', '?deleted=only&limit=100');
  expect(trash.status).toBe(200);
  expect((trash.body as { items: { id: string }[] }).items.map((i) => i.id)).toContain(id);
}
