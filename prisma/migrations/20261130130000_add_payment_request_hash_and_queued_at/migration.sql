-- AlterTable
ALTER TABLE "payment_requests" ADD COLUMN "request_payload_hash" VARCHAR(64);
ALTER TABLE "payment_requests" ADD COLUMN "queued_at" TIMESTAMPTZ(3);
