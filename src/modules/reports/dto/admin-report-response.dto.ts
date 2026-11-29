import { z } from 'zod';
import { UserRole } from '@prisma/client';
import type { ReportEntry } from '../types/report-entry.ts';
import type { ReportScope } from '../types/report-scope.ts';
import type { PerUserUsage } from '../types/per-user-usage.types.ts';
import type { UserDetail } from '../types/user-detail.types.ts';
import { ReportEntrySchema } from '../types/report-entry.ts';
import { ReportScopeSchema } from '../types/report-scope.ts';

export const AdminReportResponseSchema = z.object({
  scope: ReportScopeSchema,
  from: z.string().nullable(),
  to: z.string().nullable(),
  role: z.nativeEnum(UserRole).nullable(),
  period: z.string().nullable(),
  generatedAt: z.string().datetime(),
  entries: z.array(ReportEntrySchema),
  totalCount: z.number().int().nonnegative(),
  totalAmount: z.string(),
  perUserUsage: z.array(z.object({
    userId: z.string(),
    credited: z.string(),
    debited: z.string(),
    currentBalance: z.string(),
    percentUsed: z.number(),
    successCount: z.number().int().nonnegative(),
    failureCount: z.number().int().nonnegative(),
  })).optional(),
  userDetail: z.object({
    userId: z.string(),
    email: z.string(),
    currentBalance: z.string(),
    transactions: z.array(z.object({
      id: z.string(),
      type: z.string(),
      amount: z.string(),
      balanceAfter: z.string(),
      reference: z.string().nullable(),
      description: z.string().nullable(),
      createdAt: z.string().datetime(),
    })),
    totalCount: z.number().int().nonnegative(),
    page: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    totalPages: z.number().int().nonnegative(),
  }).optional(),
});

export class AdminReportResponseDto {
  scope: ReportScope;
  from: string | null;
  to: string | null;
  role: UserRole | null;
  period: string | null;
  generatedAt: string;
  entries: ReportEntry[];
  totalCount: number;
  totalAmount: string;
  perUserUsage?: PerUserUsage[];
  userDetail?: UserDetail;
}

export type AdminReportResponseDtoType = z.infer<
  typeof AdminReportResponseSchema
>;
