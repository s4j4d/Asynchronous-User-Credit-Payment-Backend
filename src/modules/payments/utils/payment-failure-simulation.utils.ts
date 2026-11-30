import { ConfigService } from '@nestjs/config';
import { PaymentFailureType } from '@prisma/client';

export function getFailureSimulation(
  config: ConfigService,
  reference: string,
  description: string | null,
  amount: bigint,
  rng: () => number = Math.random,
): { kind: 'ok' } | { kind: 'fail'; failureType: PaymentFailureType; reason: string; retryable: boolean } {
  const failToken = config.get<string>('app.failure.failToken', 'FAIL');
  const flakyToken = config.get<string>('app.failure.flakyToken', 'FLAKY');
  const haystack = `${reference} ${description ?? ''}`.toUpperCase();

  if (failToken && haystack.includes(failToken.toUpperCase())) {
    return {
      kind: 'fail',
      failureType: PaymentFailureType.BUSINESS,
      reason: `Deterministic failure token ${failToken}`,
      retryable: false,
    };
  }
  if (flakyToken && haystack.includes(flakyToken.toUpperCase())) {
    return {
      kind: 'fail',
      failureType: PaymentFailureType.TECHNICAL,
      reason: `Deterministic flaky token ${flakyToken}`,
      retryable: true,
    };
  }

  const base = config.get<number>('app.failure.randomBase', 0.05);
  const cap = config.get<number>('app.failure.randomCap', 0.6);
  const divisor = config.get<number>(
    'app.failure.randomAmountDivisor',
    100000,
  );
  const amountNumber = Number(amount);
  const ratio = Number.isFinite(amountNumber) ? amountNumber / divisor : 0;
  const probability = Math.min(
    cap,
    base + Math.max(0, ratio) * (cap - base),
  );
  const roll = rng();
  if (roll < probability) {
    return {
      kind: 'fail',
      failureType: PaymentFailureType.TECHNICAL,
      reason: `Simulated technical failure (p=${probability.toFixed(4)}, roll=${roll.toFixed(4)})`,
      retryable: true,
    };
  }

  return { kind: 'ok' };
}
