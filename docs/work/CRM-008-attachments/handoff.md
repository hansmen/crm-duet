# CRM-008 handoff (backend-developer → QA ∥ code-reviewer ∥ security-reviewer)

Merged: PR #19 → main `d681485`.

Branch `feature/CRM-008-attachments`, not committed (orchestrator commits). Design: `design.md` (31 AC), ADR 0012 (now accepted), log: `log.md`.

Done (groups):
- **S0 CRM-041**: probe → H1 confirmed (tie of `created_at` to the ms, no race in `moveDealSql`); R1 test rebuilt to follow links; D10 / ADR 0010 amended.
- **DB**: `attachments` table (3 composite FKs, uploader SET NULL, 3 keyset indexes, 5 hand-written CHECKs), migration `20261219100000_add_attachments`, `resetDatabase`.
- **Storage** (`src/storage`): `StorageDriver`, `LocalDriver` (strict key regex, realpath prefix check, `O_NOFOLLOW`, atomic tmp+fsync+rename, 0600/0700), `S3Driver` (mock-tested only), DI tokens, `storageOptionsFromConfig`.
- **API** (`src/attachments`): POST (multipart, target in query), GET list / one / content (stream), DELETE (soft), POST restore; type by magic bytes + allowlist, name sanitising, quotas (count and bytes, deleted rows count), compensation `put → insert → delete on failure`.
- **Config**: `STORAGE_DRIVER`, `STORAGE_LOCAL_DIR`, `S3_*`, `ATTACHMENT_MAX_BYTES`, `QUOTA_ATTACHMENTS`, `QUOTA_ATTACHMENT_BYTES` (+ `.env.example`, `.gitignore` `apps/api/storage/`).

Checks: build ✔ · typecheck ✔ · lint ✔ (0 warnings) · test 1628 ✔ · test:e2e 1194 ✔ + 1 todo · db:drift ✔.

Deviations from design:
- `@types/multer` / `@types/content-disposition` not added: `content-disposition` 3.x ships its own types (`create`), and the `types` list of `tsconfig` hides the Express.Multer global, so the controller takes a small `UploadedFile` interface instead of `Express.Multer.File`.
- `memoryStorage` is not imported (`multer` is only a transitive dependency): the default of `MulterModule` without `dest`/`storage` is the in-memory storage.
- `S3Client` gets plain `requestHandler: { connectionTimeout, requestTimeout }` (not `NodeHttpHandler`, whose package is transitive).
- Production `STORAGE_LOCAL_DIR` must be absolute even for the default value, so a production start with the local driver must set it explicitly; the shared `valid` env of `env.schema.spec` now sets one.
- `expectDeletedInvisible` is not used (it needs PATCH); the soft-delete paths are asserted explicitly (AC18, AC20-AC22).
- Tests: `test/support/setup-test-env.ts` points the default `STORAGE_LOCAL_DIR` into `os.tmpdir()` for suites that build `AppModule` themselves.

## For reviewers (points worth a look)
- `LocalDriver` path safety and `S3Driver` key checks (`assertStorageKey` in every method); `attachmentKey` is the only key builder.
- Download headers (`StreamableFile` options + `X-Content-Type-Options`, CSP); the missing-object path is a plain 500 decided before headers.
- Quota is check-then-insert without lock (accepted, D10); memory per upload ≤ `ATTACHMENT_MAX_BYTES` (accepted R1).

## Fix round 1 (PR #19 reviews) — done
- **Security MAJOR (memory):** `UploadSlotsGuard` (route guard, runs before multer reads the body): `Content-Length` pre-check (missing 411, malformed 400, > max + 64 KiB 413), then per-user slots `ATTACHMENT_UPLOADS_PER_USER` (2, over: 429) and per-instance `ATTACHMENT_UPLOADS_PER_INSTANCE` (8, over: 503, both with `Retry-After`); the slot is released once on response `close` (also for an aborted request). ADR 0012 point 8. e2e `attachments-slots.e2e-spec.ts` (3rd parallel upload → 429, slot freed after an abort, instance limit, 411/413). `attachments-qa` parallel-quota test lifts the slots by env (it sends 10 parallel uploads of one user).
- **m1:** `S3Driver` throws `StorageError` (SDK `name` + HTTP status only); the service logs the same; ADR 0012 point 9. **m2:** CRM-043 added to BACKLOG (not implemented). **m3/M3:** stored size ≠ row size → 500 before headers, only the id logged.
- **M1:** R1 counts `deal_created` by filter instead of `rows[0]`. **M2:** a stream error before the first chunk → regular JSON 500 without the file's headers; after → `destroy` (checks `res.destroyed`); e2e for both. **M4:** the uploader view is read before `put` and the response is built from memory (no query after the insert). **M5:** third AC23 test is now restore ∥ restore (one 200, one 404) plus the 403 case.
- **Nits:** `path.isAbsolute` in env schema; directory `fsync` after `rename`; one `node:crypto` import; file-name filter is `\p{Cc}\p{Cf}` (so ZWJ/ZWNJ and soft hyphen are removed from names too); `S3Client.destroy()` on shutdown.
- Checks: build ✔ · typecheck ✔ · lint ✔ (0 warnings) · test 1633 ✔ · test:e2e 1267 ✔ + 1 todo · db:drift ✔.

## Deferred
- CRM-042 (purge of the trash after retention + sweep of orphans, needs the user's Q1), CRM-034 (remove `ws/<id>/` prefix on workspace deletion).
- S3 against a real/compatible bucket (smoke before production, M10); no antivirus (R5).
- Nits not done: Windows reserved names in file names; log lines of the upload use Nest `Logger` plain text.
- `dump.rdb` in the repository root may be modified by a local Redis: do not commit it.
- From the fix round: index on `attachments.uploader_id`; `ExpectedBucketOwner` / SSE on S3 calls; `O_NOFOLLOW` covers only the last path component (the key pattern keeps the rest safe); slot counters are per process (CRM-031 moves them to Redis); per-account upload byte rate (CRM-043).

## Fix round 2 (security re-review M1-r2, by the orchestrator)
- `UploadSlotsGuard`: refuses a request whose connection already closed before taking a slot, re-checks after attaching the `close` listener, and arms an absolute 60 s deadline for the body (`UPLOAD_BODY_TIMEOUT_MS`, cleared on request `end`) that destroys a slow request (m-r2-1, round 3 after the re-review: not an idle socket timeout). Unit spec `upload-slots.guard.spec.ts`.
- ADR 0012 point 8: the above plus the reverse-proxy requirement (buffer or forward `Content-Length`, else 411).
- Deferred: `LocalDriver.put` file-system errors are not wrapped in `StorageError` (absolute path may reach logs; low risk); `ExpectedBucketOwner`/explicit SSE for S3.
