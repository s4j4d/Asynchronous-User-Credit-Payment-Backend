import type { PaymentRequestStatus } from '@prisma/client';

export type PaymentRequestRow = {
  id: string;
  userId: string;
  amount: bigint;
  reference: string;
  description: string | null;
  idempotencyKey: string;
  requestPayloadHash: string | null;
  status: PaymentRequestStatus;
  attempts: number;
  failureType: string | null;
  failureReason: string | null;
  nextRetryAt: Date | null;
  processingStartedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};
