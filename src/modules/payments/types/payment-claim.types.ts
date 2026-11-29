import type { PaymentRequestStatus } from '@prisma/client';

export type ClaimResult =
  | { kind: 'missing' }
  | { kind: 'terminal'; status: PaymentRequestStatus }
  | { kind: 'already_processing' }
  | { kind: 'skipped'; status: PaymentRequestStatus }
  | { kind: 'race_lost' }
  | {
      kind: 'claimed';
      id: string;
      userId: string;
      attempt: number;
    };
