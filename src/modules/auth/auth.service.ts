import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PasswordHasher } from '@nestjs/authentication';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../common/db/prisma.service.js';
import {
  DB_CONSTRAINT,
  isUniqueConstraintError,
} from '../../common/db/db-constraints.js';
import type { JwtAccessClaims } from './auth.types.js';
import type { AuthResponseDto } from './dto/auth-response.dto.js';
import type { LoginDto } from './dto/login.dto.js';
import type { RegisterDto } from './dto/register.dto.js';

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
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly passwordHasher: PasswordHasher,
    private readonly configService: ConfigService,
  ) {
    this.jwtSecret = this.configService.get<string>('app.jwt.secret', '');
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

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        role: true,
        balance: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    return {
      ...user,
      balance: user.balance.toString(),
    };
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
      expiresIn: this.jwtExpiresIn as any,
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
