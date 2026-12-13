# Company Campaign Sending: Database Architecture

- **Revision 2.** Proposal only. **No migration has been created.**
- **Conventions (existing schema):**
  - UUID IDs;
  - `workspaceId` on every tenant row;
  - `@@unique([id, workspaceId])`;
  - composite foreign keys `(xId, workspaceId)`;
  - `version` for optimistic concurrency;
  - soft states for anything audit-relevant.

## 1. ERD
```mermaid
erDiagram
  Workspace ||--o| CompanyProfile : "kind=COMPANY"
  Workspace ||--o| CompanySendingPolicy : has
  Workspace ||--o{ CompanyEntitlementGrant : "access source"
  Workspace ||--o{ Membership : has
  Membership ||--o| CompanyMemberSettings : "employee flags/quotas"
  Workspace ||--o{ SendingDomain : "Domain Connection (EXISTS)"
  SendingDomain ||--o| ManagedSendingDomain : "provider records (EXISTS)"
  SendingDomain ||--o{ SenderAddress : "identities (EXISTS)"
  SenderAddress ||--o{ SenderGrant : "assignment (EXISTS)"
  Workspace ||--o{ CompanyGroup : "optional (OD-3)"
  CompanyGroup ||--o{ CompanyGroupMember : has
  Workspace ||--o{ Campaign : has
  Campaign ||--o{ CampaignAssignment : has
  Workspace ||--o{ Segment : "recipient lists (EXISTS)"
  CampaignSendJob }o--|| Campaign : "actorUserId (EXISTS)"
```

