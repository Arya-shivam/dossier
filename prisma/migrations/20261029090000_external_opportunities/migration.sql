-- X is imported through the connector, never searched by an app adapter.
ALTER TYPE "PostingSource" ADD VALUE 'X';
ALTER TABLE "Posting" ADD COLUMN "opportunity" JSONB;
