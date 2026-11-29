import { ConfigService } from '@nestjs/config';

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
