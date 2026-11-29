import { z } from 'zod';
import { UserRole } from '@prisma/client';
import { ReportScopeSchema } from '../types/report-scope.ts';

export const AdminReportQuerySchema = z.object({
  scope: ReportScopeSchema.optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  role: z.nativeEnum(UserRole).optional(),
  period: z.enum(['day', 'month', 'year']).optional(),
  userId: z.string().uuid().optional(),
  page: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
});

export type AdminReportQueryDto = z.infer<typeof AdminReportQuerySchema>;
