import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.ts';
import { OutboxPublisherService } from './modules/outbox/outbox.service.ts';
import { PaymentsWorkerService } from './modules/payments/payments.worker.ts';

async function bootstrapWorker() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    instrument: ObserveInstrument,
  });

  app.enableShutdownHooks();
  // Ensure publisher is instantiated (starts on module init).
  app.get(OutboxPublisherService);
  const paymentsWorker = app.get(PaymentsWorkerService);
  await paymentsWorker.start();
  Logger.log(
    'Worker process started (outbox publisher + payments consumer active)',
    'WorkerBootstrap',
  );

  const shutdown = async (signal: string) => {
    Logger.log(`Received ${signal}, shutting down worker`, 'WorkerBootstrap');
    await paymentsWorker.stop().catch(() => undefined);
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

await bootstrapWorker();
