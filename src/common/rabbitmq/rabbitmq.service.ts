import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import { PAYMENTS_EXCHANGE } from '../../modules/outbox/outbox.constants.js';

@Injectable()
export class RabbitmqService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitmqService.name);
  private connection: ChannelModel | undefined;
  private publishChannel: ConfirmChannel | undefined;
  private topologyReady = false;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit(): Promise<void> {
    // Lazy connection: health checks and future publishers/consumers connect on demand.
    // This keeps API bootstrap resilient when RMQ is temporarily unavailable in dev.
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async getConnection(): Promise<ChannelModel> {
    if (this.connection) {
      return this.connection;
    }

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
    // Task 6 only needs the exchange for publishing outbox events.
    // Queues/bindings/DLQ are added in Task 7.
    await channel.assertExchange(PAYMENTS_EXCHANGE, 'topic', { durable: true });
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
      messageId:
        typeof (message as any)?.messageId === 'string'
          ? (message as any).messageId
          : undefined,
      timestamp: Date.now(),
      headers,
    });
    if (!ok) {
      await new Promise<void>((resolve) => channel.once('drain', resolve));
    }
    await channel.waitForConfirms();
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
