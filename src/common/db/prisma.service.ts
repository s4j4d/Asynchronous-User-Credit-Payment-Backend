import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);
  private connected = false;

  constructor() {
    super({
      log:
        process.env.NODE_ENV === 'development'
          ? ['warn', 'error']
          : ['error'],
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      this.connected = true;
      this.logger.log('Connected to PostgreSQL via Prisma');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.connected = false;
      this.logger.warn(
        `Initial Prisma connection failed; readiness will report down until DB is available: ${message}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect().catch(() => undefined);
    this.connected = false;
    this.logger.log('Disconnected Prisma');
  }

  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Prisma does not declare raw SQL CHECK constraints. Keep this helper close to
   * the DB module so callers can map known constraint failures deterministically.
   */
  isKnownRequestConstraintError(
    error: unknown,
  ): error is Prisma.PrismaClientKnownRequestError {
    return error instanceof Prisma.PrismaClientKnownRequestError;
  }
}
