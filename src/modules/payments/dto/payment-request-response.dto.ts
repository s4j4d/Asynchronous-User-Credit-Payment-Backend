import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';

export const PaymentRequestSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  amount: z.string(),
  reference: z.string(),
  description: z.string().nullable(),
  idempotencyKey: z.string(),
  requestPayloadHash: z.string().nullable(),
  status: z.string(),
  attempts: z.number(),
  failureType: z.string().nullable(),
  failureReason: z.string().nullable(),
  nextRetryAt: z.date().nullable(),
  processingStartedAt: z.date().nullable(),
  completedAt: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
});

export class PaymentRequestDto {
  @ApiProperty({ description: 'Payment request UUID.' })
  id!: string;

  @ApiProperty({ description: 'Owning user UUID.' })
  userId!: string;

  @ApiProperty({ description: 'Amount in minor units (string-encoded BIGINT).' })
  amount!: string;

  @ApiProperty({ description: 'Caller reference.' })
  reference!: string;

  @ApiProperty({ description: 'Optional description.', nullable: true })
  description!: string | null;

  @ApiProperty({ description: 'Idempotency key used for this submission.' })
  idempotencyKey!: string;

  @ApiProperty({ description: 'SHA-256 of the submission payload (idempotency conflict detection).', nullable: true })
  requestPayloadHash!: string | null;

  @ApiProperty({
    description:
      'Status: PENDING, QUEUED, PROCESSING, SUCCEEDED, FAILED, CANCELLED.',
  })
  status!: string;

  @ApiProperty({ description: 'Number of processing attempts so far.' })
  attempts!: number;

  @ApiProperty({
    description: 'Failure classification if failed.',
    nullable: true,
  })
  failureType!: string | null;

  @ApiProperty({ description: 'Failure reason if failed.', nullable: true })
  failureReason!: string | null;

  @ApiProperty({
    description: 'Earliest next retry time (ISO), if scheduled.',
    nullable: true,
  })
  nextRetryAt!: Date | null;

  @ApiProperty({
    description: 'When processing last started (ISO), if any.',
    nullable: true,
  })
  processingStartedAt!: Date | null;

  @ApiProperty({
    description: 'When processing completed (ISO), if any.',
    nullable: true,
  })
  completedAt!: Date | null;

  @ApiProperty({ description: 'Creation time (ISO).' })
  createdAt!: Date;

  @ApiProperty({ description: 'Last update time (ISO).' })
  updatedAt!: Date;
}

export type PaymentRequestDtoType = z.infer<typeof PaymentRequestSchema>;