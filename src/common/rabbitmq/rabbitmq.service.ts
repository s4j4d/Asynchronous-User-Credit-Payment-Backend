import {
  Injectable,
  Inject,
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
} from '../../modules/outbox/constants/outbox.constants.ts';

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

  constructor(@Inject(ConfigService) private readonly configService: ConfigService) {}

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

    const inFlight = new Map<string, Promise<void>>();
    const cancelTimeoutMs = Number.parseInt(
      this.configService.get<string>('rabbitmq.cancelTimeoutMs') ??
        '10000',
      10,
    );

    const consumer = await channel.consume(queue, (msg) => {
      if (!msg) return;
      const p = (async () => {
        try {
          await onMessage(msg);
          try {
            if (channel) channel.ack(msg);
          } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            this.logger.error(`Failed to ack message queue=${queue}: ${message}`);
          }
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.error(
            `Consumer handler failed for queue=${queue}: ${message}`,
          );
          // Do not requeue by default; DLQ is configured on the queue.
          try {
            channel.nack(msg, false, false);
          } catch {
            // channel may be closed
          }
        } finally {
          inFlight.delete(msg.fields?.consumerTag ?? msg.content.toString('hex'));
        }
      })();
      inFlight.set(msg.fields?.consumerTag ?? msg.content.toString('hex'), p);
    });

    return {
      cancel: async () => {
        try {
          await channel.cancel(consumer.consumerTag);
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.error(
            `Failed to cancel consumer tag for queue=${queue}: ${message}`,
          );
        }

        // Wait for in-flight handlers to finish (drain), then close the channel.
        const drained = new Promise<void>((resolve) => {
          const check = () => {
            if (inFlight.size === 0) {
              resolve();
            } else {
              setTimeout(check, 10);
            }
          };
          check();
        });
        await Promise.race([drained, new Promise((resolve) => setTimeout(resolve, cancelTimeoutMs))]);
        if (inFlight.size > 0) {
          this.logger.warn(
            `Consumer cancel for queue=${queue}: ${inFlight.size} message(s) still in-flight after ${cancelTimeoutMs}ms`,
          );
        }

        try {
          await channel.close();
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.error(
            `Failed to close channel for queue=${queue}: ${message}`,
          );
        }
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
    const errors: string[] = [];
    if (this.publishChannel) {
      try {
        await this.publishChannel.close();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`publish channel: ${message}`);
        this.logger.error(`Failed to close publish channel: ${message}`);
      }
      this.publishChannel = undefined;
    }
    if (this.connection) {
      try {
        await this.connection.close();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`connection: ${message}`);
        this.logger.error(`Failed to close connection: ${message}`);
      }
      this.connection = undefined;
      this.logger.log('RabbitMQ connection closed');
    }
    this.topologyReady = false;
  }
}
