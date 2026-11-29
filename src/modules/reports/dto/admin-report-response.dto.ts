import { z } from 'zod';
import { UserRole } from '@prisma/client';
import type { ReportEntry } from './report-entry.ts';
import type { ReportScope } from './report-scope.ts';
import { ReportEntrySchema } from './report-entry.ts';
import { ReportScopeSchema } from './report-scope.ts';

export const AdminReportResponseSchema = z.object({
  scope: ReportScopeSchema,
  from: z.string().nullable(),
  to: z.string().nullable(),
  role: z.nativeEnum(UserRole).nullable(),
  generatedAt: z.string().datetime(),
  entries: z.array(ReportEntrySchema),
  totalCount: z.number().int().nonnegative(),
  totalAmount: z.string(),
});

export class AdminReportResponseDto {
  scope: ReportScope;
  from: string | null;
  to: string | null;
  role: UserRole | null;
  generatedAt: string;
  entries: ReportEntry[];
  totalCount: number;
  totalAmount: string;
}

export type AdminReportResponseDtoType = z.infer<
  typeof AdminReportResponseSchema
>;
