-- Automatic sending approval (owner decision 2026-12-22). Additive and nullable: existing rows keep their approval
-- state and nothing is approved by this migration. Set when a platform administrator revokes a workspace's approval.
-- One statement (a DO block) with a 5 second lock timeout, like every migration since 20261208120000.

DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

ALTER TABLE "WorkspaceSendingSetting" ADD COLUMN "platformApprovalRevokedAt" TIMESTAMP(3);

END
$migration$;
