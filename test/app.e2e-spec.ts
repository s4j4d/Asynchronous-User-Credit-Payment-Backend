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

describe('App (e2e)', () => {
  let app: INestApplication<App>;
  let users: UserRow[];
  let idSeq: number;

  const passwordHasher = new PasswordHasher({ logN: 10 });

  beforeEach(async () => {
    users = [];
    idSeq = 1;
    const adminHash = await passwordHasher.hash('Admin123!');
    const userHash = await passwordHasher.hash('Password123!');
    const now = new Date();
    users.push(
      {
        id: 'admin-1',
        email: 'admin@tops.local',
        passwordHash: adminHash,
        role: UserRole.ADMIN,
        balance: 0n,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'user-1',
        email: 'alice@tops.local',
        passwordHash: userHash,
        role: UserRole.USER,
        balance: 100000n,
        createdAt: now,
        updatedAt: now,
      },
    );

    const prismaMock = {
      $connect: async () => undefined,
      $disconnect: async () => undefined,
      $queryRaw: async () => 1,
      onModuleInit: async () => undefined,
      onModuleDestroy: async () => undefined,
      user: {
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
          users[idx] = { ...users[idx], ...data, updatedAt: new Date() };
          const row = users[idx];
          if (!select) return { ...row };
          const out: any = {};
          for (const [k, v] of Object.entries(select)) {
            if (v) out[k] = (row as any)[k];
          }
          return out;
        },
      },
    };

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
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
    expect(response.body.timestamp).toBeDefined();
  });

  it('GET /health/ready reports dependency health', async () => {
    const response = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200);
    expect(response.body.status).toBe('ok');
    expect(response.body.details.database.status).toBe('up');
    expect(response.body.details.redis.status).toBe('up');
    expect(response.body.details.rabbitmq.status).toBe('up');
  });

  it('POST /api/auth/register creates user and returns token', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email: 'new@tops.local', password: 'Password123!' })
      .expect(201);

    expect(response.body.accessToken).toBeDefined();
    expect(response.body.user.email).toBe('new@tops.local');
    expect(response.body.user.role).toBe('USER');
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
    expect(response.body.user.email).toBe('alice@tops.local');
  });

  it('POST /api/auth/login rejects invalid credentials with 401', async () => {
    await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: 'alice@tops.local', password: 'wrong-password' })
      .expect(401);
  });

  it('GET /api/auth/me returns current user for valid bearer token', async () => {
    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: 'alice@tops.local', password: 'Password123!' })
      .expect(200);

    const response = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);

    expect(response.body.email).toBe('alice@tops.local');
    expect(response.body.role).toBe('USER');
  });

  it('GET /api/auth/me rejects missing token with 401', async () => {
    await request(app.getHttpServer()).get('/api/auth/me').expect(401);
  });

  afterEach(async () => {
    await app.close();
  });
});
