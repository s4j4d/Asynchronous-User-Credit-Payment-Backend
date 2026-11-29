import { AuthenticationError, AuthenticationRegistry } from '@nestjs/authentication';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JwtAccessProvider } from './jwt-access.provider.ts';

describe('JwtAccessProvider', () => {
  let provider: JwtAccessProvider;
  let jwtService: { verifyAsync: ReturnType<typeof vi.fn> };
  let prisma: { user: { findUnique: ReturnType<typeof vi.fn> } };
  let registry: { registerProvider: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    jwtService = { verifyAsync: vi.fn() };
    prisma = { user: { findUnique: vi.fn() } };
    registry = { registerProvider: vi.fn() };
    const configService = {
      get: vi.fn((key: string, fallback?: unknown) =>
        key === 'app.jwt.secret' ? 'secret' : fallback,
      ),
    } as unknown as ConfigService;

    provider = new JwtAccessProvider(
      jwtService as unknown as JwtService,
      prisma as any,
      configService,
      registry as unknown as AuthenticationRegistry,
    );
  });

  function makeContext(authHeader?: string) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          headers: authHeader ? { authorization: authHeader } : {},
        }),
      }),
      getType: () => 'http',
    } as any;
  }

  it('registers itself with AuthenticationRegistry', () => {
    expect(registry.registerProvider).toHaveBeenCalledWith(provider);
  });

  it('returns null when no bearer token is present', async () => {
    await expect(provider.authenticate(makeContext())).resolves.toBeNull();
  });

  it('authenticates valid token and loads current user', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      sub: 'u1',
      email: 'a@b.com',
      role: UserRole.USER,
    });
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      email: 'a@b.com',
      role: UserRole.USER,
    });

    const result = await provider.authenticate(makeContext('Bearer tok'));

    expect(jwtService.verifyAsync).toHaveBeenCalledWith('tok', {
      secret: 'secret',
    });
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'u1' },
      select: { id: true, email: true, role: true },
    });
    expect(result).toEqual({
      user: { id: 'u1', email: 'a@b.com', role: UserRole.USER },
      session: { sub: 'u1', email: 'a@b.com', role: UserRole.USER },
    });
  });

  it('rejects invalid token', async () => {
    jwtService.verifyAsync.mockRejectedValue(new Error('bad token'));
    await expect(
      provider.authenticate(makeContext('Bearer bad')),
    ).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('rejects token for deleted user', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      sub: 'u1',
      email: 'a@b.com',
      role: UserRole.USER,
    });
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      provider.authenticate(makeContext('Bearer tok')),
    ).rejects.toBeInstanceOf(AuthenticationError);
  });
});