## 2. New tables [NEW]
| Model | Columns | Constraints |
|---|---|---|
| **CompanyProfile** | `workspaceId` (PK, FK cascade), `legalName`, `website`, `postalAddress`, `defaultReplyTo?`, `version`, timestamps | 1:1 with Workspace |
| **CompanySendingPolicy** | `workspaceId` (PK), `defaultVisibility` (PRIVATE, GROUP or COMPANY), `defaultCanSend=true`, `defaultRequiresApproval=false` (D-C3, migration `20261213120000`; were `false`/`true` before Phase C finalization), `defaultDailyQuota?`, `defaultMonthlyQuota?`, `companyDailyLimit?`, `employeeGmailAllowed=false`, `version` | Company limits are at most the entitlement limit (validated in service) |
| **CompanyMemberSettings** | `workspaceId`, `userId` (PK both; FK `(workspaceId, userId)` → Membership, cascade), `canSend`, `requiresApproval`, `canSchedule`, `canImportRecipients`, `dailyQuota?`, `monthlyQuota?`, `updatedBy`, `version` | Written only by Company Admin endpoints |
| **CompanyEntitlementGrant** | `id`, `workspaceId`, `source` (`INTERNAL_PREVIEW` now; `PLAN` reserved for Phase D), `features String[]`, `maxEmployees?`, `maxDomains?`, `dailySendLimit?`, `monthlySendLimit?`, `grantedBy`, `reason`, `startsAt`, `expiresAt`, `revokedAt?`, `revokedBy?` | Partial index on active grants; only platform administrators write `INTERNAL_PREVIEW` rows; **never** a `Subscription` row |
| **CompanyContactLock**, **CompanyContactLockItem** (D-C6, migration `20261214120000`) | Lock: `id` (also the `ownerKey` of the locked contacts and lists), `workspaceId` (FK cascade), `formerUserId`, `formerName`, `removedBy`, `lockedAt`, `contacts`, `lists`, `status` (LOCKED or RELEASED), `releasedBy?`, `releasedTo?`, `releasedAt?`, `releasedContacts?`, `keptContacts?`; D-C6-A (migration `20261215120000`): `duplicatesResolvedBy?`, `duplicatesResolvedAt?`, `resolvedContacts?`, `mergedContacts?`. Item: `(lockId, contactId)` PK, FK cascade to the lock; D-C6-A adds `outcome?` (RELEASED or MERGED), `mergedInto?` (the receiver's contact id), `resolvedAt?` | Private contacts of a removed member who did not share them. Only the Owner releases them. The items are the record of every affected contact and are kept after release |
| **CampaignAssignment** | `id`, `workspaceId`, `campaignId`, `userId`, `role` (COLLABORATOR or REVIEWER), `assignedBy`, `createdAt`, `removedAt?` | Composite foreign keys; `@@unique([campaignId, userId])` |
| **CompanyGroup**, **CompanyGroupMember** (optional, OD-3) | Group: `id`, `workspaceId`, `name`, `archivedAt?`. Member: `groupId`, `userId`, `workspaceId`. | Used for identity assignment to many employees, and GROUP visibility |

**Domains need no new table.** Domain Connection reuses:
- `SendingDomain` (ownership token, status, `dnsEvidence`, `lastCheckedAt`, `dnsVerifiedAt`);
- `ManagedSendingDomain` (provider records and phase).

That is the "store domain configuration centrally" requirement, already scoped per workspace.

## 3. Changes to existing tables [MODIFY], all additive
| Table | Change | Backfill and default |
|---|---|---|
| `Workspace` | `kind` (INDIVIDUAL or COMPANY), default INDIVIDUAL | Existing rows become INDIVIDUAL |
| `Campaign` | `ownerUserId?`, `visibility` (PRIVATE, GROUP or COMPANY), `groupId?` | Existing rows: `ownerUserId` stays null (no backfill; confirmed by `scripts/ops/upgrade-check.cjs`, 2026-12-13); visibility COMPANY (all members, today's behaviour). They are not company workspaces, so the new rules do not apply to them anyway. |
| `Segment` (recipient lists) | `ownerUserId?`, `visibility` (PRIVATE or COMPANY) | Existing rows become COMPANY |
| `Contact` | `ownerKey` (member user id for company contacts; `''` elsewhere); unique key becomes `(workspaceId, normalizedEmail, ownerKey)` (Phase A completion, see [07-company-contacts.md](07-company-contacts.md)) | Existing rows get `''`; the new key accepts exactly the rows the old one did |
| `CompanySendingPolicy` | `personContactLimit?` | null (no company limit) |
| `SenderGrant` | Optional `groupId` (only if OD-3 groups are approved) | none |
| `Suppression` | `addedBy?` (D-C7, migration `20261215120000`): user id of the member who added a manual entry, set on create only. Used only to decide who may see the address | null for every existing row (entries added before D-C7 are visible to a person only through their own or shared contacts) |
| `SendingDomain` | none required. Optional `connectionStatusCache` for the simplified status, if computing it per request proves slow. | none |

## 4. Entitlement data model and future plans
```
EntitlementService.resolve(workspaceId) →
  { active, source: 'NONE'|'INTERNAL_PREVIEW'|'PLAN',
    features: ['company.access','company.domains','company.identities','company.employees','company.sending', ...],
    maxEmployees, maxDomains, dailySendLimit, monthlySendLimit, expiresAt }
```
| Source | Status | Notes |
|---|---|---|
| `INTERNAL_PREVIEW` | Now, Phase A | A `CompanyEntitlementGrant` row, issued by a platform administrator for named development, test or pilot companies |
| `PLAN` | Phase D | Derived from `Subscription` and `Plan` (existing tables, extended in Phase D) or from new entitlement tables. Only the resolver changes; **no callers change.** |

**Combination rule:**
- Limits are `min(entitlement, company policy, member settings, existing workspace sending settings, platform controls)`.
- An entitlement can never bypass production holds, platform approval, consent or suppression.

## 5. Migration and backfill strategy
1. **Migration A (additive):** new tables plus defaulted columns. Code paths are dormant behind `COMPANY_MODULE_ENABLED=false`.
2. **Backfill:** `Campaign.ownerUserId` from `createdBy`. Idempotent and batched, with read-only checks before and after, and owner approval for production.
3. **Releases:** enable on staging, then for internal preview grants in production (owner approval), then for plan holders after Phase D.
4. **Rollback:** switch off. No destructive down-migrations.
5. **Approval:** each migration ships through the existing `prisma migrate deploy` pre-deploy step and needs its own approval.
