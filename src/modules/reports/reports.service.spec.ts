import { describe, expect, it, vi } from 'vitest';
import { UserRole, TransactionType, PaymentEventType } from '@prisma/client';
import type { PrismaService } from '../../common/db/prisma.service.ts';
import type { ConfigService } from '@nestjs/config';
import { ConfigService as NestConfigService } from '@nestjs/config';
import { ReportsService } from './reports.service.ts';

const config: ConfigService = new NestConfigService({} as never);

function makePrisma(users: any[], perUser: any[]): PrismaService {
  const paymentEvent = { count: vi.fn() };
  const tx = perUserTx(perUser);
  tx.paymentEvent = paymentEvent;
  return {
    user: { findMany: vi.fn().mockResolvedValue(users) },
    transaction: tx.transaction,
    paymentEvent,
    $transaction: vi.fn(async (cb: any) => cb(tx)),
  } as unknown as PrismaService;
}

function perUserTx(perUser: any[]) {
  return {
    user: { findMany: vi.fn().mockResolvedValue(perUser) },
    transaction: { aggregate: vi.fn() },
    paymentEvent: { count: vi.fn() },
  };
}

describe('usage report math (perUser scope)', () => {
  it('computes credited, debited, balance, percent used, success/failure counts', async () => {
    const users = [
      { id: 'u1', email: 'a@x.com', balance: 50000n, createdAt: new Date(), role: UserRole.USER },
      { id: 'u2', email: 'b@x.com', balance: 100000n, createdAt: new Date(), role: UserRole.USER },
    ];
    const prisma = makePrisma(users, users);
    const aggregate = prisma.transaction.aggregate as any;
    const count = prisma.paymentEvent.count as any;

    aggregate
      .mockResolvedValueOnce({ _sum: { amount: 100000n }, _count: 1 }) // u1 credit
      .mockResolvedValueOnce({ _sum: { amount: 30000n }, _count: 2 }) // u1 debit
      .mockResolvedValueOnce({ _sum: { amount: 200000n }, _count: 1 }) // u2 credit
      .mockResolvedValueOnce({ _sum: { amount: 50000n }, _count: 1 }); // u2 debit

    count.mockResolvedValueOnce(5); // u1 success
    count.mockResolvedValueOnce(1); // u1 failure
    count.mockResolvedValueOnce(3); // u2 success
    count.mockResolvedValueOnce(0); // u2 failure

    const service = new ReportsService(prisma as any, config);
    const result = await service.adminReport({ scope: 'perUser' } as any);

    const entries = (result as any).perUserUsage ?? [];
    expect(entries).toHaveLength(2);
    const u1 = entries.find((e: any) => e.userId === 'u1')!;
    expect(u1.credited).toBe('100000');
    expect(u1.debited).toBe('30000');
    expect(u1.currentBalance).toBe('50000');
    expect(u1.percentUsed).toBe(60);
    expect(u1.successCount).toBe(5);
    expect(u1.failureCount).toBe(1);

    const u2 = entries.find((e: any) => e.userId === 'u2')!;
    expect(u2.percentUsed).toBe(50);
    expect(u2.successCount).toBe(3);
    expect(u2.failureCount).toBe(0);
    const total = entries.reduce((sum: bigint, e: any) => sum + BigInt(e.currentBalance), 0n).toString();
    expect(total).toBe('150000');
  });

  it('zero balance gives percentUsed 0', async () => {
    const users = [{ id: 'u1', email: 'a@x.com', balance: 0n, createdAt: new Date(), role: UserRole.USER }];
    const prisma = makePrisma(users, users);
    const aggregate = prisma.transaction.aggregate as any;
    const count = prisma.paymentEvent.count as any;
    aggregate.mockResolvedValue({ _sum: null, _count: 0 });
    count.mockResolvedValue(0);

    const service = new ReportsService(prisma as any, config);
    const result = await service.adminReport({ scope: 'perUser' } as any);
    expect(((result as any).perUserUsage ?? [])[0]?.percentUsed).toBe(0);
  });
});
