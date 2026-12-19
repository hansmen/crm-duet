-- CRM-048 S0 (CRM-046 deferrals): no schema (table) change, functions and triggers only.

-- ---------------------------------------------------------------------------------------------------------------------
-- audit_events is append-only (UPDATE is already refused); DELETE and TRUNCATE are now refused too, except:
--   * the retention job and the test-database reset, which run `SET LOCAL crm.audit_purge = 'on'` (set_config(.., true));
--   * the FK cascade of a deleted workspace (a row DELETE fired from inside another trigger: pg_trigger_depth() > 1).
-- This guards against bugs in application code, not against a database superuser (known limitation, CRM-049).
-- ---------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION "crm_audit_events_guard_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('crm.audit_purge', true) = 'on' OR pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_events can only be purged by the retention job' USING ERRCODE = 'restrict_violation';
END
$$;

CREATE FUNCTION "crm_audit_events_guard_truncate"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('crm.audit_purge', true) = 'on' THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'audit_events can only be purged by the retention job' USING ERRCODE = 'restrict_violation';
END
$$;

CREATE TRIGGER "crm_audit_events_no_delete" BEFORE DELETE ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION "crm_audit_events_guard_delete"();
CREATE TRIGGER "crm_audit_events_no_truncate" BEFORE TRUNCATE ON "audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION "crm_audit_events_guard_truncate"();

-- ---------------------------------------------------------------------------------------------------------------------
-- stages: a position-only change (reorder) must not even run crm_audit_row (to_jsonb of both rows), so the update
-- trigger is separate and fires only when an audited column changed.
-- ---------------------------------------------------------------------------------------------------------------------
DROP TRIGGER "crm_audit_stages" ON "stages";

CREATE TRIGGER "crm_audit_stages_insert" AFTER INSERT ON "stages" FOR EACH ROW
  EXECUTE FUNCTION "crm_audit_row"('stage', 'id', 'workspace_id', 'pipeline_id', 'name', 'type', 'deleted_at');
CREATE TRIGGER "crm_audit_stages_update" AFTER UPDATE ON "stages" FOR EACH ROW
  WHEN ((OLD."name", OLD."type", OLD."deleted_at", OLD."pipeline_id") IS DISTINCT FROM (NEW."name", NEW."type", NEW."deleted_at", NEW."pipeline_id"))
  EXECUTE FUNCTION "crm_audit_row"('stage', 'id', 'workspace_id', 'pipeline_id', 'name', 'type', 'deleted_at');
