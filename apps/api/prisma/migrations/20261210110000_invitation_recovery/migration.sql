BEGIN;

CREATE TYPE "InvitationEmailStatus" AS ENUM ('REQUESTED', 'SUBMITTED', 'FAILED');

ALTER TABLE "OrganizationInvitation"
    ADD COLUMN "acceptedAt" TIMESTAMPTZ(3),
    ADD COLUMN "revokedAt" TIMESTAMPTZ(3),
    ADD COLUMN "emailRequestedAt" TIMESTAMPTZ(3),
    ADD COLUMN "emailStatus" "InvitationEmailStatus";

DROP INDEX "OrganizationInvitation_organizationId_email_key";

CREATE INDEX "OrganizationInvitation_organizationId_email_idx"
    ON "OrganizationInvitation" ("organizationId", "email");

-- Replacements update the open record. Accepted and revoked records stay in history.
CREATE UNIQUE INDEX "OrganizationInvitation_open_recipient_key"
    ON "OrganizationInvitation" ("organizationId", "email")
    WHERE "acceptedAt" IS NULL AND "revokedAt" IS NULL;

COMMIT;
