import { z } from 'zod';

export const RetryPaymentSchema = z.object({
  reason: z.string().max(255).optional(),
});

export type RetryPaymentDto = z.infer<typeof RetryPaymentSchema>;

export class PaymentRetryEntryDto {
  id!: string;
  userId!: string;
  amount!: string;
  reference!: string;
  status!: string;
  attempts!: number;
  failureType!: string | null;
  failureReason!: string | null;
  nextRetryAt!: Date | null;
  requeuedAt!: Date | null;
}

export class PaymentRetryListResponseDto {
  items!: PaymentRetryEntryDto[];
}

export class PaymentDlqEntryDto extends PaymentRetryEntryDto {
  outboxMessageId!: string | null;
  outboxAttempts!: number | null;
  lastError!: string | null;
  failedAt!: Date | null;
}

export class PaymentDlqListResponseDto {
  items!: PaymentDlqEntryDto[];
}
