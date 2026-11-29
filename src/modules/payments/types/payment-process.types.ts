import type { PaymentFailureType } from '@prisma/client';

export type ProcessEnvelope = {
  aggregateType?: string;
  aggregateId?: string;
  eventType?: string;
  payload?: { id?: string; userId?: string };
};

export type SettlementResult =
  | { kind: 'succeeded' }
  | {
      kind: 'failed';
      failureType: PaymentFailureType;
      reason: string;
      retryable: boolean;
    }
  | { kind: 'skipped'; reason: string };
