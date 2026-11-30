import { Injectable, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  AuthenticationError,
  AuthenticationProvider,
  AuthenticationRegistry,
  type AuthenticationResult,
} from '@nestjs/authentication';
import type { ExecutionContext } from '@nestjs/common';
import { PrismaService } from '../../common/db/prisma.service.ts';
import type { AuthenticatedUser } from '../../common/types/auth.types.ts';
import type { JwtAccessClaims } from './auth.types.ts';

@Injectable()
export class JwtAccessProvider extends AuthenticationProvider<
  AuthenticatedUser,
  JwtAccessClaims
> {
  private readonly jwtSecret: string;

  constructor(
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(AuthenticationRegistry) registry: AuthenticationRegistry,
  ) {
    super();
    this.jwtSecret = this.configService.get<string>('app.jwt.secret', '');
    registry.registerProvider(this);
  }

  async authenticate(
    context: ExecutionContext,
  ): Promise<AuthenticationResult<AuthenticatedUser, JwtAccessClaims> | null> {
    const header = this.header(context, 'authorization');
    if (!header?.startsWith('Bearer ')) {
      return null;
    }

    const token = header.slice(7).trim();
    if (!token) {
      throw new AuthenticationError('Invalid or expired token');
    }

    let claims: JwtAccessClaims;
    try {
      claims = await this.jwtService.verifyAsync<JwtAccessClaims>(token, {
        secret: this.jwtSecret,
      });
    } catch {
      throw new AuthenticationError('Invalid or expired token');
    }

    if (!claims.sub) {
      throw new AuthenticationError('Invalid or expired token');
    }

    // Load the current user on every request so deleted users / role changes take effect immediately.
    const user = await this.prisma.user.findUnique({
      where: { id: claims.sub },
      select: { id: true, email: true, role: true },
    });
    if (!user) {
      throw new AuthenticationError('Invalid or expired token');
    }

    return { user, session: claims };
  }

  challenge(): string {
    return 'Bearer';
  }
}
