import { z } from 'zod';

export const RetryPaymentSchema = z.object({
  reason: z.string().max(255).optional(),
});

export type RetryPaymentDto = z.infer<typeof RetryPaymentSchema>;

export const PaymentRetryEntrySchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  amount: z.string(),
  reference: z.string(),
  status: z.string(),
  attempts: z.number().int().nonnegative(),
  failureType: z.string().nullable(),
  failureReason: z.string().nullable(),
  nextRetryAt: z.date().nullable(),
  requeuedAt: z.date().nullable(),
});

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

export type PaymentRetryEntryDtoType = z.infer<
  typeof PaymentRetryEntrySchema
>;

export const PaymentRetryListResponseSchema = z.object({
  items: z.array(PaymentRetryEntrySchema),
});

export class PaymentRetryListResponseDto {
  items!: PaymentRetryEntryDto[];
}

export type PaymentRetryListResponseDtoType = z.infer<
  typeof PaymentRetryListResponseSchema
>;

export const PaymentDlqEntrySchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  amount: z.string(),
  reference: z.string(),
  status: z.string(),
  attempts: z.number().int().nonnegative(),
  failureType: z.string().nullable(),
  failureReason: z.string().nullable(),
  nextRetryAt: z.date().nullable(),
  requeuedAt: z.date().nullable(),
  outboxMessageId: z.string().uuid().nullable(),
  outboxAttempts: z.number().int().nonnegative().nullable(),
  lastError: z.string().nullable(),
  failedAt: z.date().nullable(),
});

export class PaymentDlqEntryDto extends PaymentRetryEntryDto {
  outboxMessageId!: string | null;
  outboxAttempts!: number | null;
  lastError!: string | null;
  failedAt!: Date | null;
}

export type PaymentDlqEntryDtoType = z.infer<typeof PaymentDlqEntrySchema>;

export const PaymentDlqListResponseSchema = z.object({
  items: z.array(PaymentDlqEntrySchema),
});

export class PaymentDlqListResponseDto {
  items!: PaymentDlqEntryDto[];
}

export type PaymentDlqListResponseDtoType = z.infer<
  typeof PaymentDlqListResponseSchema
>;
