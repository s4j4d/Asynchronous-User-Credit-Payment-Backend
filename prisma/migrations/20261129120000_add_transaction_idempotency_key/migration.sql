-- Add idempotency key to transactions for manual recharge idempotency.

-- Add the idempotency_key column to transactions.
ALTER TABLE "transactions"
  ADD COLUMN "idempotency_key" VARCHAR(255);

-- Unique index so the same idempotency key cannot credit twice.
CREATE UNIQUE INDEX "transactions_idempotency_key_key"
  ON "transactions"("idempotency_key");
