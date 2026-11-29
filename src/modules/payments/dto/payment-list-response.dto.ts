import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';
import { PaymentRequestDto, PaymentRequestSchema } from './payment-request-response.dto.ts';

export const PaymentListResponseSchema = z.object({
  items: z.array(PaymentRequestSchema),
});

export class PaymentListResponseDto {
  @ApiProperty({ description: 'List of payment requests.', type: () => [PaymentRequestDto] })
  items!: PaymentRequestDto[];
}

export type PaymentListResponseDtoType = z.infer<
  typeof PaymentListResponseSchema
>;
