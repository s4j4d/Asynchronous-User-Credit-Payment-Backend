import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.ts';
import { OutboxPublisherService } from './modules/outbox/outbox.service.ts';
import { PaymentsWorkerService } from './modules/payments/payments.worker.ts';

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function bootstrapWorker() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    instrument: ObserveInstrument,
  });

  const outboxPublisher = app.get(OutboxPublisherService);
  const paymentsWorker = app.get(PaymentsWorkerService);

  await outboxPublisher.start();
  await paymentsWorker.start();
  Logger.log(
    'Worker process started (outbox publisher + payments consumer active)',
    'WorkerBootstrap',
  );

  async function shutdown(signal: string): Promise<void> {
    Logger.log(`Received ${signal}, shutting down worker`, 'WorkerBootstrap');
    const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS;

    const stopPromises = [
      outboxPublisher.stop().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        Logger.error(`Outbox publisher stop failed: ${message}`, 'WorkerBootstrap');
      }),
      paymentsWorker.stop().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        Logger.error(`Payments worker stop failed: ${message}`, 'WorkerBootstrap');
      }),
    ];

    await Promise.all(stopPromises);

    const remaining = Math.max(0, deadline - Date.now());
    if (remaining > 0) {
      await new Promise((resolve) => setTimeout(resolve, remaining));
    }

    await app.close().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      Logger.error(`App close failed: ${message}`, 'WorkerBootstrap');
    });
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrapWorker().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  Logger.error(`Worker bootstrap failed: ${message}`, 'WorkerBootstrap');
  process.exit(1);
});
