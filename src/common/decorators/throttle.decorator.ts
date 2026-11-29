import { SetMetadata } from '@nestjs/common';

export const THROTTLE_METADATA = 'throttle';

export type ThrottleOptions = {
  scope?: 'payment' | 'auth' | 'general';
  limit?: number;
  ttlMs?: number;
};

export const Throttle = (options: ThrottleOptions = {}): MethodDecorator =>
  SetMetadata(THROTTLE_METADATA, options);
