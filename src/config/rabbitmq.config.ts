import { registerAs } from '@nestjs/config';

export default registerAs('rabbitmq', () => ({
  host: process.env.RABBITMQ_HOST ?? 'localhost',
  port: Number.parseInt(process.env.RABBITMQ_PORT ?? '5672', 10),
  user: process.env.RABBITMQ_USER ?? 'guest',
  password: process.env.RABBITMQ_PASSWORD ?? 'guest',
  url: process.env.RABBITMQ_URL ?? 'amqp://guest:***@localhost:5672',
  prefetch: Number.parseInt(process.env.RABBITMQ_PREFETCH ?? '10', 10),
  cancelTimeoutMs: Number.parseInt(
    process.env.RABBITMQ_CANCEL_TIMEOUT_MS ?? '10000',
    10,
  ),
}));
