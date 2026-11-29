import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsOptional, IsString, MaxLength } from 'class-validator';

export class RetryPaymentDto {
  @ApiProperty({ description: 'Reason for the manual retry (audit metadata).', required: false, maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class PaymentRetryEntryDto {
  @ApiProperty({ description: 'Payment request UUID.' })
  id!: string;

  @ApiProperty({ description: 'Owning user UUID.' })
  userId!: string;

  @ApiProperty({ description: 'Amount in minor units (string-encoded BIGINT).' })
  amount!: string;

  @ApiProperty({ description: 'Caller reference.' })
  reference!: string;

  @ApiProperty({ description: 'Status: PENDING, QUEUED, PROCESSING, SUCCEEDED, FAILED, CANCELLED.' })
  status!: string;

  @ApiProperty({ description: 'Number of processing attempts so far.' })
  attempts!: number;

  @ApiProperty({ description: 'Failure classification if failed.', nullable: true })
  failureType!: string | null;

  @ApiProperty({ description: 'Failure reason if failed.', nullable: true })
  failureReason!: string | null;

  @ApiProperty({ description: 'Earliest next retry time (ISO), if scheduled.', nullable: true })
  nextRetryAt!: Date | null;

  @ApiProperty({ description: 'When the payment was last requeued for retry (ISO).', nullable: true })
  requeuedAt!: Date | null;
}

export class PaymentRetryListResponseDto {
  @ApiProperty({ type: [PaymentRetryEntryDto] })
  @IsArray()
  @Type(() => PaymentRetryEntryDto)
  items!: PaymentRetryEntryDto[];
}

export class PaymentDlqEntryDto extends PaymentRetryEntryDto {
  @ApiProperty({ description: 'Outbox message id that failed to publish, if any.', nullable: true })
  outboxMessageId!: string | null;

  @ApiProperty({ description: 'Outbox publish attempts so far.', nullable: true })
  outboxAttempts!: number | null;

  @ApiProperty({ description: 'Last outbox publish error.', nullable: true })
  lastError!: string | null;

  @ApiProperty({ description: 'When the outbox message was marked FAILED (ISO).', nullable: true })
  failedAt!: Date | null;
}

export class PaymentDlqListResponseDto {
  @ApiProperty({ type: [PaymentDlqEntryDto] })
  @IsArray()
  @Type(() => PaymentDlqEntryDto)
  items!: PaymentDlqEntryDto[];
}