import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray } from 'class-validator';
import { PaymentRequestDto } from './payment-request-response.dto.js';

export class PaymentListResponseDto {
  @ApiProperty({ type: [PaymentRequestDto] })
  @IsArray()
  @Type(() => PaymentRequestDto)
  items!: PaymentRequestDto[];
}