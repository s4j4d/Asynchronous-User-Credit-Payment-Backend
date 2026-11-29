import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class CreatePaymentRequestDto {
  @ApiProperty({
    description: 'Amount to debit in minor units (integer > 0).',
    example: 25000,
  })
  @IsInt()
  @Min(1)
  amount!: number;

  @ApiProperty({
    description: 'Caller-supplied reference for the payment.',
    example: 'ORDER-12345',
  })
  @IsString()
  @MaxLength(255)
  reference!: string;

  @ApiProperty({
    description: 'Optional human-readable description.',
    required: false,
    example: 'Top-up for order 12345',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({
    description:
      'Idempotency key for this submission. Reusing the same key returns the original request.',
    example: 'idem-9f8e7d6c',
  })
  @IsString()
  @MaxLength(255)
  idempotencyKey!: string;
}