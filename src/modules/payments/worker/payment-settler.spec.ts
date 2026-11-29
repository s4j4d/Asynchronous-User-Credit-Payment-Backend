import { describe, expect, it } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { ConfigService as NestConfigService } from '@nestjs/config';
import { PaymentFailureType } from '@prisma/client';
import { resolveFailure } from './payment-settler.ts';
import type { FailureInput, FailureOutcome } from '../types/payment-failure.types.ts';

const config: ConfigService = new NestConfigService({
  PAYMENT_MAX_ATTEMPTS: 4,
  PAYMENT_BACKOFF_BASE_MS: 1000,
  PAYMENT_BACKOFF_MAX_MS: 60000,
} as never);

function failureInput(overrides?: Partial<FailureInput>): FailureInput {
  return {
    failureType: PaymentFailureType.TECHNICAL,
    reason: 'boom',
    retryable: true,
    ...overrides,
  };
}

describe('resolveFailure', () => {
  it('retries when retryable and below max attempts', () => {
    const outcome = resolveFailure(config, 1, failureInput());
    expect(outcome.willRetry).toBe(true);
    expect(outcome.toStatus).toBe('PENDING');
    expect(outcome.reason).toBe('boom');
    expect(outcome.nextRetryAt).toBeInstanceOf(Date);
  });

  it('exhausts retries at max attempts', () => {
    const outcome = resolveFailure(config, 4, failureInput());
    expect(outcome.willRetry).toBe(false);
    expect(outcome.toStatus).toBe('FAILED');
    expect(outcome.reason).toBe('MAX_RETRIES_EXCEEDED: boom');
    expect(outcome.nextRetryAt).toBeNull();
  });

  it('does not retry non-retryable failures', () => {
    const outcome = resolveFailure(config, 1, failureInput({ retryable: false }));
    expect(outcome.willRetry).toBe(false);
    expect(outcome.toStatus).toBe('FAILED');
    expect(outcome.reason).toBe('boom');
    expect(outcome.nextRetryAt).toBeNull();
  });

  it('still fails after retryable attempts past max', () => {
    const outcome = resolveFailure(config, 5, failureInput());
    expect(outcome.willRetry).toBe(false);
    expect(outcome.toStatus).toBe('FAILED');
    expect(outcome.reason).toBe('MAX_RETRIES_EXCEEDED: boom');
  });
});
