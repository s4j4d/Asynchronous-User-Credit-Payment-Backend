import { SetMetadata } from '@nestjs/common';

export const CACHE_METADATA = 'cache';

export type CacheOptions = {
  ttlSeconds?: number;
  keyPrefix?: string;
};

export const Cached = (options: CacheOptions = {}): MethodDecorator =>
  SetMetadata(CACHE_METADATA, options);
