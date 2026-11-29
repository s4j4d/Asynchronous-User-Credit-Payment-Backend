import type { PaymentFailureType, PaymentRequestStatus } from '@prisma/client';

/** Identifies one claimed attempt of one payment. `attempt` is the fencing token. */
export interface PaymentRef {
  paymentRequestId: string;
  userId: string;
  attempt: number;
}

export interface FailureInput {
  failureType: PaymentFailureType;
  reason: string;
  /** The error class allows a retry. Says nothing about attempts left. */
  retryable: boolean;
}

export interface FailureOutcome {
  willRetry: boolean;
  toStatus: PaymentRequestStatus;
  reason: string;
  nextRetryAt: Date | null;
}
