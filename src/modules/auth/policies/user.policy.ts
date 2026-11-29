import { Injectable } from '@nestjs/common';
import { Policy } from '@nestjs/authorization';
import type { AuthenticatedUser } from '../../../common/types/auth.types.ts';

@Injectable()
@Policy()
export class AuthenticatedUserPolicy {
  access(user: AuthenticatedUser | null): boolean {
    return user !== null;
  }
}
