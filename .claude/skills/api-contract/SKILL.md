---
name: api-contract
description: REST contract checklist for CRM API resources — /v1 paths, Zod request and response schemas, status codes, paginated envelope, error format, Swagger. Use for solution-architect and backend-developer. Reference resources are companies and contacts.
---

# API contract

Reference implementations: `apps/api/src/companies/` (CRM-007) and `apps/api/src/contacts/` (CRM-036). Their `*.schemas.ts`, `*.controller.ts` and `*.service.ts` are the templates.

## 1. Project-wide rules

- Prefix `/v1/...` (URI versioning). `/health` and `/ready` are version-neutral.
- Resources are plural, kebab-case. Workspace-scoped resources live at `/v1/workspaces/:workspaceId/<res>` (ADR 0004). Nested: `/v1/workspaces/:workspaceId/companies/:companyId/...` only when the parent really owns the child; otherwise use a filter (`?companyId=`).
- Workspace list and create: `GET|POST /v1/workspaces`.
- `Cache-Control: no-store` is set for all responses in `setupApp` (`apps/api/src/setup-app.ts`). Do not add per-route headers for it.
- Status codes:
  - 200: GET, PATCH.
  - 201: POST with body.
  - 204: DELETE (`@HttpCode(204)`).
  - 200 with the view: `POST /:id/restore` (`@HttpCode(200)`, see `contacts.controller.ts`).
  - 400: validation.
  - 401: no or bad session.
  - 403: insufficient role (`Insufficient role`).
  - 404: unknown, foreign, deleted, malformed id; foreign workspace (`Workspace not found`).
  - 409: conflict (partial unique index, see `tenant-isolation` section 5).
- Errors always use the `AllExceptionsFilter` shape: `{ statusCode, error, message, path, timestamp }`. Use Nest exceptions (`NotFoundException('Company not found')`, `ConflictException('...')`); do not return ad-hoc bodies.
- Dates: ISO 8601 UTC strings. IDs: UUID (lower case). Never expose `passwordHash`, `deletedAt` (as a column; `deletedAt: null` in a view is fine), `workspaceId` of another tenant, or raw Prisma objects. Map to a view type in the service (`toView`).
- Text fields are plain text (ADR 0001 / CRM-006 rules): the API stores and returns them verbatim after trim; only Cc and Cf (except ZWJ/ZWNJ) are rejected. The client must escape on output. CSV export must neutralise cells starting with `=`, `+`, `-`, `@`.

## 2. Lists (ADR 0005)

- Query: `PaginationQuery` from `apps/api/src/common/pagination.ts` (`limit` 1..100, default 20; `offset` 0..1 000 000, default 0; out of range → 400). Spread it into the resource query schema, e.g. `ListContactsQuery`.
- Response: `pageOf(View)` → `{ items, total, limit, offset }`. `limit` and `offset` echo the applied values. Type: `Page<T>`.
- Stable order: the requested sort plus a unique column last (`id`). Sort keys are an allow-list (`CONTACT_SORTS`); a repeated sort parameter is a 400.
- Search `q`: `queryText(max)` from `src/common/text.ts` (empty → no filter, repeated → 400) and `escapeLike` from `src/common/escape-like.ts` for `contains` (`%`, `_`, `\` are escaped).
- Trash: `GET ...?deleted=only` (admin or owner only; the service returns 403 `Insufficient role` for members). Document the 403 in Swagger.
- Reference: `GET /v1/workspaces/:workspaceId/companies` and `GET /v1/workspaces/:workspaceId/contacts`.

## 3. Zod schemas (request and response)

- File: `apps/api/src/<res>/<res>.schemas.ts`. Each field: a named shared schema when reused (`PersonName = plainText({ max: 100 })`, `Email` from `src/common/email.ts`, `UuidField` for refs). Do not repeat raw `z.string()` rules.
- Bodies: `z.object({...})`. Unknown keys are stripped; `id`, `workspaceId`, `deletedAt`, `createdAt`, `updatedAt` and nested relations are never in the schema (test T6).
- Create body: `.prefault({} as never)` so an empty body gives a 400 that names the first required field.
- Update body: every field `optional(...)` (`nullable().optional()`): absent = no change, `null` = clear, a value = set. Required fields reject `null` (400). Refine that at least one updatable key is present; `UPDATABLE` tuple is the whitelist the service uses.
- Query: `z.object({ ...PaginationQuery.shape, ... })` or `.extend`. Sort and order are enums; repeats are 400.
- Response schemas: `CompanyView` / `ContactView` types and `pageOf(View)` for lists. Keep them next to the request schemas; Swagger reads them.
- Wire-up: `@Body({ schema: CreateContactBody }) body: CreateContactBody`, `@Query({ schema: ListContactsQuery }) query: ...`, `@Param('contactId', CONTACT_ID)` where `CONTACT_ID = new UuidOrNotFoundPipe('Contact not found')`.
- Tests per schema: `*.schemas.spec.ts` (valid, invalid, edge code points, control and invisible chars).

## 4. Design table (design.md)

```markdown
| Метод | Шлях | Роль | Запит | Відповідь | Помилки |
| POST | /v1/workspaces/:workspaceId/contacts | member+ | CreateContactBody | 201 ContactView | 400, 401, 404, 409 |
| GET | /v1/workspaces/:workspaceId/contacts | member+ (`deleted=only`: admin+) | ListContactsQuery | 200 Page<ContactView> | 400, 401, 403, 404 |
| POST | /v1/workspaces/:workspaceId/contacts/:contactId/restore | admin+ | — | 200 ContactView | 401, 403, 404, 409 |
```

Write the design table in English for the repo docs. Each row must list every status the handler can return, including 401, 403 and 404 for a foreign workspace.

## 5. Swagger

- Controller: `@ApiTags('<res>')`. Each route: `@ApiOperation({ summary })`; one `@ApiOkResponse` / `@ApiCreatedResponse` / `@ApiNoContentResponse` plus `@ApiBadRequestResponse`, `@ApiUnauthorizedResponse`, `@ApiForbiddenResponse` (when `@MinRole`), `@ApiNotFoundResponse`, `@ApiConflictResponse` (when there is a unique index).
- Params: `@ApiParam({ name, format: 'uuid', description })`; say that a malformed id is a 404.
- Do not use `@ApiExcludeController` or `@ApiExcludeEndpoint` on workspace routes (`workspace-routes.e2e-spec.ts` checks this).
- Verify: `curl` `/docs-json` (or run the e2e) and confirm the new paths, the `Page` envelope and the error responses.

## 6. Checklist before handoff

- [ ] Path under `/v1/workspaces/:workspaceId/<res>`, guard and `@MinRole` set (see `tenant-isolation`).
- [ ] Every status in the design table is reachable and tested (e2e).
- [ ] List uses `PaginationQuery` and `pageOf`; sorts are an allow-list with a unique tiebreaker.
- [ ] No internal fields in responses; views are built by a mapper.
- [ ] Text fields use shared text schemas; CSV (if any) neutralises formulas.
- [ ] Swagger documents every code; `/docs-json` shows the routes.
