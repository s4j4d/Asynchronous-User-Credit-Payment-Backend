import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { PasswordHasher } from '@nestjs/authentication';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from '../src/common/db/prisma.service.js';
import { RedisService } from '../src/common/redis/redis.service.js';
import { RabbitmqService } from '../src/common/rabbitmq/rabbitmq.service.js';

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

describe('App (e2e)', () => {
  let app: INestApplication<App>;
  let users: UserRow[];
  let txs: TxRow[];
  let idSeq: number;

  const passwordHasher = new PasswordHasher({ logN: 10 });

  beforeEach(async () => {
    users = [];
    txs = [];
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
      return {
        $connect: async () => undefined,
        $disconnect: async () => undefined,
        $queryRaw: async () => 1,
        onModuleInit: async () => undefined,
        onModuleDestroy: async () => undefined,
        user: userModel,
        transaction: transactionModel,
        $transaction: async (arg: any) => {
          if (Array.isArray(arg)) return Promise.all(arg);
          return arg({ user: userModel, transaction: transactionModel });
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
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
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
      .send({ amount: 50000, reference: 'ADMIN-001', description: 'Recharge' })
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

  afterEach(async () => {
    await app.close();
  });
});
