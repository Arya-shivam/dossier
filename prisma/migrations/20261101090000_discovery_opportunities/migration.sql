-- Existing X records and their version 1 metadata are intentionally unchanged.
ALTER TYPE "PostingSource" ADD VALUE 'DISCOVERY';

ALTER TABLE "Posting" ADD COLUMN "discoveryKey" TEXT;
CREATE UNIQUE INDEX "Posting_discoveryKey_key" ON "Posting"("discoveryKey");
