BEGIN;
-- AlterTable
ALTER TABLE "AutomationActionLog" ALTER COLUMN "occurredAt" SET DEFAULT (now() AT TIME ZONE 'UTC'::text);

-- AlterTable
ALTER TABLE "AutomationEnrollment" ALTER COLUMN "enrolledAt" SET DEFAULT (now() AT TIME ZONE 'UTC'::text);

-- AlterTable
ALTER TABLE "AutomationEvent" ALTER COLUMN "occurredAt" SET DEFAULT (now() AT TIME ZONE 'UTC'::text);

-- AlterTable
ALTER TABLE "AutomationExecution" ALTER COLUMN "dueAt" SET DEFAULT (now() AT TIME ZONE 'UTC'::text);

-- AlterTable
ALTER TABLE "AutomationWorkflow" ALTER COLUMN "createdAt" SET DEFAULT (now() AT TIME ZONE 'UTC'::text);

-- AlterTable
ALTER TABLE "AutomationWorkflowVersion" ALTER COLUMN "publishedAt" SET DEFAULT (now() AT TIME ZONE 'UTC'::text);

ALTER TABLE "AutomationEvent" ADD COLUMN "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'::text), ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0, ADD COLUMN "lastError" TEXT;
CREATE INDEX "AutomationEvent_processedAt_nextAttemptAt_occurredAt_id_idx" ON "AutomationEvent"("processedAt","nextAttemptAt","occurredAt",id);

CREATE OR REPLACE FUNCTION campaignos_automation_contact_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fields jsonb := '[]'::jsonb; key text;
BEGIN
 IF current_setting('campaignos.automation_action',true)='true' THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT 1 FROM "AutomationWorkflow" WHERE "workspaceId"=NEW."workspaceId" AND status='ACTIVE') THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
  INSERT INTO "AutomationEvent"(id,"workspaceId","contactId",type,source,"idempotencyKey",metadata) VALUES(gen_random_uuid()::text,NEW."workspaceId",NEW.id,'CONTACT_CREATED','CONTACT_DATABASE',gen_random_uuid()::text,'{}');
 ELSE
  FOREACH key IN ARRAY ARRAY['firstName','lastName','company','country','source','status','verificationStatus'] LOOP
   IF to_jsonb(OLD)->key IS DISTINCT FROM to_jsonb(NEW)->key THEN fields := fields || to_jsonb(key); END IF;
  END LOOP;
  FOR key IN SELECT jsonb_object_keys(COALESCE(OLD."customFields",'{}'::jsonb) || COALESCE(NEW."customFields",'{}'::jsonb)) LOOP
   IF OLD."customFields"->key IS DISTINCT FROM NEW."customFields"->key THEN fields := fields || to_jsonb('custom.'||key); END IF;
  END LOOP;
  IF jsonb_array_length(fields)>0 THEN
   INSERT INTO "AutomationEvent"(id,"workspaceId","contactId",type,source,"idempotencyKey",metadata) VALUES(gen_random_uuid()::text,NEW."workspaceId",NEW.id,'FIELD_CHANGED','CONTACT_DATABASE',gen_random_uuid()::text,jsonb_build_object('fields',fields));
  END IF;
 END IF;
 IF NEW.status='SUBSCRIBED' AND NEW."consentAt" IS NOT NULL AND NEW."consentAt"<=(NOW() AT TIME ZONE 'UTC') AND LENGTH(TRIM(COALESCE(NEW."consentSource",'')))>0 THEN
  IF TG_OP='INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
   INSERT INTO "AutomationEvent"(id,"workspaceId","contactId",type,source,"idempotencyKey",metadata) VALUES(gen_random_uuid()::text,NEW."workspaceId",NEW.id,'CONTACT_SUBSCRIBED','CONTACT_DATABASE',gen_random_uuid()::text,'{}');
  END IF;
 END IF;
 RETURN NEW;
END $$;
COMMIT;
