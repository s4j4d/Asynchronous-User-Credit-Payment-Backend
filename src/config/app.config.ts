import { registerAs } from '@nestjs/config';

function parseCsvInts(value: string, fallback: number[]): number[] {
  const parsed = value
    .split(',')
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  return parsed.length > 0 ? parsed : fallback;
}

export default registerAs('app', () => ({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number.parseInt(process.env.PORT ?? '3000', 10),
  apiPrefix: process.env.API_PREFIX ?? 'api',
  logLevel: process.env.LOG_LEVEL ?? 'info',
  jwt: {
    secret: process.env.JWT_SECRET ?? 'kljshdfkjshdfkjhskdjhbnfkjshfkjhsdf',
    expiresIn: process.env.JWT_EXPIRES_IN ?? '1h',
  },
  throttle: {
    ttlMs: Number.parseInt(process.env.THROTTLE_TTL_MS ?? '60000', 10),
    limit: Number.parseInt(process.env.THROTTLE_LIMIT ?? '100', 10),
    authTtlMs: Number.parseInt(process.env.AUTH_THROTTLE_TTL_MS ?? '60000', 10),
    authLimit: Number.parseInt(process.env.AUTH_THROTTLE_LIMIT ?? '10', 10),
    paymentTtlMs: Number.parseInt(
      process.env.PAYMENT_THROTTLE_TTL_MS ?? '60000',
      10,
    ),
    paymentLimit: Number.parseInt(process.env.PAYMENT_THROTTLE_LIMIT ?? '30', 10),
  },
  payment: {
    maxAttempts: Number.parseInt(process.env.PAYMENT_MAX_ATTEMPTS ?? '4', 10),
    retryBackoffMs: parseCsvInts(
      process.env.PAYMENT_RETRY_BACKOFF_MS ?? '5000,30000,120000',
      [5000, 30000, 120000],
    ),
    retryJitterRatio: Number.parseFloat(
      process.env.PAYMENT_RETRY_JITTER_RATIO ?? '0.2',
    ),
    processingTimeoutMs: Number.parseInt(
      process.env.PROCESSING_TIMEOUT_MS ?? '120000',
      10,
    ),
    reaperIntervalMs: Number.parseInt(
      process.env.PAYMENT_REAPER_INTERVAL_MS ?? '30000',
      10,
    ),
    retryPollMs: Number.parseInt(
      process.env.PAYMENT_RETRY_POLL_MS ?? '5000',
      10,
    ),
    strandedReapIntervalMs: Number.parseInt(
      process.env.PAYMENT_STRANDED_REAP_INTERVAL_MS ?? '60000',
      10,
    ),
  },
  outbox: {
    pollIntervalMs: Number.parseInt(
      process.env.OUTBOX_POLL_INTERVAL_MS ?? '1000',
      10,
    ),
    batchSize: Number.parseInt(process.env.OUTBOX_BATCH_SIZE ?? '20', 10),
    publishMaxAttempts: Number.parseInt(
      process.env.OUTBOX_PUBLISH_MAX_ATTEMPTS ?? '10',
      10,
    ),
  },
  failure: {
    failToken: process.env.FAILURE_FAIL_TOKEN ?? 'FAIL',
    flakyToken: process.env.FAILURE_FLAKY_TOKEN ?? 'FLAKY',
    randomBase: Number.parseFloat(process.env.FAILURE_RANDOM_BASE ?? '0.05'),
    randomCap: Number.parseFloat(process.env.FAILURE_RANDOM_CAP ?? '0.6'),
    randomAmountDivisor: Number.parseFloat(
      process.env.FAILURE_RANDOM_AMOUNT_DIVISOR ?? '100000',
    ),
  },
  reports: {
    cacheTtlSeconds: Number.parseInt(
      process.env.ADMIN_REPORT_CACHE_TTL_SECONDS ?? '60',
      10,
    ),
  },
}));
