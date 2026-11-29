import type { PaymentFailureType } from '@prisma/client';

export type FailureSimulationResult =
  | { kind: 'ok' }
  | {
      kind: 'fail';
      failureType: PaymentFailureType;
      reason: string;
      retryable: boolean;
    };
