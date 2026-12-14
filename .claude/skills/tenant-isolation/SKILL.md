---
name: tenant-isolation
description: Workspace (tenant) isolation checklist for CRM API resources — scoped Prisma access, soft delete, cross-resource references, and the mandatory T1–T10 e2e set. Use for backend-developer, qa-engineer, security-reviewer. Reference resources are companies and contacts.
---

# Workspace isolation

ADR 0001: shared tables with `workspace_id`. One missing filter is a cross-tenant data leak.
Reference implementations: `apps/api/src/companies/` (CRM-007, first soft-deletable resource) and `apps/api/src/contacts/` (CRM-036, adds tenant-safe references). Copy their shape, not their domain.

## 1. Routes and guards (ADR 0004)

- Path: `/v1/workspaces/:workspaceId/<res>[/:id]`. Controller: `@Controller('workspaces/:workspaceId/<res>')` + `@WorkspaceScoped()` (membership guard). Admin-only actions: `@MinRole('admin')` (default is `member`). Class-level `@WorkspaceScoped()` is required; a route without it fails `test/workspace-routes.e2e-spec.ts`.
- `@MinRole()` on a method does not lower the class requirement; the guard uses the stricter of the two.
- `workspaceId`, role and membership come **only** from `@CurrentWorkspace()` and are passed to the service as `ctx`. Never read them from body, query or headers (Zod strips unknown keys; `T6` checks this).
- Do not put `@ApiExcludeController` / `@ApiExcludeEndpoint` on workspace routes; they stay in Swagger.
- Param pipes: `@Param('companyId', new UuidOrNotFoundPipe('Company not found'))` (`src/common/uuid-or-not-found.pipe.ts`). A malformed id is a 404, not a 400. Place `@Param` before `@Body` in the signature so a malformed id wins over body validation.
- Order of checks: 401 → 404 (workspace) → 403 (role) → 400 (validation) → business rules. Nest guards run before pipes.

## 2. Service: every Prisma call is scoped (ADR 0006)

- Build the base `where` with `scoped()` from `src/common/soft-delete.ts`:
  - `scoped(ws)` → `{ workspaceId, deletedAt: null }` (active rows).
  - `scoped(ws, 'deleted')` → `{ workspaceId, deletedAt: { not: null } }` (trash; only `restore` and `deleted=only` reads).
  - Usage: `where: { ...scoped(ctx.workspaceId), id }`. A bare `{ workspaceId }` is a review blocker.
- Reads: `findFirst` / `findMany` / `count` with `scoped()`. Never `findUnique`, `findUniqueOrThrow`, `upsert`, `delete`, `deleteMany` on soft-delete resources (their unique input skips the guard). Forbidden list is enforced by `expectScopedCalls`.
- Writes (ADR 0006 point 3, conditional single statements, no read-then-write):
  - `remove`: `updateMany({ where: { ...scoped(ws), id }, data: { deletedAt: new Date() } })`, then `if (count !== 1) throw NotFound`.
  - `update`: `updateManyAndReturn({ where: { ...scoped(ws), id }, data, select })`, then `if (rows.length !== 1) throw NotFound`. Build `data` from an explicit whitelist (`UPDATABLE`), only present keys; never spread the body.
  - `restore`: `updateManyAndReturn({ where: { ...scoped(ws, 'deleted'), id }, data: { deletedAt: null }, select })`; 0 rows → 404.
  - `create`: `data` carries `workspaceId: ws` from ctx; never `deletedAt`.
  - Only `remove` and `restore` write `deletedAt`.
- Reference: `CompaniesService.update / remove / restore` in `apps/api/src/companies/companies.service.ts`.
- Trash: `GET ...?deleted=only` is admin+ only; the service throws `ForbiddenException('Insufficient role')` before querying. Deleted rows are never visible on `GET /:id`, PATCH, or in normal lists.
- Advisory locks (membership and owned-workspace limit mutations): see `src/common/advisory-locks.ts` and `MembersService`. Any new operation that grants `owner` takes the `ownedWorkspaces` lock.

## 3. References between resources (ADR 0007)

- DB level: a reference is a composite FK `(workspace_id, <target>_id) → <targets>(workspace_id, id)`, `ON DELETE NO ACTION ON UPDATE NO ACTION`. The target has `@@unique([workspaceId, id])` (example: `companies_workspace_id_id_key` in migration `20261214025213_add_contacts`). A simple `<target>_id → targets(id)` FK is not enough.
- Service check before the write: `findFirst({ where: { ...scoped(ws), id: targetId }, select: { id: true } })`; `null` → 404 of the target (`ContactsService.activeCompany` / `assertActiveCompany`). No lock, no transaction.
- PATCH that also addresses the referencing record: if the target check fails, answer with the record's own 404 first (`contacts.service.ts`, the `exists` branch). Its 404 wins.
- Reading a to-one reference: write and read rows **flat** (no relation `select`/`include`). Load the page's targets with one batched `findMany({ where: { ...scoped(ws), id: { in: ids } }, select: { id, name } })`, skip the query when `ids` is empty, then map in. Reference: `ContactsService` mapping around line 200.
- Filter by reference: `where: { companyId, company: { is: scoped(ws) } }` (`contacts.service.ts`, `list`).
- Test: T5 in `contacts-isolation.e2e-spec.ts` (foreign target → 404 and nothing created, including the multi-workspace actor).

## 4. Shared helpers to reuse (do not re-implement)

