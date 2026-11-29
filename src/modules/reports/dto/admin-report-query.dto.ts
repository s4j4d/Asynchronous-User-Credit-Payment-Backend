import { z } from 'zod';
import { UserRole } from '@prisma/client';

export const AdminReportQuerySchema = z.object({
  scope: z.enum(['payment', 'user', 'balance'] as const).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  role: z.nativeEnum(UserRole).optional(),
});

export type AdminReportQueryDto = z.infer<typeof AdminReportQuerySchema>;
