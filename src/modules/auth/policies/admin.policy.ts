import { Injectable } from '@nestjs/common';
import { Policy } from '@nestjs/authorization';
import type { AuthenticatedUser } from '../../../common/types/auth.types.js';

@Injectable()
@Policy()
export class AdminPolicy {
  administer(user: AuthenticatedUser | null): boolean {
    return user?.role === 'ADMIN';
  }
}
