import {
  ConflictException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PasswordHasher } from '@nestjs/authentication';
import { UserRole } from '@prisma/client';
import type { StringValue } from 'ms';
import { PrismaService } from '../../common/db/prisma.service.ts';
import {
  DB_CONSTRAINT,
  isUniqueConstraintError,
} from '../../common/db/db-constraints.ts';
import type { JwtAccessClaims } from './auth.types.ts';
import type { AuthResponseDto } from './dto/auth-response.dto.ts';
import type { LoginDto } from './dto/login.dto.ts';
import type { RegisterDto } from './dto/register.dto.ts';

function parseDurationToSeconds(value: string, fallback: number): number {
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return seconds > 0 ? seconds : fallback;
  }
  const match = /^(\d+)\s*([smhd])$/i.exec(trimmed);
  if (!match) return fallback;
  const amount = Number.parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const multipliers: Record<string, number> = {
    s: 1,
    m: 60,
    h: 3600,
    d: 86400,
  };
  return amount * (multipliers[unit] ?? fallback);
}

@Injectable()
export class AuthService {
  private readonly jwtSecret: string;
  private readonly jwtExpiresIn: string;
  private readonly expiresInSeconds: number;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(PasswordHasher) private readonly passwordHasher: PasswordHasher,
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {
    this.jwtSecret = this.configService.get<string>('app.jwt.secret', 'jsdhfkjshdfkjhskdfhjkhkshdf');
    this.jwtExpiresIn = this.configService.get<string>('app.jwt.expiresIn', '1h');
    this.expiresInSeconds = parseDurationToSeconds(this.jwtExpiresIn, 3600);
  }

  async register(dto: RegisterDto): Promise<AuthResponseDto> {
    const email = dto.email.trim().toLowerCase();
    const passwordHash = await this.passwordHasher.hash(dto.password);

    try {
      const user = await this.prisma.user.create({
        data: {
          email,
          passwordHash,
          role: UserRole.USER,
        },
        select: { id: true, email: true, role: true },
      });
      return this.issueToken(user);
    } catch (error) {
      if (isUniqueConstraintError(error, DB_CONSTRAINT.userEmailUnique)) {
        throw new ConflictException('Email is already registered');
      }
      throw error;
    }
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, role: true, passwordHash: true },
    });

    // Always verify against a real or dummy hash to avoid timing-based account enumeration.
    const valid = await this.passwordHasher.verify(
      dto.password,
      user?.passwordHash,
    );
    if (!valid || !user) {
      throw new UnauthorizedException('Invalid email or password');
    }

    if (this.passwordHasher.needsRehash(user.passwordHash)) {
      const nextHash = await this.passwordHasher.hash(dto.password);
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: nextHash },
      });
    }

    return this.issueToken(user);
  }

  private async issueToken(user: {
    id: string;
    email: string;
    role: UserRole;
  }): Promise<AuthResponseDto> {
    const claims: JwtAccessClaims = {
      sub: user.id,
      email: user.email,
      role: user.role,
    };
    const accessToken = await this.jwtService.signAsync(claims, {
      secret: this.jwtSecret,
      expiresIn: this.jwtExpiresIn as StringValue,
    });
    return {
      accessToken,
      expiresIn: this.expiresInSeconds,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
      },
    };
  }
}
