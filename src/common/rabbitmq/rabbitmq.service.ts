import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  connect,
  type ChannelModel,
  type ConfirmChannel,
  type ConsumeMessage,
} from 'amqplib';
import {
  PAYMENTS_DLX_EXCHANGE,
  PAYMENTS_EXCHANGE,
  PAYMENTS_QUEUE,
  PAYMENTS_ROUTING_KEY,
} from '../../modules/outbox/outbox.constants.js';

export type PaymentProcessMessage = {
  messageId?: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
  occurredAt?: string;
};

function messageIdFromMessage(message: unknown): string | undefined {
  if (
    message !== null &&
    typeof message === 'object' &&
    'messageId' in message &&
    typeof (message as { messageId: unknown }).messageId === 'string'
  ) {
    return (message as { messageId: string }).messageId;
  }
  return undefined;
}

@Injectable()
export class RabbitmqService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitmqService.name);
  private connection: ChannelModel | undefined;
  private publishChannel: ConfirmChannel | undefined;
  private topologyReady = false;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit(): Promise<void> {
    // Lazy connection: health checks and publishers/consumers connect on demand.
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async getConnection(): Promise<ChannelModel> {
    if (this.connection) return this.connection;
    const url = this.configService.getOrThrow<string>('rabbitmq.url');
    this.connection = await connect(url);
    this.connection.on('close', () => {
      this.logger.warn('RabbitMQ connection closed');
      this.connection = undefined;
      this.publishChannel = undefined;
      this.topologyReady = false;
    });
    this.connection.on('error', (error) => {
      this.logger.error(`RabbitMQ connection error: ${error.message}`);
    });
    this.logger.log('Connected to RabbitMQ');
    return this.connection;
  }

  async getPublishChannel(): Promise<ConfirmChannel> {
    if (this.publishChannel) return this.publishChannel;
    const connection = await this.getConnection();
    const channel = await connection.createConfirmChannel();
    channel.on('close', () => {
      this.logger.warn('RabbitMQ publish channel closed');
      this.publishChannel = undefined;
      this.topologyReady = false;
    });
    channel.on('error', (error) => {
      this.logger.error(`RabbitMQ publish channel error: ${error.message}`);
    });
    this.publishChannel = channel;
    this.topologyReady = false;
    return channel;
  }

  async assertTopology(): Promise<void> {
    if (this.topologyReady) return;
    const channel = await this.getPublishChannel();

    await channel.assertExchange(PAYMENTS_EXCHANGE, 'topic', { durable: true });
    await channel.assertExchange(PAYMENTS_DLX_EXCHANGE, 'topic', {
      durable: true,
    });

    await channel.assertQueue(PAYMENTS_QUEUE.DLQ, { durable: true });
    await channel.bindQueue(
      PAYMENTS_QUEUE.DLQ,
      PAYMENTS_DLX_EXCHANGE,
      PAYMENTS_ROUTING_KEY.DEAD,
    );

    await channel.assertQueue(PAYMENTS_QUEUE.PROCESS, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': PAYMENTS_DLX_EXCHANGE,
        'x-dead-letter-routing-key': PAYMENTS_ROUTING_KEY.DEAD,
      },
    });
    await channel.bindQueue(
      PAYMENTS_QUEUE.PROCESS,
      PAYMENTS_EXCHANGE,
      PAYMENTS_ROUTING_KEY.CREATED,
    );

    this.topologyReady = true;
  }

  async publish(
    exchange: string,
    routingKey: string,
    message: unknown,
    headers: Record<string, unknown> = {},
  ): Promise<void> {
    await this.assertTopology();
    const channel = await this.getPublishChannel();
    const body = Buffer.from(JSON.stringify(message));
    const ok = channel.publish(exchange, routingKey, body, {
      contentType: 'application/json',
      persistent: true,
      messageId: messageIdFromMessage(message),
      timestamp: Date.now(),
      headers,
    });
    if (!ok) {
      await new Promise<void>((resolve) => channel.once('drain', resolve));
    }
    await channel.waitForConfirms();
  }

  async consume(
    queue: string,
    onMessage: (msg: ConsumeMessage) => Promise<void>,
    options: { prefetch?: number } = {},
  ): Promise<{ cancel: () => Promise<void> }> {
    await this.assertTopology();
    const connection = await this.getConnection();
    const channel = await connection.createChannel();
    const prefetch =
      options.prefetch ??
      this.configService.get<number>('rabbitmq.prefetch', 10);
    await channel.prefetch(prefetch);

    const consumer = await channel.consume(queue, (msg) => {
      if (!msg) return;
      void onMessage(msg)
        .then(() => {
          if (channel) channel.ack(msg);
        })
        .catch((error: unknown) => {
          const message =
            error instanceof Error ? error.message : String(error);
          this.logger.error(
            `Consumer handler failed for queue=${queue}: ${message}`,
          );
          // Do not requeue by default; DLQ is configured on the queue.
          try {
            channel.nack(msg, false, false);
          } catch {
            // channel may be closed
          }
        });
    });

    return {
      cancel: async () => {
        await channel.cancel(consumer.consumerTag).catch(() => undefined);
        await channel.close().catch(() => undefined);
      },
    };
  }

  async ping(): Promise<boolean> {
    const connection = await this.getConnection();
    const channel = await connection.createChannel();
    await channel.close();
    return true;
  }

  async close(): Promise<void> {
    if (this.publishChannel) {
      await this.publishChannel.close().catch(() => undefined);
      this.publishChannel = undefined;
    }
    if (this.connection) {
      await this.connection.close().catch(() => undefined);
      this.connection = undefined;
      this.logger.log('RabbitMQ connection closed');
    }
    this.topologyReady = false;
  }
}
