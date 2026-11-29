import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.js';
import { OutboxPublisherService } from './modules/outbox/outbox.service.js';

async function bootstrapWorker() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    instrument: ObserveInstrument,
  });

  app.enableShutdownHooks();
  // Outbox publisher starts via onModuleInit; get it to ensure instantiation/logs.
  app.get(OutboxPublisherService);
  Logger.log('Worker process started (outbox publisher active)', 'WorkerBootstrap');

  const shutdown = async (signal: string) => {
    Logger.log(`Received ${signal}, shutting down worker`, 'WorkerBootstrap');
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

await bootstrapWorker();
