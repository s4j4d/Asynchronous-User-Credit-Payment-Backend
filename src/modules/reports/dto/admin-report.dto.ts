import {
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { UserRole } from '@prisma/client';

export type ReportScope = 'payment' | 'user' | 'balance';

export class AdminReportQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  scope?: ReportScope;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;
}

type ReportEntry = {
  status: string;
  count: number;
  totalAmount: string;
};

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
