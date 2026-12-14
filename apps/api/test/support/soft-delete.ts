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
 * Options for resources of another shape (CRM-037 S0; the defaults keep the companies/contacts behaviour):
 *   - `searchText` / `sorts` may be omitted (no `q` / `sort` queries are issued);
 *   - `paginated: false` - the list has no `limit`/`total` (a bounded collection): no `limit` is sent and `total` is not checked;
 *   - `getById: false` - the resource has no `GET /:id` (e.g. stages): only PATCH and DELETE are checked.
 */
export async function expectDeletedInvisible(opts: {
  server: App;
  actor: Actor;
  workspaceId: string;
  /** Collection path under the workspace, e.g. `/companies`. */
  resource: string;
  id: string;
  /** A `q` that surely finds the record if it were active. Omit for a resource without search. */
  searchText?: string;
  notFound: string;
  /** Omit for a resource without sorting. */
  sorts?: readonly string[];
  patchBody: Record<string, unknown>;
  /** Default `true`. `false`: the list has no `limit`/`total`. */
  paginated?: boolean;
  /** Default `true`. `false`: there is no `GET /:id`. */
  getById?: boolean;
}): Promise<void> {
  const { server, actor, workspaceId, resource, id, searchText, notFound, sorts = [], patchBody, paginated = true, getById = true } = opts;
  const call = (method: 'get' | 'patch' | 'delete', path: string): request.Test =>
    workspaceRequest(server, actor, method, workspaceId, `${resource}${path}`);

  const byId = [
    ...(getById ? ([['GET', call('get', `/${id}`)]] as const) : []),
    ['PATCH', call('patch', `/${id}`).send(patchBody)],
    ['DELETE', call('delete', `/${id}`)],
  ] as const;
  for (const [method, req] of byId) {
    const res = await req;
    expect(res.status, `${method} /${id} of a deleted record`).toBe(404);
    expect(res.body, `${method} /${id} of a deleted record`).toMatchObject({ statusCode: 404, message: notFound });
  }

  const limit = paginated ? 'limit=100&' : '';
  const q = searchText === undefined ? undefined : `q=${encodeURIComponent(searchText)}`;
  const orders = ['asc', 'desc'];
  const queries = [
    '',
    ...(q ? [`?${q}`] : []),
    ...sorts.flatMap((sort) => orders.map((order) => `?${limit}sort=${sort}&order=${order}`)),
    ...(q ? sorts.flatMap((sort) => orders.map((order) => `?${limit}sort=${sort}&order=${order}&${q}`)) : []),
  ];
  for (const query of queries) {
    const res = await call('get', query);
    expect(res.status, `list ${query}`).toBe(200);
    const body = res.body as { items: { id: string }[]; total?: number; limit?: number };
    expect(
      body.items.map((i) => i.id),
      `list ${query}`,
    ).not.toContain(id);
    // total counts active rows only: with the whole result on one page it equals the item count
    if (paginated && body.total! <= body.limit!) expect(body.total, `list ${query}`).toBe(body.items.length);
  }

  const trash = await call('get', `?deleted=only${paginated ? '&limit=100' : ''}`);
  expect(trash.status).toBe(200);
  expect((trash.body as { items: { id: string }[] }).items.map((i) => i.id)).toContain(id);
}
