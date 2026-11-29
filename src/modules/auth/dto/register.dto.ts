import { z } from 'zod';

export const RegisterSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(8).max(128),
});

export type RegisterDto = z.infer<typeof RegisterSchema>;
