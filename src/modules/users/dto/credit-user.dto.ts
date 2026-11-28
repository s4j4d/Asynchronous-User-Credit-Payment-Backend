import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreditUserDto {
  @ApiProperty({
    description: 'Credit amount in minor units (positive integer)',
    example: 50000,
    minimum: 1,
  })
  @IsInt()
  @IsPositive()
  amount!: number;

  @ApiPropertyOptional({
    description: 'Optional reference for the credit ledger entry',
    example: 'ADMIN-RECHARGE-001',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reference?: string;

  @ApiPropertyOptional({
    description: 'Optional description for the credit ledger entry',
    example: 'Manual recharge by admin',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
}
