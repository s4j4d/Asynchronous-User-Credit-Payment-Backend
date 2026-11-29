import { NotFoundException } from '@nestjs/common';
import { TransactionType, UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UsersService } from './users.service.ts';

type MockPrisma = {
  user: {
    findUnique: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  transaction: {
    create: ReturnType<typeof vi.fn>;
  };
  $transaction: ReturnType<typeof vi.fn>;
};

describe('UsersService', () => {
  let service: UsersService;
  let prisma: MockPrisma;

  const userRow = {
    id: 'u1',
    email: 'alice@tops.local',
    role: UserRole.USER,
    balance: 100000n,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: vi.fn(),
        count: vi.fn(),
        findMany: vi.fn(),
        update: vi.fn(),
      },
      transaction: {
        create: vi.fn(),
      },
      $transaction: vi.fn(),
    };
    service = new UsersService(prisma as any);
  });

  it('getMe returns current user with string balance', async () => {
    prisma.user.findUnique.mockResolvedValue(userRow);
    const result = await service.getMe('u1');
    expect(result.balance).toBe('100000');
    expect(result.email).toBe('alice@tops.local');
  });

  it('getMe throws NotFoundException for missing user', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.getMe('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('listUsers returns paginated users', async () => {
    prisma.$transaction.mockResolvedValue([1, [userRow]]);
    const result = await service.listUsers({ page: 1, limit: 20 });
    expect(result.total).toBe(1);
    expect(result.totalPages).toBe(1);
    expect(result.items[0].balance).toBe('100000');
  });

  it('getById returns user', async () => {
    prisma.user.findUnique.mockResolvedValue(userRow);
    const result = await service.getById('u1');
    expect(result.id).toBe('u1');
  });

  it('getById throws NotFoundException for missing user', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.getById('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('creditUser increments balance and creates CREDIT transaction', async () => {
    const tx = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ balance: 100000n }),
        update: vi.fn().mockResolvedValue({ ...userRow, balance: 150000n }),
      },
      transaction: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'tx1' }),
        update: vi.fn().mockResolvedValue({ id: 'tx1', balanceAfter: 150000n }),
      },
    };
    prisma.user.findUnique.mockResolvedValue({ id: 'u1', balance: 100000n });
    prisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    const result = await service.creditUser('u1', {
      amount: 50000,
      reference: 'ADMIN-001',
      idempotencyKey: 'IDEMP-001',
      description: 'Recharge',
    });

    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { balance: { increment: 50000n } },
      select: {
        id: true,
        email: true,
        role: true,
        balance: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    expect(tx.transaction.create).toHaveBeenCalledWith({
      data: {
        userId: 'u1',
        paymentRequestId: null,
        type: TransactionType.CREDIT,
        amount: 50000n,
        balanceAfter: 150000n,
        idempotencyKey: 'IDEMP-001',
        reference: 'ADMIN-001',
        description: 'Recharge',
      },
    });
    expect(result.balance).toBe('150000');
  });

  it('creditUser throws NotFoundException for missing user', async () => {
    const tx = {
      user: {
        findUnique: vi.fn().mockResolvedValue(null),
        update: vi.fn(),
      },
      transaction: { create: vi.fn() },
    };
    prisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    await expect(service.creditUser('missing', { amount: 100, reference: 'R', idempotencyKey: 'IK' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
