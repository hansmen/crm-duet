# CRM-039 — QA report (@qa-engineer, 2026-12-17)

**Verdict: pass (APPROVED).** Head b097cc8, economy mode: the full suite was run by the executor, the arbiter is CI.
I ran only my new file and the concurrency int-spec: **14/14 green** (5 new e2e + 9 existing int).

## Matrix 30 AC → tests
Mapping follows design §8; all 30 AC have a test (files: `activities.e2e-spec.ts`, `activities-isolation.e2e-spec.ts`,
`activities-concurrency.int-spec.ts`, `schema.int-spec.ts`, unit specs). Risky spots checked by reading the tests:

| Risk | Covered by |
| --- | --- |
| exactly one event on create/move; none on no-op / 4xx | e2e AC3.1, AC3.2 (no-op, 404, 409), qa (400 move); int I-A |
| `fromStage` correct on move ∥ move | int R1 (chain `to[i] = from[i+1]`), R1 same-stage, R2 move ∥ PATCH contact |
| contact/company feed sees events of their deals | e2e AC3.1, D12 (deleted deal → `deal: null`); qa (also after delete) |
| cursor: stable, bad → 400, B cursor in A | e2e AC4.4/4.5; isolation T4; qa (hostile values, cross-target/mode cursor) |
| note rights, immutable events → 409 | e2e AC2.2–2.5; isolation T7 |
| deleted/foreign target → empty page; T5 | e2e AC4.2; isolation T4, T5 (multi-workspace actor, composite FK) |

## Added: `apps/api/test/activities-qa.e2e-spec.ts` (5 tests)
1. error envelope `{statusCode,error,message,path,timestamp}` on 400/403/404/409;
2. body limit counts code points (5000 emoji ok / 5001 → 400), ZWJ/newline/tab kept, whitespace PATCH → 400;
3. trash (`deleted=only`) for contact and company feeds, paging, restore returns the note to its old position;
4. hostile well-formed cursors (year 0001/9999/+275760, offset, date-only) → 200/400, never 500; cursor of one target/mode used on another;
5. events visible in deal/contact/company feeds; deal delete keeps events with `deal: null`; 400 move writes no event.

## Defects
None. Observation (info, not a defect): cursor `t` is accepted only for years 1900–2999 (intended; `decodeCursor`), others → 400.

## Evidence (M7, one scenario) — branch `evidence`, folder `CRM-039-M7/`
API built from b097cc8 on :3100 against dev DB `crm`; Origin on every call; tokens masked. QA data (`qa+…crm039@…`) removed afterwards.
Base: https://github.com/hansmen/crm-duet/blob/evidence/CRM-039-M7/

| File | Shows |
| --- | --- |
| 01-company-contact.png | register → company → contact |
| 02-pipeline-stages.png | default Sales pipeline and stages |
| 03-create-deal.png | deal with amount/currency/contact/company |
| 04-move-deal.png | two moves + no-op move (AC3.2) |
| 05-task-on-deal.png | task on the deal with assignee |
| 06-create-note.png | note (AC1.1) |
| 07-deal-feed.png | deal feed: note, 2× deal_stage_changed, deal_created (AC3, AC4.3) |
| 08-contact-feed-page1.png | contact feed page 1 + nextCursor (AC4.4) |
| 09-feed-errors.png | page 2 by the same cursor, bad cursor 400, two targets 400 (AC4.1, 4.5) |
| 90-swagger-ui.png | Swagger with all M7 sections (pipelines, stages, deals, tasks, activities) |
