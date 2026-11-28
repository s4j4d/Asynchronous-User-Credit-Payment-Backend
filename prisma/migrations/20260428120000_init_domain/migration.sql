-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "PaymentRequestStatus" AS ENUM ('PENDING', 'QUEUED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PaymentFailureType" AS ENUM ('BUSINESS', 'TECHNICAL');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('DEBIT', 'CREDIT');

-- CreateEnum
CREATE TYPE "PaymentEventType" AS ENUM ('CREATED', 'QUEUED', 'PROCESSING_STARTED', 'SUCCEEDED', 'FAILED', 'RETRY_TRIGGERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'USER',
    "balance" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_requests" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "reference" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "idempotency_key" VARCHAR(255) NOT NULL,
    "status" "PaymentRequestStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "failure_type" "PaymentFailureType",
    "failure_reason" VARCHAR(255),
    "next_retry_at" TIMESTAMPTZ(3),
    "processing_started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transactions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "payment_request_id" UUID,
    "type" "TransactionType" NOT NULL,
    "amount" BIGINT NOT NULL,
    "balance_after" BIGINT NOT NULL,
    "reference" VARCHAR(255),
    "description" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_events" (
    "id" UUID NOT NULL,
    "payment_request_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" "PaymentEventType" NOT NULL,
    "from_status" "PaymentRequestStatus",
    "to_status" "PaymentRequestStatus",
    "attempt" INTEGER,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_messages" (
    "id" UUID NOT NULL,
    "aggregate_type" VARCHAR(64) NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "event_type" VARCHAR(64) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMPTZ(3),
    "published_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "outbox_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_role_idx" ON "users"("role");

-- CreateIndex
CREATE INDEX "users_created_at_idx" ON "users"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_requests_idempotency_key_key" ON "payment_requests"("idempotency_key");

-- CreateIndex
CREATE INDEX "payment_requests_user_id_created_at_idx" ON "payment_requests"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "payment_requests_status_created_at_idx" ON "payment_requests"("status", "created_at");

-- CreateIndex
CREATE INDEX "payment_requests_status_next_retry_at_idx" ON "payment_requests"("status", "next_retry_at");

-- CreateIndex
CREATE INDEX "payment_requests_status_processing_started_at_idx" ON "payment_requests"("status", "processing_started_at");

-- CreateIndex
CREATE INDEX "payment_requests_created_at_idx" ON "payment_requests"("created_at");

-- CreateIndex
CREATE INDEX "transactions_user_id_created_at_idx" ON "transactions"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "transactions_created_at_idx" ON "transactions"("created_at");

-- CreateIndex
CREATE INDEX "transactions_type_created_at_idx" ON "transactions"("type", "created_at");

-- CreateIndex
CREATE INDEX "transactions_payment_request_id_idx" ON "transactions"("payment_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_payment_request_id_type_key" ON "transactions"("payment_request_id", "type");

-- CreateIndex
CREATE INDEX "payment_events_payment_request_id_created_at_idx" ON "payment_events"("payment_request_id", "created_at");

-- CreateIndex
CREATE INDEX "payment_events_user_id_created_at_idx" ON "payment_events"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "payment_events_type_created_at_idx" ON "payment_events"("type", "created_at");

-- CreateIndex
CREATE INDEX "outbox_messages_status_available_at_created_at_idx" ON "outbox_messages"("status", "available_at", "created_at");

-- CreateIndex
CREATE INDEX "outbox_messages_aggregate_id_created_at_idx" ON "outbox_messages"("aggregate_id", "created_at");

-- AddForeignKey
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "payment_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_request_id_fkey" FOREIGN KEY ("payment_request_id") REFERENCES "payment_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_messages" ADD CONSTRAINT "outbox_messages_aggregate_id_fkey" FOREIGN KEY ("aggregate_id") REFERENCES "payment_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Domain invariants that Prisma cannot express declaratively.
-- ---------------------------------------------------------------------------

-- Non-negative user balance.
ALTER TABLE "users"
  ADD CONSTRAINT "users_balance_non_negative_chk"
  CHECK ("balance" >= 0);

-- Positive money amounts.
ALTER TABLE "payment_requests"
  ADD CONSTRAINT "payment_requests_amount_positive_chk"
  CHECK ("amount" > 0);

ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_amount_positive_chk"
  CHECK ("amount" > 0);

-- Balance after transaction must be representable and non-negative.
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_balance_after_non_negative_chk"
  CHECK ("balance_after" >= 0);

-- Attempts must be non-negative.
ALTER TABLE "payment_requests"
  ADD CONSTRAINT "payment_requests_attempts_non_negative_chk"
  CHECK ("attempts" >= 0);

ALTER TABLE "outbox_messages"
  ADD CONSTRAINT "outbox_messages_attempts_non_negative_chk"
  CHECK ("attempts" >= 0);

-- Outbox aggregate type guard for the initial payment flow.
ALTER TABLE "outbox_messages"
  ADD CONSTRAINT "outbox_messages_aggregate_type_chk"
  CHECK ("aggregate_type" IN ('payment_request'));
