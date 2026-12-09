BEGIN;

-- PostgreSQL delivers NOTIFY messages only after the originating transaction commits.
CREATE FUNCTION taskflow_realtime_signal() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'ProjectActivity' THEN
    PERFORM pg_notify('taskflow_realtime', json_build_object(
      'kind', 'project', 'orgId', NEW."organizationId", 'projectId', NEW."projectId",
      'action', NEW."action", 'resourceId', NEW."resourceId"
    )::text);
  ELSIF TG_TABLE_NAME = 'InAppNotification' THEN
    IF TG_OP = 'DELETE' THEN
      PERFORM pg_notify('taskflow_realtime', json_build_object(
        'kind', 'notification', 'orgId', OLD."organizationId", 'userId', OLD."recipientId"
      )::text);
    ELSE
      PERFORM pg_notify('taskflow_realtime', json_build_object(
        'kind', 'notification', 'orgId', NEW."organizationId", 'userId', NEW."recipientId"
      )::text);
    END IF;
  ELSIF TG_TABLE_NAME = 'OrganizationMember' THEN
    PERFORM pg_notify('taskflow_realtime', json_build_object(
      'kind', 'membership', 'orgId', OLD."organizationId", 'userId', OLD."userId"
    )::text);
  ELSE
    PERFORM pg_notify('taskflow_realtime', json_build_object(
      'kind', 'session', 'sessionId', COALESCE(NEW."id", OLD."id")
    )::text);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER taskflow_activity_signal AFTER INSERT ON "ProjectActivity"
  FOR EACH ROW EXECUTE FUNCTION taskflow_realtime_signal();
CREATE TRIGGER taskflow_notification_signal AFTER INSERT OR UPDATE OR DELETE ON "InAppNotification"
  FOR EACH ROW EXECUTE FUNCTION taskflow_realtime_signal();
CREATE TRIGGER taskflow_membership_signal AFTER DELETE ON "OrganizationMember"
  FOR EACH ROW EXECUTE FUNCTION taskflow_realtime_signal();
CREATE TRIGGER taskflow_session_signal AFTER UPDATE OF "revokedAt" ON "RefreshSession"
  FOR EACH ROW WHEN (OLD."revokedAt" IS NULL AND NEW."revokedAt" IS NOT NULL)
  EXECUTE FUNCTION taskflow_realtime_signal();
CREATE TRIGGER taskflow_session_delete_signal AFTER DELETE ON "RefreshSession"
  FOR EACH ROW EXECUTE FUNCTION taskflow_realtime_signal();

COMMIT;
