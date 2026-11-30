import type { CreatePaymentRequestDto } from '../dto/create-payment-request.dto.ts';
import type { PaymentRequestDto } from '../dto/payment-request-response.dto.ts';
import type { PaymentRequestRow } from '../types/payment-request-row.types.ts';

export const REQUEST_SELECT = {
  id: true,
  userId: true,
  amount: true,
  reference: true,
  description: true,
  idempotencyKey: true,
  requestPayloadHash: true,
  status: true,
  attempts: true,
  failureType: true,
  failureReason: true,
  nextRetryAt: true,
  processingStartedAt: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export function sha256Hex(input: string): string {
  const crypto = require('crypto');
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function payloadHash(dto: CreatePaymentRequestDto): string {
  return sha256Hex(
    `${dto.amount}|${dto.reference}|${dto.description ?? ''}|${dto.idempotencyKey}`,
  );
}

export function toPaymentResponse(
  row: PaymentRequestRow,
): PaymentRequestDto {
  return {
    id: row.id,
    userId: row.userId,
    amount: row.amount.toString(),
    reference: row.reference,
    description: row.description ?? null,
    idempotencyKey: row.idempotencyKey,
    requestPayloadHash: row.requestPayloadHash ?? null,
    status: row.status,
    attempts: row.attempts,
    failureType: row.failureType ?? null,
    failureReason: row.failureReason ?? null,
    nextRetryAt: row.nextRetryAt ?? null,
    processingStartedAt: row.processingStartedAt ?? null,
    completedAt: row.completedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
