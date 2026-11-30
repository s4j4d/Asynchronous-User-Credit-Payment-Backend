import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';

export interface PaymentWorkerTimers {
  reaperTimer: NodeJS.Timeout | undefined;
  retryTimer: NodeJS.Timeout | undefined;
  strandedTimer: NodeJS.Timeout | undefined;
  retryPolling: boolean;
  strandedPolling: boolean;
}

export function createPaymentWorkerTimers(): PaymentWorkerTimers {
  return {
    reaperTimer: undefined,
    retryTimer: undefined,
    strandedTimer: undefined,
    retryPolling: false,
    strandedPolling: false,
  };
}

export function startReaperTimer(
  timers: PaymentWorkerTimers,
  config: ConfigService,
  sweep: () => Promise<unknown>,
  logger: Logger,
): void {
  const intervalMs = config.get<number>(
    'app.payment.reaperIntervalMs',
    30_000,
  );
  timers.reaperTimer = setInterval(() => {
    void sweep().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(`Reaper sweep failed: ${message}`);
    });
  }, intervalMs);
  timers.reaperTimer.unref?.();
}

export function startRetryTimer(
  timers: PaymentWorkerTimers,
  config: ConfigService,
  sweep: () => Promise<unknown>,
  logger: Logger,
): void {
  const intervalMs = config.get<number>(
    'app.payment.retryPollMs',
    5_000,
  );
  timers.retryTimer = setInterval(() => {
    void sweep().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(`Retry sweep failed: ${message}`);
    });
  }, intervalMs);
  timers.retryTimer.unref?.();
}

export function startStrandedTimer(
  timers: PaymentWorkerTimers,
  config: ConfigService,
  sweep: () => Promise<unknown>,
  logger: Logger,
): void {
  const intervalMs = config.get<number>(
    'app.payment.strandedReapIntervalMs',
    60_000,
  );
  timers.strandedTimer = setInterval(() => {
    void sweep().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(`Stranded QUEUED sweep failed: ${message}`);
    });
  }, intervalMs);
  timers.strandedTimer.unref?.();
}

/**
 * Clears all timers and waits for any in-flight retry/stranded sweeps to
 * finish before the consumer is cancelled.
 */
export async function stopPaymentWorkerTimers(
  timers: PaymentWorkerTimers,
): Promise<void> {
  if (timers.reaperTimer) {
    clearInterval(timers.reaperTimer);
    timers.reaperTimer = undefined;
  }
  if (timers.retryTimer) {
    clearInterval(timers.retryTimer);
    timers.retryTimer = undefined;
  }
  if (timers.strandedTimer) {
    clearInterval(timers.strandedTimer);
    timers.strandedTimer = undefined;
  }
  while (timers.retryPolling) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  while (timers.strandedPolling) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
