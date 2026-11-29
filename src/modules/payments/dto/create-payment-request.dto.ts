import { z } from 'zod';

export const CreatePaymentRequestSchema = z.object({
  amount: z.number().int().positive(),
  reference: z.string().max(255),
  description: z.string().max(2000).optional(),
  idempotencyKey: z.string().max(255),
});

export type CreatePaymentRequestDto = z.infer<
  typeof CreatePaymentRequestSchema
>;
