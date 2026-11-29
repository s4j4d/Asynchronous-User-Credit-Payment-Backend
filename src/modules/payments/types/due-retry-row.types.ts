import { PaymentRequestStatus } from '@prisma/client';


export interface DueRetryRow {
  id: string;
  userId: string;
  amount: bigint;
  reference: string;
  description: string | null;
  idempotencyKey: string;
  status: PaymentRequestStatus;
  attempts: number;
  createdAt: Date;
}
