-- Additive: explicit personal/shared mailbox classification and user-bound personal confirmation.
-- Nullable columns only; existing rows stay unclassified (NULL) and are not modified.
-- AlterTable
ALTER TABLE "SenderAddress" ADD COLUMN     "assignedUserId" TEXT,
ADD COLUMN     "classificationNote" TEXT,
ADD COLUMN     "classifiedAt" TIMESTAMP(3),
ADD COLUMN     "classifiedByUserId" TEXT,
ADD COLUMN     "classifiedEmail" TEXT,
ADD COLUMN     "confirmationUserId" TEXT,
ADD COLUMN     "mailboxType" TEXT,
ADD COLUMN     "ownerConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "ownerConfirmedByUserId" TEXT,
ADD COLUMN     "ownerConfirmedEmail" TEXT;


-- Consistency (all hold for existing rows, whose new columns are NULL).
ALTER TABLE "SenderAddress" ADD CONSTRAINT "SenderAddress_mailboxType_check" CHECK ("mailboxType" IS NULL OR "mailboxType" IN ('PERSONAL', 'SHARED'));
ALTER TABLE "SenderAddress" ADD CONSTRAINT "SenderAddress_mailbox_assignment_check" CHECK (("mailboxType" IS DISTINCT FROM 'PERSONAL' OR "assignedUserId" IS NOT NULL) AND ("mailboxType" IS DISTINCT FROM 'SHARED' OR "assignedUserId" IS NULL) AND ("mailboxType" IS NOT NULL OR "assignedUserId" IS NULL));
ALTER TABLE "SenderAddress" ADD CONSTRAINT "SenderAddress_mailbox_classified_check" CHECK (("mailboxType" IS NULL) = ("classifiedEmail" IS NULL));
-- Owner confirmation: a named confirming user only for a PERSONAL mailbox and only its assignee;
-- shared confirmation records the address and time without a user.
ALTER TABLE "SenderAddress" ADD CONSTRAINT "SenderAddress_owner_confirmation_check" CHECK (("ownerConfirmedEmail" IS NULL) = ("ownerConfirmedAt" IS NULL) AND ("ownerConfirmedByUserId" IS NULL OR ("mailboxType" = 'PERSONAL' AND "ownerConfirmedByUserId" = "assignedUserId" AND "ownerConfirmedEmail" IS NOT NULL)));
-- A member-bound confirmation is always attached to a pending token.
ALTER TABLE "SenderAddress" ADD CONSTRAINT "SenderAddress_confirmation_user_check" CHECK ("confirmationUserId" IS NULL OR "confirmationHash" IS NOT NULL);
