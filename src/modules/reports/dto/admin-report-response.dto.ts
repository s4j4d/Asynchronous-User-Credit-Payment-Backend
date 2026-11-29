import { UserRole } from '@prisma/client';
import type { ReportEntry } from './report-entry.ts';
import type { ReportScope } from './report-scope.ts';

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
