import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect, type ChannelModel } from 'amqplib';

@Injectable()
export class RabbitmqService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitmqService.name);
  private connection: ChannelModel | undefined;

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
    });
    this.connection.on('error', (error) => {
      this.logger.error(`RabbitMQ connection error: ${error.message}`);
    });
    this.logger.log('Connected to RabbitMQ');
    return this.connection;
  }

  async ping(): Promise<boolean> {
    const connection = await this.getConnection();
    const channel = await connection.createChannel();
    await channel.close();
    return true;
  }

  async close(): Promise<void> {
    if (this.connection) {
      await this.connection.close().catch(() => undefined);
      this.connection = undefined;
      this.logger.log('RabbitMQ connection closed');
    }
  }
}
