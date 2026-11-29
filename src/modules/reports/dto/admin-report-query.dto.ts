import { z } from 'zod';
import { UserRole } from '@prisma/client';
import { ReportScopeSchema } from './report-scope.ts';

export const AdminReportQuerySchema = z.object({
  scope: ReportScopeSchema.optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  role: z.nativeEnum(UserRole).optional(),
});

export type AdminReportQueryDto = z.infer<typeof AdminReportQuerySchema>;
