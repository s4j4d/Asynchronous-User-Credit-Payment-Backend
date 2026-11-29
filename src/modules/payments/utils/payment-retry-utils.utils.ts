import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';

const TRANSIENT_PRISMA_CODES = new Set([
  'P1001', // Can't reach database server
  'P1002', // Database server timeout
  'P1008', // Connection pool timeout
  'P1017', // Missing required argument
  'P2024', // Timeout in interactive transaction
  'P2034', // Multiple errors (MongoDB, kept for completeness)
]);

export function isTransientError(error: unknown): boolean {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: string }).code;
    if (typeof code === 'string' && TRANSIENT_PRISMA_CODES.has(code)) {
      return true;
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  return /ECONNREFUSED|ECONNRESET|ETIMEDOUT|connection|timeout|pool/i.test(message);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retries a claim up to 3 times (200ms, then 1s delay) for transient errors
 * only (connection, timeout, pool, deadlock). Non-transient errors propagate
 * immediately. Does not touch payment status or attempts — claimPayment owns
 * all state changes inside its own transaction.
 */
export async function retryTransient<T>(
  fn: () => Promise<T>,
  logger: Logger,
): Promise<T> {
  const delays = [200, 1000];
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn();
    } catch (error: unknown) {
      lastError = error;
      if (!isTransientError(error)) throw error;
      if (attempt < 2) {
        logger.warn(
          `Claim attempt ${attempt + 1} failed transiently, retrying in ${
            delays[attempt]
          }ms`,
        );
        await sleep(delays[attempt]);
      }
    }
  }
  throw lastError;
}

export function computeNextRetryAt(
  config: ConfigService,
  attempt: number,
): Date | null {
  const maxAttempts = config.get<number>('PAYMENT_MAX_ATTEMPTS', 4);
  if (attempt >= maxAttempts) return null;
  const raw = config.get<string>(
    'PAYMENT_RETRY_BACKOFF_MS',
    '5000,30000,120000',
  );
  const jitterRatio = config.get<number>(
    'PAYMENT_RETRY_JITTER_RATIO',
    0.2,
  );
  const backoffs = raw
    .split(',')
    .map((v) => Number.parseInt(v.trim(), 10))
    .filter((v) => Number.isFinite(v) && v > 0);
  const idx = Math.max(0, Math.min(attempt - 1, backoffs.length - 1));
  const base = backoffs[idx] ?? 5000;
  const jitter = base * jitterRatio * (Math.random() * 2 - 1);
  return new Date(Date.now() + Math.max(0, Math.round(base + jitter)));
}
