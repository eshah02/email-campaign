-- Run manually only after an authorized operator verifies that this console is
-- the database linked to the active backend. No URLs, credentials or row IDs.
-- Results are aggregate counts / non-secret metadata only. Never sends mail.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';

SELECT current_database() AS database_name,
       current_setting('server_version') AS server_version,
       inet_server_port() AS server_port;

SELECT count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS completed_migrations,
       count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS unfinished_migrations
FROM public._prisma_migrations;

-- Highest priority: already-armed external backlog and future jobs. A global
-- enable can release due PREPARING/QUEUED/RUNNING jobs if all other gates pass.
SELECT mode, state, count(*) AS jobs,
       count(*) FILTER (WHERE "dueAt" <= CURRENT_TIMESTAMP) AS due_jobs,
       count(*) FILTER (WHERE "dueAt" > CURRENT_TIMESTAMP) AS future_jobs
FROM public."CampaignSendJob"
WHERE state IN ('PREPARING','QUEUED','RUNNING','PAUSED')
GROUP BY mode, state ORDER BY mode, state;

SELECT j.mode, r.state, count(*) AS recipients
FROM public."CampaignRecipient" r
JOIN public."CampaignSendJob" j ON j.id = r."jobId"
WHERE j.state IN ('PREPARING','QUEUED','RUNNING','PAUSED')
GROUP BY j.mode, r.state ORDER BY j.mode, r.state;

SELECT "smtpEnabled", suspended, count(*) AS workspaces
FROM public."WorkspaceSendingSetting"
GROUP BY "smtpEnabled", suspended ORDER BY "smtpEnabled", suspended;

SELECT count(*) FILTER (WHERE suspended) AS suspended_platform_controls
FROM public."PlatformSendingControl" WHERE id = 'global';

-- The screenshot and typed name may differ in spelling/spacing. If matches is
-- not exactly one, do not infer campaign-specific results. Refine the lookup
-- privately with the operator; do not share IDs or personal records.
WITH target AS (
  SELECT * FROM public."Campaign"
  WHERE "deletedAt" IS NULL
    AND regexp_replace(lower(name), '[^a-z0-9]', '', 'g') IN ('ramin7','ranim7')
), single_target AS (
  SELECT * FROM target WHERE (SELECT count(*) FROM target) = 1
)
SELECT (SELECT count(*) FROM target) AS matching_campaigns,
       count(*) FILTER (WHERE c.status NOT IN ('APPROVED','SCHEDULED')) AS not_dispatch_approved,
       count(*) FILTER (WHERE a.id IS NULL) AS missing_current_approved_revision,
       count(*) FILTER (WHERE s.id IS NULL OR r.id IS NULL) AS missing_sender_connection,
       count(*) FILTER (WHERE coalesce(trim(c."senderName"),'') = '' OR coalesce(trim(s."postalAddress"),'') = '') AS missing_sender_identification,
       count(*) FILTER (WHERE NOT coalesce(settings."smtpEnabled",false)) AS workspace_smtp_not_enabled,
       count(*) FILTER (WHERE r.mode = 'SMTP' AND (r.status <> 'CONNECTED' OR r."testedVersion" IS DISTINCT FROM r.version OR r."lastSuccessAt" IS NULL OR r."lastSuccessAt" < CURRENT_TIMESTAMP - INTERVAL '24 hours')) AS smtp_test_not_current,
       count(*) FILTER (WHERE r.mode = 'SMTP' AND (s."verificationStatus" <> 'MAILBOX_CONFIRMED' OR s."verifiedAt" IS NULL OR s."confirmedRelayVersion" IS DISTINCT FROM r.version)) AS mailbox_confirmation_not_current
FROM single_target c
LEFT JOIN public."CampaignRevision" v ON v."campaignId" = c.id AND v.version = c.version
LEFT JOIN LATERAL (
  SELECT id FROM public."CampaignApproval"
  WHERE "workspaceId" = c."workspaceId" AND "campaignId" = c.id AND "revisionId" = v.id AND status = 'APPROVED'
  LIMIT 1
) a ON true
LEFT JOIN public."SenderAddress" s ON s.id = c."senderAddressId" AND s."workspaceId" = c."workspaceId"
LEFT JOIN public."SmtpRelayConnection" r ON r.id = s."relayId" AND r."workspaceId" = c."workspaceId"
LEFT JOIN public."WorkspaceSendingSetting" settings ON settings."workspaceId" = c."workspaceId";

ROLLBACK;
