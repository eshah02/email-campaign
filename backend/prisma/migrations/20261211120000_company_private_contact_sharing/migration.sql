-- Phase B (R-14): an employee's private contacts stay private unless that member explicitly shares them.
-- Sharing lets company admins see the contacts (read only) and lets admins or collaborators dispatch
-- the member's own campaigns to the member's private lists. Small company-only table; metadata-only change.
ALTER TABLE "CompanyMemberSettings" ADD COLUMN "contactsShared" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "contactsSharedAt" TIMESTAMP(3);