| File | Export | Use |
| --- | --- | --- |
| `src/common/soft-delete.ts` | `scoped(ws, state?)` | every soft-delete `where` |
| `src/common/prisma-errors.ts` | `isUniqueViolation(err, indexName)` | P2002 → 409 only for the named partial unique index; everything else rethrows |
| `src/common/escape-like.ts` | `escapeLike` | any user text used in `contains`/`startsWith` (`%`, `_`, `\`) |
| `src/common/email.ts` | `Email` (Zod) | normalized email field; use `normalizeEmail` from `src/common/normalize-email.ts` when needed |
| `src/common/text.ts` | `plainText({ max, multiline? })`, `queryText(max)` | plain-text body fields and search queries |
| `src/common/pagination.ts` | `PaginationQuery`, `pageOf(item)`, `Page<T>` | paginated lists (ADR 0005) |
| `src/common/uuid-or-not-found.pipe.ts` | `UuidOrNotFoundPipe` | malformed id → 404 |

Do not add a new `scoped` variant or a second unique-violation helper; extend the shared one.

## 5. Conflicts (409) on partial unique indexes

- Uniqueness among active rows is a partial unique index written by hand or via `partialIndexes` in `schema.prisma` with an explicit `map` name (example: `contacts_workspace_id_email_active_key`, `WHERE deleted_at IS NULL`).
- Never use the generated unique input (`workspaceId_email`) in `findUnique`, `upsert` or `connect`: it ignores the predicate.
- Service: `try { ... } catch (err) { if (isUniqueViolation(err, NAME)) throw new ConflictException('... already exists'); throw err; }`. No pre-`SELECT`.
- Test: a duplicate among active rows → 409; a duplicate after soft delete → allowed; a restore that collides → 409 (CRM-036 concurrency tests in `test/integration/contacts-concurrency.int-spec.ts`).

## 6. Mandatory e2e set per resource (T1–T10)

Helpers in `apps/api/test/support/tenancy.ts`: `createTenantFixture` (workspaces A and B; actors `ownerA`, `adminA`, `memberA`, `ownerB`, `outsider`, `multi`), `workspaceRequest` (the only place that knows the selector shape), `expectWorkspaceNotFound`, `expectForbiddenRole`, `expectUnauthorized`, `MALFORMED_IDS`, `addMember(prisma, ws, role)` (mutate this throwaway user, never a shared actor), and snapshots: `snapshotWorkspace`, `snapshotMemberships`, `snapshotCompanies`, `snapshotContacts`. Add a `snapshot<Resource>` for each new resource.

Soft-delete helper: `expectDeletedInvisible({...})` in `apps/api/test/support/soft-delete.ts` (a deleted row is hidden from GET /:id, PATCH, normal lists, and visible in `deleted=only`). Use it in the happy-path e2e.

```ts
describe('<resource> tenant isolation (ADR 0004, T1–T10)', () => {
  // fixture A/B; rB = a record of B
  it('T1 non-member GET /:id of another workspace → 404, no data of B in the body')
  it('T2 non-member PATCH → 404, row unchanged (snapshot)')  // also: selector A + record id of B → 404
  it('T3 non-member DELETE and restore → 404, row unchanged')
  it('T4 list in A never contains records of B')
  it('T5 create/update in A referencing an entity of B → 404, nothing created or changed')
  it('T6 workspaceId / role / id / deletedAt in body, query or header are ignored')
  it('T7 role below @MinRole → 403 Insufficient role, row unchanged; roles read per request')
  it('T8 anonymous / bad cookie → 401 on every route')
  it('T9 revoked session (logout) → 401 on every route')
  it('T10 unknown and malformed workspaceId and resource id → the same 404 as a foreign one')
});
```

Two 404 axes: foreign `workspaceId` (guard, `Workspace not found`) and foreign, unknown or malformed record id under own `workspaceId` (service, `<Resource> not found`). T1, T2, T3 and T10 check both. Each deleted record also appears as 404 on every path (`expectDeletedInvisible`).

Also add a unit test with `guardedPrisma` (see section 7) for every service method.

## 7. Unit guard: scoped Prisma calls

- `apps/api/test/support/prisma-fake.ts`:
  - `recordingDelegate(model, results, journal)` — `vi.fn` per declared method; any other method throws `Unexpected prisma.<model>.<method> call`.
  - `guardedPrisma({ model: results }, { allow? })` — a Proxy over `PrismaService`; any undeclared member throws; returns `{ prisma, calls, delegates }`.
  - `expectScopedCalls(calls, workspaceId, label)` — create/createMany need `data.workspaceId`; other methods need `where.workspaceId` and an own `where.deletedAt` (`null` or `{ not: null }`); forbidden methods fail; empty `calls` fails.
- Reference: `companies.service.spec.ts` and `contacts.service.spec.ts`.
- Known gap (CRM-036 review minor): `expectScopedCalls` does not inspect relation `select`/`include` or nested filters. Check those by hand in review.

## 8. Source hygiene

- `apps/api/test/unit/source-hygiene.spec.ts` (`scan(text)`) fails on literal invisible characters (Cf, Zl, Zp, Zs except U+0020, Cc except `\n` `\t`) in sources. Write them as `\uXXXX` escapes (AC0.5).
- Run it for every new file with Unicode test data.

## 9. Guard test and quick audit

- `apps/api/test/workspace-routes.e2e-spec.ts` walks Express routes (not Swagger): every `/v1/workspaces/...` route starts with `/v1/workspaces/:workspaceId` (not `:id` or `:wsId`); a non-member gets the standard 404 on each; no workspace route is hidden from OpenAPI. Add nothing to the guard for a new resource.
- Quick audit before review:

```bash
grep -rn "findUnique\|findFirst\|findMany\|update\|delete" apps/api/src --include=*.service.ts | grep -v "workspaceId\|scoped("
```

Every hit needs an explanation. Allowed exceptions: `memberships` queries by `userId` (user-level: list of workspaces, owned-limit) and `workspaces` by `id = ctx.workspaceId` (the tenant row itself).
