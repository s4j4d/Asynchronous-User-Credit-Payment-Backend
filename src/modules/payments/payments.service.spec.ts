import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  PaymentEventType,
  PaymentFailureType,
  PaymentRequestStatus,
  UserRole,
} from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { PaymentsService } from './payments.service.ts';

type MockTx = {
  paymentRequest: {
    create: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
  };
  paymentEvent: { create: ReturnType<typeof vi.fn> };
  outboxMessage: { create: ReturnType<typeof vi.fn> };
};

type MockPrisma = {
  $transaction: ReturnType<typeof vi.fn>;
  paymentRequest: {
    findUnique: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
  };
  outboxMessage: { findMany: ReturnType<typeof vi.fn> };
};

describe('PaymentsService', () => {
  let service: PaymentsService;
  let prisma: MockPrisma;
  let tx: MockTx;

  const row = {
    id: 'pr-1',
    userId: 'user-1',
    amount: 25000n,
    reference: 'ORDER-1',
    description: 'desc',
    idempotencyKey: 'idem-1',
    requestPayloadHash: 'a952f6337b6dd5e5051680055252a1ffca97168282b86dcf9eee7f93c2f84496',
    status: PaymentRequestStatus.PENDING,
    attempts: 0,
    failureType: null,
    failureReason: null,
    nextRetryAt: null,
    processingStartedAt: null,
    completedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  const config = {
    get: vi.fn((key: string, def?: any) => {
      const map: Record<string, any> = {
        FAILURE_FAIL_TOKEN: 'FAIL',
        FAILURE_FLAKY_TOKEN: 'FLAKY',
        FAILURE_RANDOM_BASE: 0,
        FAILURE_RANDOM_CAP: 0,
        FAILURE_RANDOM_AMOUNT_DIVISOR: 100000,
        PAYMENT_MAX_ATTEMPTS: 4,
        PAYMENT_RETRY_BACKOFF_MS: '5000,30000,120000',
        PAYMENT_RETRY_JITTER_RATIO: 0,
        PROCESSING_TIMEOUT_MS: 120000,
        PAYMENT_REAPER_INTERVAL_MS: 30000,
      };
      return map[key] ?? def;
    }),
  };

  beforeEach(() => {
    tx = {
      paymentRequest: {
        create: vi.fn().mockResolvedValue(row),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue({ ...row, status: PaymentRequestStatus.CANCELLED, completedAt: new Date('2026-01-01T01:00:00.000Z') }),
      },
      paymentEvent: { create: vi.fn().mockResolvedValue({}) },
      outboxMessage: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma = {
      $transaction: vi.fn(async (cb: any) => cb(tx)),
      paymentRequest: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        findMany: vi.fn(),
      },
      outboxMessage: { findMany: vi.fn() },
    };
    service = new PaymentsService(prisma as any, config as any);
  });

  it('creates payment request, event, and outbox row atomically', async () => {
    const result = await service.submit('user-1', {
      amount: 25000,
      reference: 'ORDER-1',
      description: 'desc',
      idempotencyKey: 'idem-1',
    });

    expect(result.replayed).toBe(false);
    expect(result.request).toMatchObject({
      id: 'pr-1',
      userId: 'user-1',
      amount: '25000',
      status: PaymentRequestStatus.PENDING,
      idempotencyKey: 'idem-1',
    });

    expect(tx.paymentRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'user-1',
          amount: 25000n,
          reference: 'ORDER-1',
          description: 'desc',
          idempotencyKey: 'idem-1',
          status: PaymentRequestStatus.PENDING,
        }),
      }),
    );

    expect(tx.paymentEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paymentRequestId: 'pr-1',
          userId: 'user-1',
          type: PaymentEventType.CREATED,
          fromStatus: null,
          toStatus: PaymentRequestStatus.PENDING,
          attempt: 0,
        }),
      }),
    );

    expect(tx.outboxMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          aggregateType: 'payment_request',
          aggregateId: 'pr-1',
          eventType: 'payment_request.created',
          status: 'PENDING',
          payload: expect.objectContaining({
            id: 'pr-1',
            userId: 'user-1',
            amount: '25000',
            idempotencyKey: 'idem-1',
          }),
        }),
      }),
    );
  });

  it('returns existing request on idempotency key replay', async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: ['idempotency_key'] },
    });
    prisma.$transaction.mockRejectedValueOnce(p2002);
    prisma.paymentRequest.findUnique.mockResolvedValue(row);

    const result = await service.submit('user-1', {
      amount: 25000,
      reference: 'ORDER-1',
      description: 'desc',
      idempotencyKey: 'idem-1',
    });

    expect(result.replayed).toBe(true);
    expect(result.request.id).toBe('pr-1');
    expect(prisma.paymentRequest.findUnique).toHaveBeenCalledWith({
      where: { idempotencyKey: 'idem-1' },
      select: expect.any(Object),
    });
  });

  it('throws ConflictException when unique fires but row is missing', async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: ['idempotency_key'] },
    });
    prisma.$transaction.mockRejectedValueOnce(p2002);
    prisma.paymentRequest.findUnique.mockResolvedValue(null);

    await expect(
      service.submit('user-1', {
        amount: 25000,
        reference: 'ORDER-1',
        description: 'desc',
        idempotencyKey: 'idem-1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rethrows non-idempotency errors', async () => {
    prisma.$transaction.mockRejectedValueOnce(new Error('boom'));
    await expect(
      service.submit('user-1', {
        amount: 25000,
        reference: 'ORDER-1',
        description: 'desc',
        idempotencyKey: 'idem-1',
      }),
    ).rejects.toThrow('boom');
  });

  it('getByIdForUser returns owned request', async () => {
    prisma.paymentRequest.findFirst.mockResolvedValue(row);
    const result = await service.getByIdForUser('user-1', 'pr-1');
    expect(result.id).toBe('pr-1');
    expect(prisma.paymentRequest.findFirst).toHaveBeenCalledWith({
      where: { id: 'pr-1', userId: 'user-1' },
      select: expect.any(Object),
    });
  });

  it('getByIdForUser throws NotFoundException when missing', async () => {
    prisma.paymentRequest.findFirst.mockResolvedValue(null);
    await expect(service.getByIdForUser('user-1', 'missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('listForUser returns user requests ordered by createdAt desc', async () => {
    prisma.paymentRequest.findMany.mockResolvedValue([row]);
    const result = await service.listForUser('user-1');
    expect(result).toHaveLength(1);
    expect(result[0].amount).toBe('25000');
    expect(prisma.paymentRequest.findMany).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      orderBy: { createdAt: 'desc' },
      select: expect.any(Object),
    });
  });

  describe('cancel', () => {
    const actorUser = { id: 'user-1', email: 'u@t.local', role: UserRole.USER };
    const actorAdmin = { id: 'admin-1', email: 'a@t.local', role: UserRole.ADMIN };

    it('cancels own PENDING request and records CANCELLED event', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue({ ...row, status: PaymentRequestStatus.PENDING });
      const result = await service.cancel('pr-1', actorUser as any);
      expect(result.status).toBe(PaymentRequestStatus.CANCELLED);
      expect(tx.paymentRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'pr-1', status: { in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.QUEUED] } },
          data: expect.objectContaining({ status: PaymentRequestStatus.CANCELLED }),
        }),
      );
      expect(tx.paymentEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ type: PaymentEventType.CANCELLED, fromStatus: PaymentRequestStatus.PENDING, toStatus: PaymentRequestStatus.CANCELLED }),
        }),
      );
    });

    it('allows admin to cancel another user\'s PENDING request', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue({ ...row, userId: 'user-1', status: PaymentRequestStatus.PENDING });
      tx.paymentRequest.findUnique.mockResolvedValue({ ...row, status: PaymentRequestStatus.CANCELLED });
      const result = await service.cancel('pr-1', actorAdmin as any);
      expect(result.status).toBe(PaymentRequestStatus.CANCELLED);
    });

    it('rejects cancel by non-owner non-admin', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue({ ...row, userId: 'other-user', status: PaymentRequestStatus.PENDING });
      await expect(service.cancel('pr-1', actorUser as any)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('returns already-cancelled request idempotently', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue({ ...row, status: PaymentRequestStatus.CANCELLED });
      const result = await service.cancel('pr-1', actorUser as any);
      expect(result.status).toBe(PaymentRequestStatus.CANCELLED);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects cancelling SUCCEEDED request', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue({ ...row, status: PaymentRequestStatus.SUCCEEDED });
      await expect(service.cancel('pr-1', actorUser as any)).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects cancelling PROCESSING request', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue({ ...row, status: PaymentRequestStatus.PROCESSING });
      await expect(service.cancel('pr-1', actorUser as any)).rejects.toBeInstanceOf(ConflictException);
    });

    it('throws NotFound when request does not exist', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue(null);
      await expect(service.cancel('missing', actorUser as any)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('manualRetry', () => {
    const actorAdmin = { id: 'admin-1', email: 'a@t.local', role: UserRole.ADMIN };

    const failedTechnicalRow = {
      ...row,
      status: PaymentRequestStatus.FAILED,
      failureType: PaymentFailureType.TECHNICAL,
      attempts: 1,
      failureReason: 'FLAKY',
      nextRetryAt: null,
      completedAt: new Date('2026-01-01T02:00:00.000Z'),
    };

    it('retries FAILED TECHNICAL back to PENDING with nextRetryAt and RETRY_TRIGGERED event', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue(failedTechnicalRow);
      tx.paymentRequest.updateMany.mockResolvedValue({ count: 1 });
      tx.paymentRequest.findUnique.mockResolvedValue({
        ...failedTechnicalRow,
        status: PaymentRequestStatus.PENDING,
        nextRetryAt: new Date('2026-01-01T03:00:00.000Z'),
      });

      const result = await service.manualRetry('pr-1', actorAdmin as any, 'operator_retry');

      expect(result.status).toBe(PaymentRequestStatus.PENDING);
      expect(tx.paymentRequest.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'pr-1', status: { in: [PaymentRequestStatus.FAILED] } },
          data: expect.objectContaining({
            status: PaymentRequestStatus.PENDING,
            failureType: null,
            failureReason: null,
          }),
        }),
      );
      expect(tx.paymentEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: PaymentEventType.RETRY_TRIGGERED,
            fromStatus: PaymentRequestStatus.FAILED,
            toStatus: PaymentRequestStatus.PENDING,
          }),
        }),
      );
    });

    it('rejects retrying SUCCEEDED request', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue({ ...row, status: PaymentRequestStatus.SUCCEEDED });
      await expect(service.manualRetry('pr-1', actorAdmin as any)).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects retrying CANCELLED request', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue({ ...row, status: PaymentRequestStatus.CANCELLED });
      await expect(service.manualRetry('pr-1', actorAdmin as any)).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects retrying PENDING request', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue({ ...row, status: PaymentRequestStatus.PENDING });
      await expect(service.manualRetry('pr-1', actorAdmin as any)).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects retrying PROCESSING request', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue({ ...row, status: PaymentRequestStatus.PROCESSING });
      await expect(service.manualRetry('pr-1', actorAdmin as any)).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects retrying FAILED BUSINESS failure', async () => {
      const failedBusinessRow = {
        ...row,
        status: PaymentRequestStatus.FAILED,
        failureType: PaymentFailureType.BUSINESS,
        failureReason: 'INSUFFICIENT_BALANCE',
        attempts: 1,
      };
      prisma.paymentRequest.findUnique.mockResolvedValue(failedBusinessRow);
      await expect(service.manualRetry('pr-1', actorAdmin as any)).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects retry by non-owner non-admin', async () => {
      const actorUser = { id: 'user-2', email: 'u2@t.local', role: UserRole.USER };
      const failedByOther = { ...failedTechnicalRow, userId: 'user-1' };
      prisma.paymentRequest.findUnique.mockResolvedValue(failedByOther);
      await expect(service.manualRetry('pr-1', actorUser as any)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('returns NotFound when request missing', async () => {
      prisma.paymentRequest.findUnique.mockResolvedValue(null);
      await expect(service.manualRetry('missing', actorAdmin as any)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('listDlq', () => {
    it('lists FAILED payments joined with FAILED outbox rows', async () => {
      prisma.paymentRequest.findMany.mockResolvedValue([
        { ...row, status: PaymentRequestStatus.FAILED, failureType: PaymentFailureType.TECHNICAL, attempts: 2 },
      ]);
      prisma.outboxMessage.findMany.mockResolvedValue([
        {
          id: 'om-1',
          aggregateId: row.id,
          attempts: 3,
          lastError: 'rmq down',
          updatedAt: new Date(),
        },
      ]);

      const result = await service.listDlq(10);

      expect(result.items).toHaveLength(1);
      expect(result.items[0].status).toBe(PaymentRequestStatus.FAILED);
      expect(result.items[0].outboxMessageId).toBe('om-1');
      expect(result.items[0].lastError).toBe('rmq down');
    });

    it('includes outbox-only entries not tied to a payment', async () => {
      prisma.paymentRequest.findMany.mockResolvedValue([]);
      prisma.outboxMessage.findMany.mockResolvedValue([
        {
          id: 'om-2',
          aggregateId: 'no-such-payment',
          attempts: 1,
          lastError: 'publish failed',
          updatedAt: new Date(),
        },
      ]);

      const result = await service.listDlq(10);

      expect(result.items).toHaveLength(1);
      expect(result.items[0].status).toBe('OUTBOX_FAILED');
      expect(result.items[0].outboxMessageId).toBe('om-2');
    });
  });

});
