import type { UserRole } from '@prisma/client';

export interface JwtAccessClaims {
  sub: string;
  email: string;
  role: UserRole;
  [key: string]: unknown;
}
