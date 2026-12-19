# Backup and restore

Scope: the PostgreSQL database and, for `STORAGE_DRIVER=local`, the attachment directory. Redis holds only queue jobs and rate-limit
counters (reconstructable; password-reset jobs lost with Redis can be requested again by the user) and is not backed up.

## What is verified

`scripts/smoke-deploy.sh` runs the whole cycle on throw-away databases and is executed in CI (job `backup-restore`) on every PR:

1. create database `crm_smoke_*_src`, `prisma migrate deploy` (13 migrations at the time of writing);
2. start the built API (`NODE_ENV=production`, `node dist/main.js`), `/ready` and `/health` return 200;
3. create data through the API (2 accounts, 3 companies) and one file in the attachment directory;
4. `scripts/backup.sh`;
5. create database `crm_smoke_*_dst`, `scripts/restore.sh` into it; a second restore into the same targets is refused;
6. per-table row counts of all 17 tables and a checksum over users (including password hashes), companies and memberships are
   identical; the attachment file is byte-identical; `prisma migrate status` reports the schema as up to date;
7. start the API against the restored database: `/ready` returns 200, a restored account can log in, and the companies are listed.

Both databases are dropped at the end (only names matching `crm_smoke_*` are ever dropped). Not verified: restore on a different
PostgreSQL major version, a multi-gigabyte database, S3 attachments, and restore on a real production host.

## Backup

```bash
DATABASE_URL=postgresql://crm:***@db-host:5432/crm \
STORAGE_LOCAL_DIR=/var/lib/crm/attachments \
scripts/backup.sh /backups/crm-$(date -u +%Y%m%dT%H%M%SZ)
```

Output directory (must be new or empty, files are mode 600): `db.dump` (`pg_dump -Fc`), `attachments.tar.gz` (local storage only),
`MANIFEST.txt` (sha256 checksums) and `backup.info`. The `pg_dump` client must have the same or a newer major version than the
server. Passwords are passed through `PGPASSWORD` derived from the URL inside the script; they never appear on a command line.

Docker: run the script from a host that can reach the database, or `docker compose exec postgres pg_dump -Fc ...` and archive the
`attachments` volume. Store backups off the host and encrypt them: the dump contains password hashes and all customer data.
Take a backup before every production migration. Suggested schedule: daily database backup, retention per your policy
(for example 7 daily + 4 weekly); test a restore at least monthly with the smoke script or by hand.

## Restore

```bash
createdb -h db-host -U admin crm_restored                      # an EMPTY database, created by you
RESTORE_DATABASE_URL=postgresql://crm:***@db-host:5432/crm_restored \
scripts/restore.sh /backups/crm-20261219T120000Z /var/lib/crm/attachments
```

Safety rules built into `restore.sh`: the target must be named explicitly in `RESTORE_DATABASE_URL` (`DATABASE_URL` is never used as a
fallback); checksums are verified first; a database that already contains tables, or a non-empty attachment directory, is refused.
To replace a production database, restore into a new database, run `prisma migrate deploy` (a no-op for a
current backup, required if the backup is older than the code), then point the API's `DATABASE_URL` at it.

After a restore, sessions and refresh tokens from the backup are valid again (they are part of the data); revoke them if the backup
is being used after a security incident. Queue jobs in Redis are not restored.

## S3 attachments

The scripts do not copy S3 objects. Protect the bucket with the provider's tools: enable **versioning**, and replicate to a second
bucket/region (or use the provider's backup service). Database rows and objects must be restorable to a consistent point in time:
the safe order is restore the database from a backup taken at time T, and keep bucket versions at least until T. Objects that
exist in the bucket without a row are orphans and are handled by the sweep (CRM-042, dry-run by default).
