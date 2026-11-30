import { OutboxStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OutboxPublisherService } from './outbox.service.ts';
import { OUTBOX_EVENT, PAYMENTS_EXCHANGE, PAYMENTS_ROUTING_KEY } from './constants/outbox.constants.ts';

type Row = {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
  attempts: number;
  status: OutboxStatus;
  availableAt: Date;
  lockedAt: Date | null;
  publishedAt: Date | null;
  lastError: string | null;
};

describe('OutboxPublisherService', () => {
  let service: OutboxPublisherService;
  let rows: Row[];
  let publish: ReturnType<typeof vi.fn>;
  let prisma: any;

  beforeEach(async () => {
    rows = [
      {
        id: 'ob-1',
        aggregateType: 'payment_request',
        aggregateId: 'pr-1',
        eventType: OUTBOX_EVENT.PAYMENT_REQUEST_CREATED,
        payload: { id: 'pr-1', amount: '100' },
        attempts: 0,
        status: OutboxStatus.PENDING,
        availableAt: new Date(Date.now() - 1000),
        lockedAt: null,
        publishedAt: null,
        lastError: null,
      },
    ];
    publish = vi.fn().mockResolvedValue(undefined);

    const tx = {
      outboxMessage: {
        findMany: vi.fn(async ({ where }: any) => {
          if (where.lockedAt instanceof Date) {
            return rows
              .filter((r) => where.id.in.includes(r.id) && r.lockedAt?.getTime() === where.lockedAt.getTime())
              .map(({ id, aggregateType, aggregateId, eventType, payload, attempts }) => ({
                id,
                aggregateType,
                aggregateId,
                eventType,
                payload,
                attempts,
              }));
          }
          return rows
            .filter((r) => r.status === OutboxStatus.PENDING && r.availableAt <= where.availableAt.lte)
            .slice(0, where.take ?? 20)
            .map(({ id, aggregateType, aggregateId, eventType, payload, attempts }) => ({
              id,
              aggregateType,
              aggregateId,
              eventType,
              payload,
              attempts,
            }));
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const row of rows) {
            if (!where.id.in.includes(row.id)) continue;
            if (row.status !== OutboxStatus.PENDING) continue;
            row.lockedAt = data.lockedAt;
            count += 1;
          }
          return { count };
        }),
      },
    };

    prisma = {
      $transaction: vi.fn(async (cb: any) => cb(tx)),
      outboxMessage: {
        update: vi.fn(async ({ where, data }: any) => {
          const row = rows.find((r) => r.id === where.id);
          if (!row) throw new Error('missing');
          Object.assign(row, data);
          return row;
        }),
      },
    };

    const config = {
      get: vi.fn((key: string, def?: any) => {
        const map: Record<string, any> = {
          'app.outbox.batchSize': 20,
          'app.outbox.publishMaxAttempts': 3,
          'app.outbox.pollIntervalMs': 1000,
        };
        return map[key] ?? def;
      }),
    };

    service = new OutboxPublisherService(prisma, { publish } as any, config as any);
    await service.start();
  });

  it('publishes pending outbox rows and marks them PUBLISHED', async () => {
    const count = await service.pollOnce();

    expect(count).toBe(1);
    expect(publish).toHaveBeenCalledWith(
      PAYMENTS_EXCHANGE,
      PAYMENTS_ROUTING_KEY.CREATED,
      expect.objectContaining({
        messageId: 'ob-1',
        eventType: OUTBOX_EVENT.PAYMENT_REQUEST_CREATED,
        aggregateId: 'pr-1',
      }),
    );
    expect(rows[0].status).toBe(OutboxStatus.PUBLISHED);
    expect(rows[0].publishedAt).toBeInstanceOf(Date);
    expect(rows[0].lockedAt).toBeNull();
  });

  it('marks failed publish as PENDING with backoff when attempts remain', async () => {
    publish.mockRejectedValueOnce(new Error('rmq down'));
    const count = await service.pollOnce();

    expect(count).toBe(0);
    expect(rows[0].status).toBe(OutboxStatus.PENDING);
    expect(rows[0].attempts).toBe(1);
    expect(rows[0].lastError).toContain('rmq down');
    expect(rows[0].availableAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('marks message FAILED after max publish attempts', async () => {
    rows[0].attempts = 2;
    publish.mockRejectedValueOnce(new Error('still down'));
    const count = await service.pollOnce();

    expect(count).toBe(0);
    expect(rows[0].status).toBe(OutboxStatus.FAILED);
    expect(rows[0].attempts).toBe(3);
    expect(rows[0].lockedAt).toBeNull();
  });
});
