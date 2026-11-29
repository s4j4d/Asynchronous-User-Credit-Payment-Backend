import { z } from 'zod';

export const CreditUserSchema = z.object({
  amount: z.number().int().positive(),
  reference: z.string().max(255),
  description: z.string().max(1000).optional(),
  idempotencyKey: z.string().min(1).max(255),
});

export type CreditUserDto = z.infer<typeof CreditUserSchema>;
