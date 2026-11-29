// shared/payment.schema.ts
import { z } from 'zod';

export const AmountSchema = z
  .string()
  .regex(/^[1-9]\d*$/, 'Amount must be a positive whole number (minor units)');

export const CreatePaymentRequestSchema = z.object({
  amount: z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()]),
  reference: z.string().min(1).max(255),
  description: z.string().max(2000).optional(),
  idempotencyKey: z.string().min(1).max(255).optional(),
});

export type CreatePaymentRequestDto = z.infer<
  typeof CreatePaymentRequestSchema
>;