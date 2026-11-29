import {
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { UserRole } from '@prisma/client';
import type { ReportScope } from './report-scope.ts';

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
