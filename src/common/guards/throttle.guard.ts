import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Inject,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../../common/redis/redis.service.ts';
import { THROTTLE_METADATA, type ThrottleOptions } from '../decorators/throttle.decorator.ts';
import { Reflector } from '@nestjs/core';

const DEFAULT_GENERAL_LIMIT = 100;
const DEFAULT_GENERAL_TTL_MS = 60_000;

@Injectable()
export class ThrottleGuard implements CanActivate {
  private readonly logger = new Logger(ThrottleGuard.name);

  constructor(
    @Inject(RedisService) private readonly redis: RedisService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = this.reflector.get<ThrottleOptions | undefined>(
      THROTTLE_METADATA,
      context.getHandler(),
    );
    if (!options) {
      return true;
    }

    const scope = options.scope ?? 'general';
    const limit = options.limit ?? this.throttleLimit(scope);
    const ttlMs = options.ttlMs ?? this.throttleTtlMs(scope);

    const request = context.switchToHttp().getRequest();
    const userId =
      typeof request.user === 'object' && request.user !== null
        ? (request.user as { id: string }).id
        : undefined;
    const ip = request.ip ?? request.connection?.remoteAddress ?? 'unknown';
    const key = `throttle:${scope}:${userId ?? ip}`;

    const client = this.redis.getClient();
    let count = 0;
    try {
      const incr = client.incr?.bind(client);
      if (!incr) throw new Error('Redis incr unavailable');
      count = await incr(key);
      if (count === 1) {
        const expire = client.expire?.bind(client);
        if (expire) await expire(key, Math.ceil(ttlMs / 1000));
      }
    } catch (error) {
      // Redis unavailable: fail-open so auth/rate limiting never blocks traffic.
      const message =
        error instanceof Error ? error.message : String(error);
      this.logger.warn(`Throttle guard Redis fallback (allow): ${message}`);
    }

    if (count > limit) {
      throw new ForbiddenException(
        `Rate limit exceeded for scope "${scope}". Try again later.`,
      );
    }
    return true;
  }

  private throttleLimit(scope: string): number {
    switch (scope) {
      case 'payment':
        return this.config.get<number>('app.throttle.paymentLimit', DEFAULT_GENERAL_LIMIT);
      case 'auth':
        return this.config.get<number>('app.throttle.authLimit', DEFAULT_GENERAL_LIMIT);
      default:
        return this.config.get<number>('app.throttle.limit', DEFAULT_GENERAL_LIMIT);
    }
  }

  private throttleTtlMs(scope: string): number {
    switch (scope) {
      case 'payment':
        return this.config.get<number>('app.throttle.paymentTtlMs', DEFAULT_GENERAL_TTL_MS);
      case 'auth':
        return this.config.get<number>('app.throttle.authTtlMs', DEFAULT_GENERAL_TTL_MS);
      default:
        return this.config.get<number>('app.throttle.ttlMs', DEFAULT_GENERAL_TTL_MS);
    }
  }
}
