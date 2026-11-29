import { INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import request from 'supertest';
import { App } from 'supertest/types.ts';
import { PasswordHasher } from '@nestjs/authentication';
import { AppModule } from './../src/app.module.ts';
import { PrismaService } from '../src/common/db/prisma.service.ts';
import { RedisService } from '../src/common/redis/redis.service.ts';
import { RabbitmqService } from '../src/common/rabbitmq/rabbitmq.service.ts';

function e2ePayloadHash(amount: number, reference: string, description?: string, idempotencyKey?: string): string {
  const crypto = require('crypto');
  return crypto.createHash('sha256').update(`${amount}|${reference}|${description ?? ''}|${idempotencyKey ?? ''}`).digest('hex');
}

type UserRow = {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  balance: bigint;
  createdAt: Date;
  updatedAt: Date;
};

type TxRow = {
  id: string;
  userId: string;
  paymentRequestId: string | null;
  type: string;
  amount: bigint;
  balanceAfter: bigint;
  reference: string | null;
  description: string | null;
  createdAt: Date;
};

type PaymentRequestRow = {
  id: string;
  userId: string;
  amount: bigint;
  reference: string;
  description: string | null;
  idempotencyKey: string;
  requestPayloadHash: string | null;
  status: string;
  attempts: number;
  failureType: string | null;
  failureReason: string | null;
  nextRetryAt: Date | null;
  processingStartedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

type PaymentEventRow = {
  id: string;
  paymentRequestId: string;
  userId: string;
  type: string;
  fromStatus: string | null;
  toStatus: string | null;
  attempt: number | null;
  metadata: any;
  createdAt: Date;
};

type OutboxRow = {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: any;
  status: string;
  attempts: number;
  availableAt: Date;
  lockedAt: Date | null;
  publishedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

describe('App (e2e)', () => {
  let app: INestApplication<App>;
  let users: UserRow[];
  let txs: TxRow[];
  let paymentRequests: PaymentRequestRow[];
  let paymentEvents: PaymentEventRow[];
  let outboxMessages: OutboxRow[];
  let idSeq: number;

  const passwordHasher = new PasswordHasher({ logN: 10 });

  beforeEach(async () => {
    users = [];
    txs = [];
    paymentRequests = [];
    paymentEvents = [];
    outboxMessages = [];
    idSeq = 1;
    const adminHash = await passwordHasher.hash('Admin123!');
    const userHash = await passwordHasher.hash('Password123!');
    const now = new Date();
    users.push(
      {
        id: '00000000-0000-4000-8000-000000000001',
        email: 'admin@tops.local',
        passwordHash: adminHash,
        role: UserRole.ADMIN,
        balance: 0n,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        email: 'alice@tops.local',
        passwordHash: userHash,
        role: UserRole.USER,
        balance: 100000n,
        createdAt: now,
        updatedAt: now,
      },
    );

    const buildPrismaMock = () => {
      const userModel = {
        findUnique: async ({ where, select }: any) => {
          const found = users.find((u) =>
            where.id ? u.id === where.id : u.email === where.email,
          );
          if (!found) return null;
          if (!select) return { ...found };
          const out: any = {};
          for (const [k, v] of Object.entries(select)) {
            if (v) out[k] = (found as any)[k];
          }
          return out;
        },
        findMany: async ({ skip = 0, take, orderBy, select }: any) => {
          let rows = [...users];
          if (orderBy?.createdAt === 'desc') {
            rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          }
          rows = rows.slice(skip, take ? skip + take : undefined);
          return rows.map((row) => {
            if (!select) return { ...row };
            const out: any = {};
            for (const [k, v] of Object.entries(select)) {
              if (v) out[k] = (row as any)[k];
            }
            return out;
          });
        },
        count: async () => users.length,
        create: async ({ data, select }: any) => {
          if (users.some((u) => u.email === data.email)) {
            const { Prisma } = await import('@prisma/client');
            throw new Prisma.PrismaClientKnownRequestError('dup', {
              code: 'P2002',
              clientVersion: 'test',
              meta: { constraint: 'users_email_key', target: ['email'] },
            });
          }
          const row: UserRow = {
            id: `user-${++idSeq}`,
            email: data.email,
            passwordHash: data.passwordHash,
            role: data.role ?? UserRole.USER,
            balance: data.balance ?? 0n,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          users.push(row);
          if (!select) return { ...row };
          const out: any = {};
          for (const [k, v] of Object.entries(select)) {
            if (v) out[k] = (row as any)[k];
          }
          return out;
        },
        update: async ({ where, data, select }: any) => {
          const idx = users.findIndex((u) => u.id === where.id);
          if (idx < 0) throw new Error('not found');
          const current = users[idx];
          let balance = current.balance;
          if (data.balance?.increment !== undefined) {
            balance = balance + BigInt(data.balance.increment);
          } else if (data.balance !== undefined) {
            balance = BigInt(data.balance);
          }
          users[idx] = { ...current, ...data, balance, updatedAt: new Date() };
          const row = users[idx];
          if (!select) return { ...row };
          const out: any = {};
          for (const [k, v] of Object.entries(select)) {
            if (v) out[k] = (row as any)[k];
          }
          return out;
        },
      };
      const transactionModel = {
        findFirst: async ({ where, select }: any) => {
          const found = txs.find((t) => {
            if (where.userId && t.userId !== where.userId) return false;
            if (where.type && t.type !== where.type) return false;
            return true;
          });
          return found ? selectFields(found, select) : null;
        },
        create: async ({ data }: any) => {
          const row: TxRow = {
            id: `tx-${++idSeq}`,
            userId: data.userId,
            paymentRequestId: data.paymentRequestId ?? null,
            type: data.type,
            amount: BigInt(data.amount),
            balanceAfter: BigInt(data.balanceAfter),
            reference: data.reference ?? null,
            description: data.description ?? null,
            createdAt: new Date(),
          };
          txs.push(row);
          return row;
        },
      };

      const selectFields = (row: any, select: any) => {
        if (!select) return { ...row };
        const out: any = {};
        for (const [k, v] of Object.entries(select)) {
          if (v) out[k] = row[k];
        }
        return out;
      };

      const paymentRequestModel = {
        create: async ({ data, select }: any) => {
          if (paymentRequests.some((r) => r.idempotencyKey === data.idempotencyKey)) {
            const { Prisma } = await import('@prisma/client');
            throw new Prisma.PrismaClientKnownRequestError('dup', {
              code: 'P2002',
              clientVersion: 'test',
              meta: { target: ['idempotency_key'] },
            });
          }
          const now = new Date();
          const row: PaymentRequestRow = {
            id: `00000000-0000-4000-8000-${String(++idSeq).padStart(12, '0')}`,
            userId: data.userId,
            amount: BigInt(data.amount),
            reference: data.reference,
            description: data.description ?? null,
            idempotencyKey: data.idempotencyKey,
            requestPayloadHash: e2ePayloadHash(
              Number(data.amount),
              data.reference,
              data.description,
              data.idempotencyKey,
            ),
            status: data.status ?? 'PENDING',
            attempts: data.attempts ?? 0,
            failureType: data.failureType ?? null,
            failureReason: data.failureReason ?? null,
            nextRetryAt: data.nextRetryAt ?? null,
            processingStartedAt: data.processingStartedAt ?? null,
            completedAt: data.completedAt ?? null,
            createdAt: now,
            updatedAt: now,
          };
          paymentRequests.push(row);
          return selectFields(row, select);
        },
        findUnique: async ({ where, select }: any) => {
          const found = paymentRequests.find((r) =>
            where.id ? r.id === where.id : r.idempotencyKey === where.idempotencyKey,
          );
          return found ? selectFields(found, select) : null;
        },
        findFirst: async ({ where, select }: any) => {
          const found = paymentRequests.find((r) => {
            if (where.id && r.id !== where.id) return false;
            if (where.userId && r.userId !== where.userId) return false;
            if (where.idempotencyKey && r.idempotencyKey !== where.idempotencyKey) return false;
            return true;
          });
          return found ? selectFields(found, select) : null;
        },
        findMany: async ({ where, orderBy, select }: any) => {
          let rows = [...paymentRequests];
          if (where?.userId) rows = rows.filter((r) => r.userId === where.userId);
          if (orderBy?.createdAt === 'desc') {
            rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          }
          return rows.map((r) => selectFields(r, select));
        },
        updateMany: async ({ where, data }: any) => {
          let rows = [...paymentRequests];
          if (where.status?.in) rows = rows.filter((r) => where.status.in.includes(r.status));
          const updates = Object.entries(data ?? {}).map(([k, v]) => [k, v]);
          const changed = rows.map((r) => ({ ...r, ...Object.fromEntries(updates), updatedAt: new Date() }));
          changed.forEach((c) => {
            const idx = paymentRequests.findIndex((r) => r.id === c.id);
            if (idx >= 0) paymentRequests[idx] = c;
          });
          return { count: changed.length };
        },
      };

      const paymentEventModel = {
        create: async ({ data, select }: any) => {
          const row: PaymentEventRow = {
            id: `pe-${++idSeq}`,
            paymentRequestId: data.paymentRequestId,
            userId: data.userId,
            type: data.type,
            fromStatus: data.fromStatus ?? null,
            toStatus: data.toStatus ?? null,
            attempt: data.attempt ?? null,
            metadata: data.metadata ?? null,
            createdAt: new Date(),
          };
          paymentEvents.push(row);
          return selectFields(row, select);
        },
      };

      const outboxMessageModel = {
        create: async ({ data, select }: any) => {
          const now = new Date();
          const row: OutboxRow = {
            id: `ob-${++idSeq}`,
            aggregateType: data.aggregateType,
            aggregateId: data.aggregateId,
            eventType: data.eventType,
            payload: data.payload,
            status: data.status ?? 'PENDING',
            attempts: data.attempts ?? 0,
            availableAt: data.availableAt ?? now,
            lockedAt: data.lockedAt ?? null,
            publishedAt: data.publishedAt ?? null,
            lastError: data.lastError ?? null,
            createdAt: now,
            updatedAt: now,
          };
          outboxMessages.push(row);
          return selectFields(row, select);
        },
        findMany: async ({ where, take }: any) => {
          let rows = [...outboxMessages];
          if (where?.aggregateType) rows = rows.filter((r) => r.aggregateType === where.aggregateType);
          if (where?.status) rows = rows.filter((r) => r.status === where.status);
          return rows.slice(0, take ?? 100);
        },
      };

      const txClient = {
        user: userModel,
        transaction: transactionModel,
        paymentRequest: paymentRequestModel,
        paymentEvent: paymentEventModel,
        outboxMessage: outboxMessageModel,
      };

      return {
        $connect: async () => undefined,
        $disconnect: async () => undefined,
        $queryRaw: async () => 1,
        onModuleInit: async () => undefined,
        onModuleDestroy: async () => undefined,
        ...txClient,
        $transaction: async (arg: any) => {
          if (Array.isArray(arg)) return Promise.all(arg);
          return arg(txClient);
        },
      };
    };

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(buildPrismaMock())
      .overrideProvider(RedisService)
      .useValue({
        onModuleInit: () => undefined,
        onModuleDestroy: async () => undefined,
        ping: async () => 'PONG',
        getClient: () => ({ status: 'ready' }),
        isConfigured: () => true,
      })
      .overrideProvider(RabbitmqService)
      .useValue({
        onModuleInit: async () => undefined,
        onModuleDestroy: async () => undefined,
        ping: async () => true,
        getConnection: async () => ({}),
        close: async () => undefined,
      })
      .overrideProvider(PasswordHasher)
      .useValue(passwordHasher)
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api', { exclude: ['health', 'health/(.*)'] });
    app.useGlobalPipes(
      new StandardSchemaValidationPipe({
        transform: true,
      }),
    );
    await app.init();
  });

  async function login(email: string, password: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email, password })
      .expect(200);
    return res.body.accessToken;
  }

  it('GET /api returns service metadata', async () => {
    const response = await request(app.getHttpServer()).get('/api').expect(200);
    expect(response.body).toEqual({
      name: 'tops-task-payment-api',
      status: 'ok',
      docs: '/docs',
    });
  });

  it('GET /health/live returns ok', async () => {
    const response = await request(app.getHttpServer())
      .get('/health/live')
      .expect(200);
    expect(response.body.status).toBe('ok');
  });

  it('GET /health/ready reports dependency health', async () => {
    const response = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200);
    expect(response.body.status).toBe('ok');
  });

  it('POST /api/auth/register creates user and returns token', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email: 'new@tops.local', password: 'Password123!' })
      .expect(201);
    expect(response.body.user.email).toBe('new@tops.local');
  });

  it('POST /api/auth/register rejects duplicate email', async () => {
    await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email: 'alice@tops.local', password: 'Password123!' })
      .expect(409);
  });

  it('POST /api/auth/login returns token for valid credentials', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: 'alice@tops.local', password: 'Password123!' })
      .expect(200);
    expect(response.body.accessToken).toBeDefined();
  });

  it('POST /api/auth/login rejects invalid credentials with 401', async () => {
    await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: 'alice@tops.local', password: 'wrong-password' })
      .expect(401);
  });

  it('GET /api/users/me returns current user for valid bearer token', async () => {
    const token = await login('alice@tops.local', 'Password123!');
    const response = await request(app.getHttpServer())
      .get('/api/users/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(response.body.email).toBe('alice@tops.local');
    expect(response.body.balance).toBe('100000');
  });

  it('GET /api/users/me rejects missing token with 401', async () => {
    await request(app.getHttpServer()).get('/api/users/me').expect(401);
  });

  it('GET /api/users returns paginated list for admin', async () => {
    const token = await login('admin@tops.local', 'Admin123!');
    const response = await request(app.getHttpServer())
      .get('/api/users?page=1&limit=10')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(response.body.total).toBe(2);
    expect(response.body.items.length).toBe(2);
  });

  it('GET /api/users rejects non-admin user with 403', async () => {
    const token = await login('alice@tops.local', 'Password123!');
    await request(app.getHttpServer())
      .get('/api/users')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
  });

  it('GET /api/users/:id returns user for admin', async () => {
    const token = await login('admin@tops.local', 'Admin123!');
    const response = await request(app.getHttpServer())
      .get('/api/users/00000000-0000-4000-8000-000000000002')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(response.body.email).toBe('alice@tops.local');
  });

  it('POST /api/users/:id/credit credits balance and creates ledger entry', async () => {
    const token = await login('admin@tops.local', 'Admin123!');
    const response = await request(app.getHttpServer())
      .post('/api/users/00000000-0000-4000-8000-000000000002/credit')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 50000, reference: 'ADMIN-001', idempotencyKey: 'idem-credit-1', description: 'Recharge' })
      .expect(201);
    expect(response.body.balance).toBe('150000');
    expect(txs.length).toBe(1);
    expect(txs[0].type).toBe('CREDIT');
    expect(txs[0].amount).toBe(50000n);
  });

  it('POST /api/users/:id/credit rejects non-admin user with 403', async () => {
    const token = await login('alice@tops.local', 'Password123!');
    await request(app.getHttpServer())
      .post('/api/users/00000000-0000-4000-8000-000000000002/credit')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 100 })
      .expect(403);
  });

  it('POST /api/payments creates PENDING request with event and outbox row', async () => {
    const token = await login('alice@tops.local', 'Password123!');
    const response = await request(app.getHttpServer())
      .post('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        amount: 25000,
        reference: 'ORDER-1',
        description: 'Test order',
        idempotencyKey: 'idem-1',
      })
      .expect(202);

    expect(response.body).toMatchObject({
      userId: '00000000-0000-4000-8000-000000000002',
      amount: '25000',
      reference: 'ORDER-1',
      description: 'Test order',
      idempotencyKey: 'idem-1',
      status: 'PENDING',
      attempts: 0,
    });
    expect(paymentEvents.length).toBe(1);
    expect(paymentEvents[0].type).toBe('CREATED');
    expect(outboxMessages.length).toBe(1);
    expect(outboxMessages[0].aggregateType).toBe('payment_request');
    expect(outboxMessages[0].eventType).toBe('payment_request.created');
  });

  it('POST /api/payments replays same idempotency key without creating duplicates', async () => {
    const token = await login('alice@tops.local', 'Password123!');
    const payload = {
      amount: 25000,
      reference: 'ORDER-1',
      description: 'Test order',
      idempotencyKey: 'idem-dup',
    };
    const first = await request(app.getHttpServer())
      .post('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .send(payload)
      .expect(202);
    const second = await request(app.getHttpServer())
      .post('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .send(payload)
      .expect(202);

    expect(second.body.id).toBe(first.body.id);
    expect(paymentRequests.length).toBe(1);
    expect(paymentEvents.length).toBe(1);
    expect(outboxMessages.length).toBe(1);
  });

  it('GET /api/payments lists own requests', async () => {
    const token = await login('alice@tops.local', 'Password123!');
    await request(app.getHttpServer())
      .post('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        amount: 1000,
        reference: 'A',
        idempotencyKey: 'idem-a',
      })
      .expect(202);

    const response = await request(app.getHttpServer())
      .get('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0].reference).toBe('A');
  });

  it('GET /api/payments/:id returns own request and 404 for unknown', async () => {
    const token = await login('alice@tops.local', 'Password123!');
    const created = await request(app.getHttpServer())
      .post('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 1000, reference: 'A', idempotencyKey: 'idem-b' })
      .expect(202);

    const found = await request(app.getHttpServer())
      .get(`/api/payments/${created.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(found.body.id).toBe(created.body.id);

    await request(app.getHttpServer())
      .get('/api/payments/00000000-0000-4000-8000-999999999999')
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
  });

  it('POST /api/payments rejects missing auth with 401', async () => {
    await request(app.getHttpServer())
      .post('/api/payments')
      .send({ amount: 1000, reference: 'A', idempotencyKey: 'idem-z' })
      .expect(401);
  });

  it('POST /api/payments/:id/cancel lets owner cancel own PENDING request', async () => {
    const token = await login('alice@tops.local', 'Password123!');
    const created = await request(app.getHttpServer())
      .post('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 1000, reference: 'C-1', idempotencyKey: 'idem-cancel-1' })
      .expect(202);
    const cancelled = await request(app.getHttpServer())
      .post(`/api/payments/${created.body.id}/cancel`)
      .set('Authorization', `Bearer ${token}`)
      .expect(201);
    expect(cancelled.body.status).toBe('CANCELLED');
  });

  it('POST /api/payments/:id/cancel rejects non-owner with 403', async () => {
    const aliceToken = await login('alice@tops.local', 'Password123!');
    const created = await request(app.getHttpServer())
      .post('/api/payments')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ amount: 1000, reference: 'C-2', idempotencyKey: 'idem-cancel-2' })
      .expect(202);
    await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email: 'bob@tops.local', password: 'Password123!' })
      .expect(201);
    const bobToken = await login('bob@tops.local', 'Password123!');
    await request(app.getHttpServer())
      .post(`/api/payments/${created.body.id}/cancel`)
      .set('Authorization', `Bearer ${bobToken}`)
      .expect(403);
  });

  it('POST /api/payments/:id/cancel rejects missing auth with 401 and unknown id with 404', async () => {
    const token = await login('alice@tops.local', 'Password123!');
    await request(app.getHttpServer())
      .post('/api/payments/00000000-0000-4000-8000-000000000001/cancel')
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
    await request(app.getHttpServer())
      .post('/api/payments/00000000-0000-4000-8000-000000000001/cancel')
      .expect(401);
  });

  it('POST /api/payments/:id/retry rejects PENDING payment with 409 and missing auth with 401', async () => {
    const token = await login('alice@tops.local', 'Password123!');
    const created = await request(app.getHttpServer())
      .post('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 1000, reference: 'R-1', idempotencyKey: 'idem-retry-1' })
      .expect(202);
    await request(app.getHttpServer())
      .post(`/api/payments/${created.body.id}/retry`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'test' })
      .expect(409);
    await request(app.getHttpServer())
      .post(`/api/payments/${created.body.id}/retry`)
      .send({ reason: 'test' })
      .expect(401);
  });

  it('GET /api/payments/admin/dlq returns 200 for admin and 403 for user', async () => {
    const adminToken = await login('admin@tops.local', 'Admin123!');
    await request(app.getHttpServer())
      .get('/api/payments/admin/dlq')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const aliceToken = await login('alice@tops.local', 'Password123!');
    await request(app.getHttpServer())
      .get('/api/payments/admin/dlq')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(403);
  });

  it('GET /api/reports returns 200 for admin and 403 for user', async () => {
    const adminToken = await login('admin@tops.local', 'Admin123!');
    const res = await request(app.getHttpServer())
      .get('/api/reports?scope=payment')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(res.body.scope).toBe('payment');
    expect(typeof res.body.totalCount).toBe('number');
    expect(typeof res.body.totalAmount).toBe('string');
    const aliceToken = await login('alice@tops.local', 'Password123!');
    await request(app.getHttpServer())
      .get('/api/reports')
      .set('Authorization', `Bearer ${aliceToken}`)
      .expect(403);
  });

  it('reconciliation: idempotent replay does not duplicate payment requests', async () => {
    const token = await login('alice@tops.local', 'Password123!');
    const payload = { amount: 5000, reference: 'REC-1', idempotencyKey: 'idem-rec-1' };
    const first = await request(app.getHttpServer())
      .post('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .send(payload)
      .expect(202);
    const second = await request(app.getHttpServer())
      .post('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .send(payload)
      .expect(202);
    expect(second.body.id).toBe(first.body.id);
    const list = await request(app.getHttpServer())
      .get('/api/payments')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const matching = list.body.items.filter(
      (item: { id: string }) => item.id === first.body.id,
    );
    expect(matching).toHaveLength(1);
  });

  afterEach(async () => {
    await app.close();
  });
});
