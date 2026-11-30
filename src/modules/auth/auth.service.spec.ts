import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PasswordHasher } from '@nestjs/authentication';
import { Prisma, UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from './auth.service.ts';
import { DB_CONSTRAINT } from '../../common/db/db-constraints.ts';

type MockPrisma = {
  user: {
    create: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
};

describe('AuthService', () => {
  let service: AuthService;
  let prisma: MockPrisma;
  let jwtService: { signAsync: ReturnType<typeof vi.fn> };
  let passwordHasher: {
    hash: ReturnType<typeof vi.fn>;
    verify: ReturnType<typeof vi.fn>;
    needsRehash: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    prisma = {
      user: {
        create: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
    };
    jwtService = { signAsync: vi.fn().mockResolvedValue('signed-token') };
    passwordHasher = {
      hash: vi.fn().mockResolvedValue('hashed-password'),
      verify: vi.fn(),
      needsRehash: vi.fn().mockReturnValue(false),
    };
    const configService = {
      get: vi.fn((key: string, fallback?: unknown) => {
        const values: Record<string, unknown> = {
          'app.jwt.secret': 'test-secret-that-is-long-enough',
          'app.jwt.expiresIn': '1h',
        };
        return values[key] ?? fallback;
      }),
      getOrThrow: vi.fn((key: string) => {
        const values: Record<string, unknown> = {
          'app.jwt.secret': 'test-secret-that-is-long-enough',
          'app.jwt.expiresIn': '1h',
        };
        const value = values[key];
        if (value === undefined) throw new Error(`Missing config: ${key}`);
        return value;
      }),
    } as unknown as ConfigService;

    service = new AuthService(
      prisma as any,
      jwtService as unknown as JwtService,
      passwordHasher as unknown as PasswordHasher,
      configService,
    );
  });

  it('registers a new user and returns access token', async () => {
    prisma.user.create.mockResolvedValue({
      id: 'u1',
      email: 'user@example.com',
      role: UserRole.USER,
    });

    const result = await service.register({
      email: 'User@Example.com',
      password: 'Password123!',
    });

    expect(passwordHasher.hash).toHaveBeenCalledWith('Password123!');
    expect(prisma.user.create).toHaveBeenCalledWith({
      data: {
        email: 'user@example.com',
        passwordHash: 'hashed-password',
        role: UserRole.USER,
      },
      select: { id: true, email: true, role: true },
    });
    expect(result).toEqual({
      accessToken: 'signed-token',
      expiresIn: 3600,
      user: { id: 'u1', email: 'user@example.com', role: UserRole.USER },
    });
  });

  it('maps duplicate email to ConflictException', async () => {
    const err = new Prisma.PrismaClientKnownRequestError('duplicate', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { constraint: DB_CONSTRAINT.userEmailUnique, target: ['email'] },
    });
    prisma.user.create.mockRejectedValue(err);

    await expect(
      service.register({ email: 'a@b.com', password: 'Password123!' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('logs in with valid credentials', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      email: 'alice@tops.local',
      role: UserRole.USER,
      passwordHash: 'stored-hash',
    });
    passwordHasher.verify.mockResolvedValue(true);

    const result = await service.login({
      email: 'Alice@tops.local',
      password: 'Password123!',
    });

    expect(passwordHasher.verify).toHaveBeenCalledWith(
      'Password123!',
      'stored-hash',
    );
    expect(result.user.email).toBe('alice@tops.local');
    expect(result.accessToken).toBe('signed-token');
  });

  it('rejects invalid password with generic UnauthorizedException', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      email: 'alice@tops.local',
      role: UserRole.USER,
      passwordHash: 'stored-hash',
    });
    passwordHasher.verify.mockResolvedValue(false);

    await expect(
      service.login({ email: 'alice@tops.local', password: 'wrong' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects unknown email with same generic UnauthorizedException', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    passwordHasher.verify.mockResolvedValue(false);

    await expect(
      service.login({ email: 'missing@tops.local', password: 'wrong' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(passwordHasher.verify).toHaveBeenCalledWith('wrong', undefined);
  });

  it('re-hashes password when needed', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      email: 'alice@tops.local',
      role: UserRole.USER,
      passwordHash: 'old-hash',
    });
    passwordHasher.verify.mockResolvedValue(true);
    passwordHasher.needsRehash.mockReturnValue(true);
    passwordHasher.hash.mockResolvedValue('new-hash');

    await service.login({ email: 'alice@tops.local', password: 'Password123!' });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { passwordHash: 'new-hash' },
    });
  });
});
