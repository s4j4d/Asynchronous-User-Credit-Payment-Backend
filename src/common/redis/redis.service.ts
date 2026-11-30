import {
  Injectable,
  Inject,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | undefined;

  constructor(@Inject(ConfigService) private readonly configService: ConfigService) {}

  onModuleInit(): void {
    const url = this.configService.get<string>('redis.url');
    const host = this.configService.get<string>('redis.host', 'localhost');
    const port = this.configService.get<number>('redis.port', 6379);
    const password = this.configService.get<string | undefined>('redis.password');
    const db = this.configService.get<number>('redis.db', 0);

    this.client = url
      ? new Redis(url, {
          lazyConnect: true,
          maxRetriesPerRequest: 2,
          enableReadyCheck: true,
        })
      : new Redis({
          host,
          port,
          password: password || undefined,
          db,
          lazyConnect: true,
          maxRetriesPerRequest: 2,
          enableReadyCheck: true,
        });

    this.client.on('error', (error: Error) => {
      this.logger.error(`Redis error: ${error.message}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client) {
      await this.client.quit().catch(() => this.client?.disconnect());
      this.logger.log('Redis connection closed');
    }
  }

  getClient(): Redis {
    if (!this.client) {
      throw new Error('Redis client is not initialized');
    }
    return this.client;
  }

  async ping(): Promise<string> {
    const client = this.getClient();
    if (client.status === 'wait' || client.status === 'end') {
      await client.connect();
    }
    return client.ping();
  }

  isConfigured(): boolean {
    return Boolean(this.client);
  }
}
