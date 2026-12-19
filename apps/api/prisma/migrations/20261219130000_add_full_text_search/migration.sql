-- Full-text search (CRM-045, ADR 0013): a tsvector column per searchable table, a GIN index, and a trigger that keeps
-- the column current. Hand-edited: Prisma emits only the plain `tsvector` column and the GIN indexes. A GENERATED ...
-- STORED column was tried first (the design's D1) and rejected: Prisma 7 `db:drift` reports the generation expression
-- as a changed column default (risk R1), so the fallback of the design is used (trigger, drift-blind; schema.int-spec
-- checks the trigger functions and triggers). The 'simple' regconfig is always spelled out.
-- The triggers fire on INSERT and on UPDATE OF the indexed columns only (a soft delete / restore / other update does
-- not recompute the vector). The backfill re-assigns each indexed column to itself, which fires the trigger once per row.
-- Do not drop the functions or triggers in a later migration.
-- The backfill rewrites every row and CREATE INDEX is not CONCURRENTLY (Prisma runs the file in a transaction): fine at
-- this project's scale, see docs/work/CRM-045-full-text-search/perf.md for the measured time.

-- AlterTable
ALTER TABLE "companies" ADD COLUMN     "search_vector" tsvector;

-- AlterTable
ALTER TABLE "contacts" ADD COLUMN     "search_vector" tsvector;

-- AlterTable
ALTER TABLE "deals" ADD COLUMN     "search_vector" tsvector;

-- Trigger functions (weights A > B > C > D, ADR 0013)
CREATE FUNCTION "companies_search_vector_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."search_vector" :=
    setweight(to_tsvector('simple'::regconfig, NEW."name"), 'A') ||
    setweight(to_tsvector('simple'::regconfig, translate(coalesce(NEW."website", ''), '/:.-_', '     ') || ' ' || coalesce(NEW."industry"::text, '')), 'B') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(NEW."notes", '')), 'D');
  RETURN NEW;
END
$$;

CREATE FUNCTION "contacts_search_vector_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."search_vector" :=
    setweight(to_tsvector('simple'::regconfig, coalesce(NEW."first_name", '') || ' ' || coalesce(NEW."last_name", '')), 'A') ||
    setweight(to_tsvector('simple'::regconfig, translate(coalesce(NEW."email"::text, ''), '@.+_-', '     ')), 'B') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(NEW."job_title", '')), 'C') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(NEW."notes", '')), 'D');
  RETURN NEW;
END
$$;

CREATE FUNCTION "deals_search_vector_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."search_vector" :=
    setweight(to_tsvector('simple'::regconfig, NEW."title"), 'A') ||
    setweight(to_tsvector('simple'::regconfig, coalesce(NEW."notes", '')), 'D');
  RETURN NEW;
END
$$;

-- Triggers
CREATE TRIGGER "companies_search_vector_trg" BEFORE INSERT OR UPDATE OF "name", "website", "industry", "notes" ON "companies"
  FOR EACH ROW EXECUTE FUNCTION "companies_search_vector_update"();

CREATE TRIGGER "contacts_search_vector_trg" BEFORE INSERT OR UPDATE OF "first_name", "last_name", "email", "job_title", "notes" ON "contacts"
  FOR EACH ROW EXECUTE FUNCTION "contacts_search_vector_update"();

CREATE TRIGGER "deals_search_vector_trg" BEFORE INSERT OR UPDATE OF "title", "notes" ON "deals"
  FOR EACH ROW EXECUTE FUNCTION "deals_search_vector_update"();

-- Backfill: assigning an indexed column to itself fires the trigger, which computes the vector (no second copy of the expressions)
UPDATE "companies" SET "name" = "name";
UPDATE "contacts" SET "first_name" = "first_name";
UPDATE "deals" SET "title" = "title";

-- CreateIndex
CREATE INDEX "companies_search_vector_idx" ON "companies" USING GIN ("search_vector");

-- CreateIndex
CREATE INDEX "contacts_search_vector_idx" ON "contacts" USING GIN ("search_vector");

-- CreateIndex
CREATE INDEX "deals_search_vector_idx" ON "deals" USING GIN ("search_vector");
