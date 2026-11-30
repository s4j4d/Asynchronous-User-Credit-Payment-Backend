import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Inject,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../../common/redis/redis.service.ts';
import { CACHE_METADATA, type CacheOptions } from '../decorators/cache.decorator.ts';
import { Reflector } from '@nestjs/core';
import { from, Observable, of, switchMap } from 'rxjs';
import { map } from 'rxjs/operators';
import type { CachedResponse } from './types/cached-response.types.ts';

@Injectable()
export class CacheInterceptor implements NestInterceptor {
  private readonly logger = new Logger(CacheInterceptor.name);

  constructor(
    @Inject(RedisService) private readonly redis: RedisService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const options = this.reflector.get<CacheOptions | undefined>(
      CACHE_METADATA,
      context.getHandler(),
    );
    if (!options) {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest();
    const userId =
      typeof request.user === 'object' && request.user !== null
        ? (request.user as { id: string }).id
        : 'anonymous';
    const key = `cache:${options.keyPrefix ?? 'default'}:${userId}:${request.method}:${request.url}`;
    const ttlSeconds =
      options.ttlSeconds ??
      this.config.get<number>('app.reports.cacheTtlSeconds', 60);

    const client = this.redis.getClient();
    return from(Promise.resolve(client.get?.(key))).pipe(
      switchMap((cached: string | null) => {
        if (cached) {
          try {
            return of(JSON.parse(cached) as unknown);
          } catch {
            // stale/corrupt cache entry: fall through to handler
            void client.del(key);
          }
        }
        return from(next.handle()).pipe(
          map((result: unknown) => {
            const response: CachedResponse = {
              statusCode: context.switchToHttp().getResponse().statusCode ?? 200,
              timestamp: new Date().toISOString(),
              body: result,
            };
            void client.set?.(key, JSON.stringify(response), 'EX', ttlSeconds);
            return result;
          }),
        );
      }),
    );
  }
}
