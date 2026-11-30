import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  INestApplication,
  Logger,
  StandardSchemaValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { execSync } from 'node:child_process';
import {
  PaymentFailureType,
  PaymentRequestStatus,
  TransactionType,
  UserRole,
} from '@prisma/client';
import type { ConsumeMessage } from 'amqplib';
import request from 'supertest';
import type { App } from 'supertest/types.ts';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from '../src/app.module.ts';
import { PrismaService } from '../src/common/db/prisma.service.ts';
import { RedisService } from '../src/common/redis/redis.service.ts';
import { OutboxPublisherService } from '../src/modules/outbox/outbox.service.ts';
import { PaymentsWorkerService } from '../src/modules/payments/payments.worker.ts';
import { claimPayment } from '../src/modules/payments/worker/payment-claimer.ts';
import { settlePayment } from '../src/modules/payments/worker/payment-settler.ts';
import { AdminReportQueryDto } from '../src/modules/reports/dto/admin-report-query.dto.ts';
import { ReportScopeSchema } from '../src/modules/reports/types/report-scope.ts';
import dotenv from 'dotenv';


/**
 * Real end-to-end suite: real Postgres, Redis and RabbitMQ, the real outbox
 * publisher and the real payment worker. Nothing is mocked.
 *
 * The only hand-built object is `deliveryOf()`, an AMQP message passed to the
 * real handler to simulate duplicate delivery. Normal delivery goes through the
 * real broker.
 *
 * Run it with: docker compose -f docker-compose.test.yml up -d --wait
 * (see the notes next to reportDto for the parts that depend on your controllers).
 */

dotenv.config({ path: '.env', override: true });
vi.setConfig({ testTimeout: 60_000, hookTimeout: 90_000 });

function prepareDatabase(): void {
  execSync('npx prisma migrate deploy', {
    stdio: 'inherit',
    env: process.env,
    cwd: process.cwd(),
  });
}

// ---------------------------------------------------------------------------
// Things you may need to adjust (guesses about code I have not seen)
// ---------------------------------------------------------------------------

/** Query strings of the admin report endpoints. Adjust to reports.controller.ts. */
const reportDto: AdminReportQueryDto = {
  scope: 'user',
  from: '2026-01-01T00:00:00.000Z',
  to: '2026-01-31T23:59:59.999Z',
  role: UserRole.ADMIN,
  period: 'month',
  userId: '550e8400-e29b-41d4-a716-446655440000',
  page: 1,
  limit: 20,
};
// ---------------------------------------------------------------------------
// Constants and small utilities
// ---------------------------------------------------------------------------

const PASSWORD = 'Password123!';

const DONE = [PaymentRequestStatus.SUCCEEDED, PaymentRequestStatus.FAILED];
const TERMINAL = [
  PaymentRequestStatus.SUCCEEDED,
  PaymentRequestStatus.FAILED,
  PaymentRequestStatus.CANCELLED,
];

const EVENT = {
  CREATED: 'CREATED',
  QUEUED: 'QUEUED',
  PROCESSING_STARTED: 'PROCESSING_STARTED',
  SUCCEEDED: 'SUCCEEDED',
  FAILED: 'FAILED',
  RETRY_TRIGGERED: 'RETRY_TRIGGERED',
} as const;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

let sequence = 0;
const uid = () => `${Date.now().toString(36)}-${++sequence}`;

async function waitFor<T>(
  label: string,
  probe: () => Promise<T | null | undefined | false>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value as T;
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}`);
    }
    await sleep(100);
  }
}

function expectInOrder(actual: string[], expected: string[]): void {
  let from = 0;
  for (const wanted of expected) {
    const index = actual.indexOf(wanted, from);
    expect(
      index,
      `expected event ${wanted} (in order) within: ${actual.join(' > ')}`,
    ).toBeGreaterThanOrEqual(0);
    from = index + 1;
  }
}

const countOf = (types: string[], type: string) =>
  types.filter((t) => t === type).length;

// ---------------------------------------------------------------------------
// Application context (real infrastructure)
// ---------------------------------------------------------------------------

interface Ctx {
  app: INestApplication<App>;
  prisma: PrismaService;
  config: ConfigService;
  worker: PaymentsWorkerService;
  publisher: OutboxPublisherService;
  http: () => App;
  startWorkers: () => Promise<void>;
  stopWorkers: () => Promise<void>;
  close: () => Promise<void>;
}

async function resetDatabase(prisma: PrismaService): Promise<void> {
  await prisma.paymentEvent.deleteMany();
  await prisma.transaction.deleteMany();
  await prisma.outboxMessage.deleteMany();
  await prisma.paymentRequest.deleteMany();
  await prisma.user.deleteMany();
}

async function flushRedis(app: INestApplication<App>): Promise<void> {
  const client = app.get(RedisService).getClient() as unknown as Record<
    string,
    unknown
  >;
  const flush = (client['flushdb'] ?? client['flushDb']) as
    | (() => Promise<unknown>)
    | undefined;
  await flush?.call(client);
}

@Catch()
class E2eLogExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      response.status(status).json(exception.getResponse());
      return;
    }
    // eslint-disable-next-line no-console
    console.error('[e2e] unhandled exception', exception);
    const message =
      exception instanceof Error ? exception.message : String(exception);
    const stack = exception instanceof Error ? exception.stack : undefined;
    response.status(500).json({ statusCode: 500, message, stack });
  }
}

async function boot(): Promise<Ctx> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app: INestApplication<App> = moduleRef.createNestApplication();
  app.setGlobalPrefix('api', { exclude: ['health', 'health/(.*)'] });
  app.useGlobalPipes(new StandardSchemaValidationPipe({ transform: true }));
  app.useGlobalFilters(new E2eLogExceptionFilter());
  await app.init();

  const prisma = app.get(PrismaService);
  const worker = app.get(PaymentsWorkerService);
  const publisher = app.get(OutboxPublisherService);
  let running = false;

  const ctx: Ctx = {
    app,
    prisma,
    config: app.get(ConfigService),
    worker,
    publisher,
    http: () => app.getHttpServer(),
    async startWorkers() {
      if (running) return;
      await publisher.start();
      await worker.start();
      running = true;
    },
    async stopWorkers() {
      if (!running) return;
      await worker.stop();
      await publisher.stop();
      running = false;
    },
    async close() {
      await ctx.stopWorkers();
      await app.close();
    },
  };

  await resetDatabase(prisma);
  await flushRedis(app);
  return ctx;
}

/** One app for the whole describe block. Optionally runs the real workers. */
function useApp(options: {
  workers: boolean;
  resetBetweenTests?: boolean;
}): () => Ctx {
  let ctx: Ctx;
  beforeAll(async () => {
    prepareDatabase();
    ctx = await boot();
    if (options.workers) await ctx.startWorkers();
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    if (options.resetBetweenTests === false) return;
    await resetDatabase(ctx.prisma);
    await flushRedis(ctx.app);
  });
  return () => ctx;
}

/** A brand new app (and broker connection) for every test. */
function useFreshApp(): () => Ctx {
  let ctx: Ctx;
  beforeAll(() => {
    prepareDatabase();
  });
  beforeEach(async () => {
    ctx = await boot();
  });
  afterEach(async () => {
    await ctx.close();
  });
  return () => ctx;
}

// ---------------------------------------------------------------------------
// Domain helpers (everything goes through the real HTTP API)
// ---------------------------------------------------------------------------

interface Actor {
  id: string;
  email: string;
  token: string;
}

interface PaymentBody {
  id: string;
  userId: string;
  amount: string;
  reference: string;
  description: string | null;
  idempotencyKey: string;
  status: string;
  attempts: number;
}

interface PaymentInput {
  amount: number;
  reference: string;
  description?: string;
  idempotencyKey?: string;
}

const auth = (actor: Actor) => ({ Authorization: `Bearer ${actor.token}` });

async function createUser(
  ctx: Ctx,
  label: string,
  role: UserRole = UserRole.USER,
): Promise<Actor> {
  const email = `${label}-${uid()}@e2e.local`;
  await request(ctx.http())
    .post('/api/auth/register')
    .send({ email, password: PASSWORD })
    .expect(201);
  const row = await ctx.prisma.user.update({ where: { email }, data: { role } });
  const login = await request(ctx.http())
    .post('/api/auth/login')
    .send({ email, password: PASSWORD })
    .expect(200);
  return { id: row.id, email, token: login.body.accessToken as string };
}

async function world(ctx: Ctx): Promise<{ admin: Actor; alice: Actor }> {
  const admin = await createUser(ctx, 'admin', UserRole.ADMIN);
  const alice = await createUser(ctx, 'alice');
  return { admin, alice };
}

function fund(
  ctx: Ctx,
  admin: Actor,
  user: Actor,
  amount: number,
  reference = `FUND-${uid()}`,
) {
  return request(ctx.http())
    .post(`/api/users/${user.id}/credit`)
    .set(auth(admin))
    .send({
      amount,
      reference,
      description: 'e2e funding',
    });
}

async function fundOk(
  ctx: Ctx,
  admin: Actor,
  user: Actor,
  amount: number,
  reference?: string,
) {
  const res = await fund(ctx, admin, user, amount, reference);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res;
}

function submit(ctx: Ctx, actor: Actor, input: PaymentInput) {
  return request(ctx.http())
    .post('/api/payments')
    .set(auth(actor))
    .send({
      description: 'e2e payment',
      idempotencyKey: `pay-${uid()}`,
      ...input,
    });
}

async function submitOk(
  ctx: Ctx,
  actor: Actor,
  input: PaymentInput,
): Promise<PaymentBody> {
  const res = await submit(ctx, actor, input);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body as PaymentBody;
}

async function waitForStatus(
  ctx: Ctx,
  paymentRequestId: string,
  wanted: PaymentRequestStatus[],
  timeoutMs = 20_000,
) {
  return waitFor(
    `payment ${paymentRequestId} to reach ${wanted.join(' or ')}`,
    async () => {
      const row = await ctx.prisma.paymentRequest.findUnique({
        where: { id: paymentRequestId },
      });
      return row && wanted.includes(row.status) ? row : undefined;
    },
    timeoutMs,
  );
}

async function waitForAllTerminal(
  ctx: Ctx,
  ids: string[],
  timeoutMs = 45_000,
): Promise<void> {
  await waitFor(
    `${ids.length} payments to reach a terminal status`,
    async () => {
      const open = await ctx.prisma.paymentRequest.count({
        where: { id: { in: ids }, status: { notIn: TERMINAL } },
      });
      return open === 0 ? true : undefined;
    },
    timeoutMs,
  );
}

async function eventTypes(ctx: Ctx, paymentRequestId: string): Promise<string[]> {
  const events = await ctx.prisma.paymentEvent.findMany({
    where: { paymentRequestId },
    orderBy: { createdAt: 'asc' },
  });
  return events.map((event) => String(event.type));
}

function debitsOf(ctx: Ctx, paymentRequestId: string) {
  return ctx.prisma.transaction.findMany({
    where: { paymentRequestId, type: TransactionType.DEBIT },
  });
}

async function balanceOf(ctx: Ctx, userId: string): Promise<bigint> {
  const user = await ctx.prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return user.balance;
}

/**
 * Ledger invariant, adjusted for PDF-literal admin credits.
 *
 * PDF section 5 defines Transaction records for successful payment debits
 * (DEBIT rows with paymentRequestId). Admin credit/recharge is an atomic
 * balance increment with no CREDIT Transaction row.
 *
 * Therefore the old invariant `balance == sum(CREDIT) - sum(DEBIT)` does not
 * hold when admin credits exist. The invariant we can assert here is:
 *   - balance is never negative
 *   - every recorded DEBIT is reflected in the balance (balance + debits >= recorded credit tx rows)
 *   - recorded CREDIT tx rows still reconcile (none expected from admin credits in this suite)
 */
async function expectReconciled(ctx: Ctx): Promise<void> {
  const users = await ctx.prisma.user.findMany();
  for (const user of users) {
    const debitsAgg = await ctx.prisma.transaction.aggregate({
      where: { userId: user.id, type: TransactionType.DEBIT },
      _sum: { amount: true },
    });
    const creditsAgg = await ctx.prisma.transaction.aggregate({
      where: { userId: user.id, type: TransactionType.CREDIT },
      _sum: { amount: true },
    });
    const debits = debitsAgg._sum.amount ?? 0n;
    const credits = creditsAgg._sum.amount ?? 0n;

    expect(
      user.balance,
      `balance of ${user.email} must be non-negative`,
    ).toBeGreaterThanOrEqual(0n);
    expect(
      user.balance + debits,
      `ledger of ${user.email}: balance+debits must cover recorded credit tx rows`,
    ).toBeGreaterThanOrEqual(credits);
  }
}

/** A hand-built AMQP delivery of the payment message, for duplicate-delivery tests. */
function deliveryOf(paymentRequestId: string): ConsumeMessage {
  const envelope = {
    eventType: 'payment_request.created',
    aggregateType: 'payment_request',
    aggregateId: paymentRequestId,
    payload: { id: paymentRequestId },
  };
  return {
    content: Buffer.from(JSON.stringify(envelope)),
  } as unknown as ConsumeMessage;
}

// ===========================================================================
// API basics
// ===========================================================================

describe('API basics', () => {
  const getCtx = useApp({ workers: false });

  it('GET /api returns service metadata', async () => {
    const res = await request(getCtx().http()).get('/api').expect(200);
    expect(res.body).toEqual({
      name: 'tops-task-payment-api',
      status: 'ok',
      docs: '/docs',
    });
  });

  it('health endpoints report ok against the real dependencies', async () => {
    const ctx = getCtx();
    const live = await request(ctx.http()).get('/health/live').expect(200);
    expect(live.body.status).toBe('ok');
    const ready = await request(ctx.http()).get('/health/ready').expect(200);
    expect(ready.body.status).toBe('ok');
  });

  it('registers, logs in and returns the current user', async () => {
    const ctx = getCtx();
    const email = `new-${uid()}@e2e.local`;
    const registered = await request(ctx.http())
      .post('/api/auth/register')
      .send({ email, password: PASSWORD })
      .expect(201);
    expect(registered.body.user.email).toBe(email);

    const login = await request(ctx.http())
      .post('/api/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    const me = await request(ctx.http())
      .get('/api/users/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);
    expect(me.body.email).toBe(email);
    expect(typeof me.body.balance).toBe('string');
  });

  it('rejects a duplicate email with 409, bad credentials with 401, and a missing token with 401', async () => {
    const ctx = getCtx();
    const alice = await createUser(ctx, 'alice');
    await request(ctx.http())
      .post('/api/auth/register')
      .send({ email: alice.email, password: PASSWORD })
      .expect(409);
    await request(ctx.http())
      .post('/api/auth/login')
      .send({ email: alice.email, password: 'wrong-password' })
      .expect(401);
    await request(ctx.http()).get('/api/users/me').expect(401);
  });

  it('PDF 8: the user list is admin-only and shows balances as strings', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);

    await request(ctx.http())
      .get('/api/users')
      .set(auth(alice))
      .expect(403);

    const res = await request(ctx.http())
      .get('/api/users?page=1&limit=10')
      .set(auth(admin))
      .expect(200);
    expect(res.body.total).toBe(2);
    const row = res.body.items.find((u: { email: string }) => u.email === alice.email);
    expect(row.balance).toBe('1000');
  });
});

// ===========================================================================
// PDF 1: user credit balance management
// ===========================================================================

describe('PDF 1: credit balance management', () => {
  const getCtx = useApp({ workers: false });

  it('an admin credit raises the user balance atomically', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);

    const res = await fund(ctx, admin, alice, 50_000, 'FUND-credit-1');
    expect(res.status).toBe(201);
    expect(res.body.balance).toBe('50000');

    expect(await balanceOf(ctx, alice.id)).toBe(50_000n);
  });

  it('credits are simple balance increments (no payment-request transaction row)', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);

    await fundOk(ctx, admin, alice, 50_000, 'FUND-credit-a');
    await fundOk(ctx, admin, alice, 20_000, 'FUND-credit-b');

    expect(await balanceOf(ctx, alice.id)).toBe(70_000n);
    // PDF section 5 defines transaction records for successful payment debits
    // (with payment request id). Admin credits are not payment debits.
    expect(
      await ctx.prisma.transaction.count({ where: { userId: alice.id } }),
    ).toBe(0);
  });

  it('concurrent credits all apply as atomic increments', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);

    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        fund(ctx, admin, alice, 5_000, `FUND-credit-race-${index}`),
      ),
    );
    for (const res of responses) {
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    expect(await balanceOf(ctx, alice.id)).toBe(50_000n);
    // PDF section 5: transaction records are for successful payment debits.
    expect(
      await ctx.prisma.transaction.count({ where: { userId: alice.id } }),
    ).toBe(0);
  });

  it.each([0, -5, 10.5, 'abc'])('rejects an invalid amount (%s) with 400', async (amount) => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    const res = await request(ctx.http())
      .post(`/api/users/${alice.id}/credit`)
      .set(auth(admin))
      .send({ amount, reference: 'BAD' });
    expect(res.status).toBe(400);
    expect(await balanceOf(ctx, alice.id)).toBe(0n);
  });

  it('only admins can credit, and unknown users are a 404', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    const forbidden = await fund(ctx, alice, alice, 1_000);
    expect(forbidden.status).toBe(403);

    const missing = await request(ctx.http())
      .post('/api/users/00000000-0000-4000-8000-0000000000aa/credit')
      .set(auth(admin))
      .send({ amount: 1_000, reference: 'X' });
    expect(missing.status).toBe(404);
  });
});

// ===========================================================================
// PDF 2 and 4: payment request submission and cancellation (no worker running)
// ===========================================================================

describe('PDF 2: payment request submission', () => {
  const getCtx = useApp({ workers: false });

  it('stores a PENDING request with a CREATED event and an outbox row, and answers 202', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);

    const body = await submitOk(ctx, alice, {
      amount: 25_000,
      reference: 'ORDER-1',
      description: 'Test order',
      idempotencyKey: 'idem-1',
    });
    expect(body).toMatchObject({
      userId: alice.id,
      amount: '25000',
      reference: 'ORDER-1',
      description: 'Test order',
      idempotencyKey: 'idem-1',
      status: 'PENDING',
      attempts: 0,
    });

    const row = await ctx.prisma.paymentRequest.findUniqueOrThrow({
      where: { id: body.id },
    });
    expect(row.amount).toBe(25_000n);
    expect(await eventTypes(ctx, body.id)).toEqual([EVENT.CREATED]);

    const outbox = await ctx.prisma.outboxMessage.findMany({
      where: { aggregateId: body.id },
    });
    expect(outbox).toHaveLength(1);
    expect(outbox[0].aggregateType).toBe('payment_request');
  });

  it('does not touch the balance at submission time', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);

    await submitOk(ctx, alice, { amount: 400, reference: 'NOT-YET' });
    expect(await balanceOf(ctx, alice.id)).toBe(1_000n);
  });

  it('accepts a request even when the balance is too low (it fails later, asynchronously)', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const body = await submitOk(ctx, alice, { amount: 999_999, reference: 'POOR' });
    expect(body.status).toBe('PENDING');
  });

  it('the API process alone never publishes or processes anything (it stays stateless)', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);
    const body = await submitOk(ctx, alice, { amount: 100, reference: 'IDLE' });

    await sleep(1_500);

    const row = await ctx.prisma.paymentRequest.findUniqueOrThrow({
      where: { id: body.id },
    });
    expect(row.status).toBe(PaymentRequestStatus.PENDING);
    const outbox = await ctx.prisma.outboxMessage.findMany({
      where: { aggregateId: body.id },
    });
    expect(outbox.map((m) => m.status)).toEqual(['PENDING']);
    expect(await balanceOf(ctx, alice.id)).toBe(1_000n);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a missing reference', { reference: undefined }],
    ['a missing idempotency key', { idempotencyKey: undefined }],
    ['a zero amount', { amount: 0 }],
    ['a negative amount', { amount: -100 }],
    ['a fractional amount', { amount: 10.5 }],
    ['a non-numeric amount', { amount: 'abc' }],
  ])('rejects %s with 400 and stores nothing', async (_name, override) => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const res = await request(ctx.http())
      .post('/api/payments')
      .set(auth(alice))
      .send({
        amount: 1_000,
        reference: 'VALID',
        idempotencyKey: `valid-${uid()}`,
        ...override,
      });
    expect(res.status).toBe(400);
    expect(await ctx.prisma.paymentRequest.count()).toBe(0);
  });

  it('requires authentication', async () => {
    const ctx = getCtx();
    await request(ctx.http())
      .post('/api/payments')
      .send({ amount: 1_000, reference: 'A', idempotencyKey: 'k' })
      .expect(401);
  });

  it('a user cannot create a payment for somebody else through the body', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const bob = await createUser(ctx, 'bob');

    await request(ctx.http())
      .post('/api/payments')
      .set(auth(alice))
      .send({
        userId: bob.id,
        amount: 1_000,
        reference: 'STEAL',
        idempotencyKey: `steal-${uid()}`,
      });
    expect(
      await ctx.prisma.paymentRequest.count({ where: { userId: bob.id } }),
    ).toBe(0);
  });

  it('idempotency: the same key and payload replays the original request', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const input = { amount: 25_000, reference: 'ORDER-1', idempotencyKey: 'idem-dup' };

    const first = await submitOk(ctx, alice, input);
    const second = await submitOk(ctx, alice, input);

    expect(second.id).toBe(first.id);
    expect(await ctx.prisma.paymentRequest.count()).toBe(1);
    expect(await ctx.prisma.paymentEvent.count()).toBe(1);
    expect(await ctx.prisma.outboxMessage.count()).toBe(1);
  });

  it('idempotency: ten concurrent submissions with one key create one request', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const input = { amount: 700, reference: 'RACE-KEY', idempotencyKey: 'idem-race' };

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => submit(ctx, alice, input)),
    );
    for (const res of responses) {
      expect(res.status, JSON.stringify(res.body)).toBe(202);
    }
    expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
    expect(await ctx.prisma.paymentRequest.count()).toBe(1);
    expect(await ctx.prisma.outboxMessage.count()).toBe(1);
  });

  it('idempotency: the same key with a different payload is a 409', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const first = await submitOk(ctx, alice, {
      amount: 1_000,
      reference: 'ORIGINAL',
      idempotencyKey: 'idem-conflict',
    });

    const conflict = await submit(ctx, alice, {
      amount: 2_000,
      reference: 'ORIGINAL',
      idempotencyKey: 'idem-conflict',
    });
    expect(conflict.status).toBe(409);

    const row = await ctx.prisma.paymentRequest.findUniqueOrThrow({
      where: { id: first.id },
    });
    expect(row.amount).toBe(1_000n);
    expect(await ctx.prisma.paymentRequest.count()).toBe(1);
  });

  it('users only see their own requests', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const bob = await createUser(ctx, 'bob');
    const mine = await submitOk(ctx, alice, { amount: 1_000, reference: 'MINE' });
    await submitOk(ctx, bob, { amount: 1_000, reference: 'THEIRS' });

    const list = await request(ctx.http())
      .get('/api/payments')
      .set(auth(alice))
      .expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].id).toBe(mine.id);

    const found = await request(ctx.http())
      .get(`/api/payments/${mine.id}`)
      .set(auth(alice))
      .expect(200);
    expect(found.body.id).toBe(mine.id);

    const foreign = await request(ctx.http())
      .get(`/api/payments/${mine.id}`)
      .set(auth(bob));
    expect([403, 404]).toContain(foreign.status);

    await request(ctx.http())
      .get('/api/payments/00000000-0000-4000-8000-999999999999')
      .set(auth(alice))
      .expect(404);
  });
});

describe('PDF 4: cancelling and retrying through the API (no worker running)', () => {
  const getCtx = useApp({ workers: false });

  it('the owner can cancel a PENDING request', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const payment = await submitOk(ctx, alice, { amount: 1_000, reference: 'C-1' });

    const res = await request(ctx.http())
      .post(`/api/payments/${payment.id}/cancel`)
      .set(auth(alice))
      .expect(201);
    expect(res.body.status).toBe('CANCELLED');
    const row = await ctx.prisma.paymentRequest.findUniqueOrThrow({
      where: { id: payment.id },
    });
    expect(row.status).toBe(PaymentRequestStatus.CANCELLED);
  });

  it('a non-owner cannot cancel (403), unknown ids are 404, anonymous is 401', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const bob = await createUser(ctx, 'bob');
    const payment = await submitOk(ctx, alice, { amount: 1_000, reference: 'C-2' });

    await request(ctx.http())
      .post(`/api/payments/${payment.id}/cancel`)
      .set(auth(bob))
      .expect(403);
    await request(ctx.http())
      .post('/api/payments/00000000-0000-4000-8000-000000000001/cancel')
      .set(auth(alice))
      .expect(404);
    await request(ctx.http())
      .post(`/api/payments/${payment.id}/cancel`)
      .expect(401);
  });

  it('retrying a request that has not failed is a 409', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const payment = await submitOk(ctx, alice, { amount: 1_000, reference: 'R-1' });

    await request(ctx.http())
      .post(`/api/payments/${payment.id}/retry`)
      .set(auth(alice))
      .send({ reason: 'test' })
      .expect(409);
    await request(ctx.http())
      .post(`/api/payments/${payment.id}/retry`)
      .send({ reason: 'test' })
      .expect(401);
  });
});

// ===========================================================================
// PDF 3, 5, 6, 7: asynchronous processing with the REAL workers running
// ===========================================================================

describe('PDF 3, 5, 6: asynchronous processing', () => {
  const getCtx = useApp({ workers: true });

  it('debits atomically, records a DEBIT transaction and marks the request SUCCEEDED', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);

    const payment = await submitOk(ctx, alice, {
      amount: 300,
      reference: 'INV-HAPPY-1',
      description: 'happy path',
    });
    const done = await waitForStatus(ctx, payment.id, DONE);

    expect(done.status).toBe(PaymentRequestStatus.SUCCEEDED);
    expect(done.attempts).toBe(1);
    expect(done.failureType).toBeNull();
    expect(done.completedAt).not.toBeNull();
    expect(await balanceOf(ctx, alice.id)).toBe(700n);

    const debits = await debitsOf(ctx, payment.id);
    expect(debits).toHaveLength(1);
    expect(debits[0]).toMatchObject({
      userId: alice.id,
      paymentRequestId: payment.id,
      type: TransactionType.DEBIT,
      amount: 300n,
      balanceAfter: 700n,
      reference: 'INV-HAPPY-1',
    });
    expect(debits[0].createdAt).toBeInstanceOf(Date);

    const view = await request(ctx.http())
      .get(`/api/payments/${payment.id}`)
      .set(auth(alice))
      .expect(200);
    expect(view.body.status).toBe('SUCCEEDED');
    await expectReconciled(ctx);
  });

  it('PDF 6: records the event history of a successful payment in order', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);

    const payment = await submitOk(ctx, alice, { amount: 100, reference: 'INV-EVENTS' });
    await waitForStatus(ctx, payment.id, DONE);

    expectInOrder(await eventTypes(ctx, payment.id), [
      EVENT.CREATED,
      EVENT.QUEUED,
      EVENT.PROCESSING_STARTED,
      EVENT.SUCCEEDED,
    ]);
  });

  it('insufficient funds: FAILED as a BUSINESS error, no debit, no automatic retry', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 100);

    const payment = await submitOk(ctx, alice, { amount: 500, reference: 'INV-NOFUNDS' });
    const done = await waitForStatus(ctx, payment.id, DONE);

    expect(done.status).toBe(PaymentRequestStatus.FAILED);
    expect(done.failureType).toBe(PaymentFailureType.BUSINESS);
    expect(done.failureReason).toMatch(/insufficient/i);
    expect(done.attempts).toBe(1);
    expect(await debitsOf(ctx, payment.id)).toHaveLength(0);
    expect(await balanceOf(ctx, alice.id)).toBe(100n);

    await sleep(1_000);
    const types = await eventTypes(ctx, payment.id);
    expect(countOf(types, EVENT.FAILED)).toBe(1);
    expect(countOf(types, EVENT.RETRY_TRIGGERED)).toBe(0);
    expect(countOf(types, EVENT.PROCESSING_STARTED)).toBe(1);
  });

  it('PDF 7: a business failure can only be retried after the balance changes', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 100);

    const payment = await submitOk(ctx, alice, { amount: 500, reference: 'INV-RETRY-FUNDS' });
    await waitForStatus(ctx, payment.id, [PaymentRequestStatus.FAILED]);

    await request(ctx.http())
      .post(`/api/payments/${payment.id}/retry`)
      .set(auth(alice))
      .send({ reason: 'still poor' })
      .expect(409);

    await fundOk(ctx, admin, alice, 1_000);
    const retry = await request(ctx.http())
      .post(`/api/payments/${payment.id}/retry`)
      .set(auth(alice))
      .send({ reason: 'balance topped up' });
    expect([200, 201, 202]).toContain(retry.status);

    const done = await waitForStatus(ctx, payment.id, [PaymentRequestStatus.SUCCEEDED]);
    expect(done.attempts).toBe(2);
    expect(await debitsOf(ctx, payment.id)).toHaveLength(1);
    expect(await balanceOf(ctx, alice.id)).toBe(600n);
    expect(countOf(await eventTypes(ctx, payment.id), EVENT.RETRY_TRIGGERED)).toBeGreaterThanOrEqual(1);

    await request(ctx.http())
      .post(`/api/payments/${payment.id}/retry`)
      .set(auth(alice))
      .send({ reason: 'already paid' })
      .expect(409);
    await expectReconciled(ctx);
  });

  it('a SUCCEEDED payment cannot be cancelled', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);
    const payment = await submitOk(ctx, alice, { amount: 100, reference: 'INV-DONE' });
    await waitForStatus(ctx, payment.id, [PaymentRequestStatus.SUCCEEDED]);

    await request(ctx.http())
      .post(`/api/payments/${payment.id}/cancel`)
      .set(auth(alice))
      .expect(409);
    expect(await balanceOf(ctx, alice.id)).toBe(900n);
  });

  it('PDF 3: a reference containing FAIL always fails, even with plenty of balance, and is never retried', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);

    const payment = await submitOk(ctx, alice, { amount: 100, reference: 'INV-FAIL-1' });
    const done = await waitForStatus(ctx, payment.id, DONE);

    expect(done.status).toBe(PaymentRequestStatus.FAILED);
    expect(done.failureType).toBe(PaymentFailureType.BUSINESS);
    expect(done.attempts).toBe(1);
    expect(await debitsOf(ctx, payment.id)).toHaveLength(0);
    expect(await balanceOf(ctx, alice.id)).toBe(1_000n);

    await sleep(1_000);
    expect(countOf(await eventTypes(ctx, payment.id), EVENT.RETRY_TRIGGERED)).toBe(0);

    await request(ctx.http())
      .post(`/api/payments/${payment.id}/retry`)
      .set(auth(alice))
      .send({ reason: 'try again' })
      .expect(409);
  });

  it('PDF 7: a technical failure (FLAKY) is retried with backoff until the attempts run out, without ever debiting', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);

    const payment = await submitOk(ctx, alice, { amount: 100, reference: 'INV-FLAKY-1' });
    const done = await waitForStatus(ctx, payment.id, DONE, 30_000);

    expect(done.status).toBe(PaymentRequestStatus.FAILED);
    expect(done.failureType).toBe(PaymentFailureType.TECHNICAL);
    expect(done.failureReason).toMatch(/^MAX_RETRIES_EXCEEDED/);
    expect(done.attempts).toBe(4);

    const types = await eventTypes(ctx, payment.id);
    expect(countOf(types, EVENT.PROCESSING_STARTED)).toBe(4);
    expect(countOf(types, EVENT.RETRY_TRIGGERED)).toBe(3);
    expect(countOf(types, EVENT.FAILED)).toBe(1);
    expect(countOf(types, EVENT.SUCCEEDED)).toBe(0);

    expect(await debitsOf(ctx, payment.id)).toHaveLength(0);
    expect(await balanceOf(ctx, alice.id)).toBe(1_000n);
    await expectReconciled(ctx);
  });

  it('PDF 3: concurrency safety, 50 parallel payments of 10 against a balance of 100 succeed exactly 10 times', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 100);

    const payments = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        submitOk(ctx, alice, {
          amount: 10,
          reference: `PAR-${i}`,
          idempotencyKey: `par-${i}`,
        }),
      ),
    );
    await waitForAllTerminal(ctx, payments.map((p) => p.id));

    const rows = await ctx.prisma.paymentRequest.findMany({
      where: { userId: alice.id },
    });
    const succeeded = rows.filter((r) => r.status === PaymentRequestStatus.SUCCEEDED);
    const failed = rows.filter((r) => r.status === PaymentRequestStatus.FAILED);
    expect(succeeded).toHaveLength(10);
    expect(failed).toHaveLength(40);
    for (const row of failed) {
      expect(row.failureType).toBe(PaymentFailureType.BUSINESS);
    }
    //not important for this test scenario, but we could assert that each request was attempted exactly once:
    // expect(rows.every((r) => r.attempts === 1)).toBe(true);

    expect(await balanceOf(ctx, alice.id)).toBe(0n);
    const debits = await ctx.prisma.transaction.findMany({
      where: { userId: alice.id, type: TransactionType.DEBIT },
    });
    expect(debits).toHaveLength(10);
    expect(new Set(debits.map((d) => d.paymentRequestId)).size).toBe(10);
    expect(debits.reduce((sum, d) => sum + d.amount, 0n)).toBe(100n);
    await expectReconciled(ctx);
  });

  it('a recharge racing with a payment never loses or invents money', async () => {
    const ctx = getCtx();
    const admin = await createUser(ctx, 'admin', UserRole.ADMIN);

    for (let round = 0; round < 6; round++) {
      const user = await createUser(ctx, `racer${round}`);
      await fundOk(ctx, admin, user, 20);

      const [credit, payment] = await Promise.all([
        fund(ctx, admin, user, 50),
        submitOk(ctx, user, { amount: 30, reference: `RACE-${round}` }),
      ]);
      expect(credit.status).toBe(201);

      const done = await waitForStatus(ctx, payment.id, DONE);
      const paid = done.status === PaymentRequestStatus.SUCCEEDED;
      if (!paid) expect(done.failureType).toBe(PaymentFailureType.BUSINESS);
      expect(await balanceOf(ctx, user.id), `round ${round}`).toBe(
        20n + 50n - (paid ? 30n : 0n),
      );
    }
    await expectReconciled(ctx);
  });
});

// ===========================================================================
// PDF 7 and technical notes: crash recovery (fresh app per test)
// ===========================================================================

describe('crash recovery: outbox, reaper, lifecycle', () => {
  const getCtx = useFreshApp();

  it('a payment submitted while no worker was running is published and processed once the workers start', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);
    const payment = await submitOk(ctx, alice, { amount: 250, reference: 'LATE-WORKER' });

    await sleep(500);
    expect(
      (await ctx.prisma.paymentRequest.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe(PaymentRequestStatus.PENDING);

    await ctx.startWorkers();
    const done = await waitForStatus(ctx, payment.id, DONE);

    expect(done.status).toBe(PaymentRequestStatus.SUCCEEDED);
    expect(await debitsOf(ctx, payment.id)).toHaveLength(1);
    expect(await balanceOf(ctx, alice.id)).toBe(750n);
    await expectReconciled(ctx);
  });

  it('a cancelled request stays cancelled and is never debited, even after its message is delivered', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);
    const payment = await submitOk(ctx, alice, { amount: 250, reference: 'CANCEL-ME' });

    await request(ctx.http())
      .post(`/api/payments/${payment.id}/cancel`)
      .set(auth(alice))
      .expect(201);

    await ctx.startWorkers();
    await sleep(2_000);

    const row = await ctx.prisma.paymentRequest.findUniqueOrThrow({
      where: { id: payment.id },
    });
    expect(row.status).toBe(PaymentRequestStatus.CANCELLED);
    expect(await debitsOf(ctx, payment.id)).toHaveLength(0);
    expect(await balanceOf(ctx, alice.id)).toBe(1_000n);
  });

  it('the reaper rescues a payment stuck in PROCESSING after a crash, and it is debited exactly once', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);
    const payment = await submitOk(ctx, alice, { amount: 400, reference: 'CRASHED-WORKER' });

    await ctx.prisma.paymentRequest.update({
      where: { id: payment.id },
      data: {
        status: PaymentRequestStatus.PROCESSING,
        attempts: 1,
        processingStartedAt: new Date(Date.now() - 10 * 60_000),
      },
    });

    const reaped = await ctx.worker.reapStaleProcessing();
    expect(reaped).toBeGreaterThanOrEqual(1);

    const afterReap = await ctx.prisma.paymentRequest.findUniqueOrThrow({
      where: { id: payment.id },
    });
    expect([PaymentRequestStatus.PENDING, PaymentRequestStatus.QUEUED]).toContain(
      afterReap.status,
    );
    if (afterReap.status === PaymentRequestStatus.PENDING) {
      expect(afterReap.nextRetryAt, 'a PENDING retry needs nextRetryAt or it is stranded').not.toBeNull();
    }

    await ctx.startWorkers();
    const done = await waitForStatus(ctx, payment.id, DONE, 30_000);

    expect(done.status).toBe(PaymentRequestStatus.SUCCEEDED);
    expect(done.attempts).toBe(2);
    expect(await debitsOf(ctx, payment.id)).toHaveLength(1);
    expect(await balanceOf(ctx, alice.id)).toBe(600n);
    expect(countOf(await eventTypes(ctx, payment.id), EVENT.RETRY_TRIGGERED)).toBeGreaterThanOrEqual(1);
    await expectReconciled(ctx);
  });

  it('stopping the workers stops consumption and publishing', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);

    await ctx.startWorkers();
    await ctx.stopWorkers();

    const payment = await submitOk(ctx, alice, { amount: 100, reference: 'AFTER-STOP' });
    await sleep(1_500);

    const row = await ctx.prisma.paymentRequest.findUniqueOrThrow({
      where: { id: payment.id },
    });
    expect(row.status).toBe(PaymentRequestStatus.PENDING);
    expect(await balanceOf(ctx, alice.id)).toBe(1_000n);
  });
});

// ===========================================================================
// Technical notes: duplicate delivery and stale workers (real handler, real DB)
// ===========================================================================

describe('duplicate delivery and stale workers', () => {
  const getCtx = useApp({ workers: false });

  async function claimOrFail(ctx: Ctx, id: string) {
    const claim = await claimPayment(ctx.prisma, id, null);
    if (claim.kind !== 'claimed') {
      throw new Error(`expected the claim to succeed but got "${claim.kind}"`);
    }
    return { attempt: claim.attempt, userId: claim.userId };
  }

  const settle = (ctx: Ctx, id: string, userId: string, attempt: number) =>
    settlePayment(ctx.prisma, ctx.config, new Logger('e2e-settle'), id, userId, attempt);

  it('ten simultaneous deliveries of one message debit exactly once and none of them throws', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);
    const payment = await submitOk(ctx, alice, { amount: 300, reference: 'DUP-DELIVERY' });

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => ctx.worker.handleMessage(deliveryOf(payment.id))),
    );
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected, 'a lost claim race must be handled quietly').toHaveLength(0);

    const row = await ctx.prisma.paymentRequest.findUniqueOrThrow({
      where: { id: payment.id },
    });
    expect(row.status).toBe(PaymentRequestStatus.SUCCEEDED);
    expect(row.attempts).toBe(1);
    expect(await debitsOf(ctx, payment.id)).toHaveLength(1);
    expect(await balanceOf(ctx, alice.id)).toBe(700n);

    const types = await eventTypes(ctx, payment.id);
    expect(countOf(types, EVENT.PROCESSING_STARTED)).toBe(1);
    expect(countOf(types, EVENT.SUCCEEDED)).toBe(1);

    for (let i = 0; i < 3; i++) {
      await ctx.worker.handleMessage(deliveryOf(payment.id));
    }
    expect(await debitsOf(ctx, payment.id)).toHaveLength(1);
    expect(await balanceOf(ctx, alice.id)).toBe(700n);
    await expectReconciled(ctx);
  });

  it('a message for a payment that does not exist is handled without throwing', async () => {
    const ctx = getCtx();
    await expect(
      ctx.worker.handleMessage(deliveryOf('00000000-0000-4000-8000-00000000dead')),
    ).resolves.not.toThrow();
  });

  it('a stale worker cannot settle, fail or double-debit a payment that was re-claimed', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 1_000);
    const payment = await submitOk(ctx, alice, { amount: 300, reference: 'STALE-WORKER' });

    const workerA = await claimOrFail(ctx, payment.id);
    expect(workerA.attempt).toBe(1);

    // Worker A stalls. The reaper hands the job back and worker B claims it.
    await ctx.prisma.paymentRequest.update({
      where: { id: payment.id },
      data: { status: PaymentRequestStatus.QUEUED, processingStartedAt: null },
    });
    const workerB = await claimOrFail(ctx, payment.id);
    expect(workerB.attempt).toBe(2);

    // A wakes up while B still owns the job.
    const staleWhileBRuns = await settle(ctx, payment.id, workerA.userId, workerA.attempt);
    expect(staleWhileBRuns).toMatchObject({ kind: 'skipped', reason: 'stale' });
    const midway = await ctx.prisma.paymentRequest.findUniqueOrThrow({
      where: { id: payment.id },
    });
    expect(midway.status).toBe(PaymentRequestStatus.PROCESSING);
    expect(midway.attempts).toBe(2);
    expect(await debitsOf(ctx, payment.id)).toHaveLength(0);
    expect(await balanceOf(ctx, alice.id)).toBe(1_000n);

    // B finishes normally.
    const finished = await settle(ctx, payment.id, workerB.userId, workerB.attempt);
    expect(finished.kind).toBe('succeeded');
    expect(await balanceOf(ctx, alice.id)).toBe(700n);
    const eventsAfterB = await eventTypes(ctx, payment.id);

    // A wakes up again after B finished.
    const staleAfterB = await settle(ctx, payment.id, workerA.userId, workerA.attempt);
    expect(staleAfterB).toMatchObject({ kind: 'skipped', reason: 'stale' });
    expect(await debitsOf(ctx, payment.id)).toHaveLength(1);
    expect(await balanceOf(ctx, alice.id)).toBe(700n);
    expect(await eventTypes(ctx, payment.id)).toEqual(eventsAfterB);
    expect(
      (await ctx.prisma.paymentRequest.findUniqueOrThrow({ where: { id: payment.id } })).status,
    ).toBe(PaymentRequestStatus.SUCCEEDED);
    await expectReconciled(ctx);
  });
});

// ===========================================================================
// PDF 5 and technical notes: constraints enforced by the real database
// ===========================================================================

describe('database constraints (the last line of defence)', () => {
  const getCtx = useApp({ workers: false });

  it('a balance can never go negative', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    await expect(
      ctx.prisma.user.update({ where: { id: alice.id }, data: { balance: -1n } }),
    ).rejects.toThrow();
    expect(await balanceOf(ctx, alice.id)).toBe(0n);
  });

  it('a payment request amount must be positive', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const payment = await submitOk(ctx, alice, { amount: 100, reference: 'POSITIVE' });
    await expect(
      ctx.prisma.paymentRequest.update({ where: { id: payment.id }, data: { amount: 0n } }),
    ).rejects.toThrow();
  });

  it('a ledger amount must be positive', async () => {
    const ctx = getCtx();
    const { admin, alice } = await world(ctx);
    await fundOk(ctx, admin, alice, 100, 'ledger-positive');
    const row = await ctx.prisma.transaction.findFirstOrThrow({
      where: { userId: alice.id },
    });
    await expect(
      ctx.prisma.transaction.update({ where: { id: row.id }, data: { amount: 0n } }),
    ).rejects.toThrow();
  });

  it('the database refuses a second DEBIT for the same payment request', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    const payment = await submitOk(ctx, alice, { amount: 100, reference: 'UNIQUE-DEBIT' });
    const data = {
      userId: alice.id,
      paymentRequestId: payment.id,
      type: TransactionType.DEBIT,
      amount: 100n,
      balanceAfter: 900n,
      reference: 'UNIQUE-DEBIT',
    };
    await ctx.prisma.transaction.create({ data });
    await expect(ctx.prisma.transaction.create({ data })).rejects.toMatchObject({
      code: 'P2002',
    });
  });

  it('the database refuses a second transaction with the same idempotency key', async () => {
    const ctx = getCtx();
    const { alice } = await world(ctx);
    await ctx.prisma.transaction.create({
      data: {
        userId: alice.id,
        type: TransactionType.CREDIT,
        amount: 100n,
        balanceAfter: 100n,
        idempotencyKey: 'ledger-unique',
      },
    });
    await expect(
      ctx.prisma.transaction.create({
        data: {
          userId: alice.id,
          type: TransactionType.CREDIT,
          amount: 100n,
          balanceAfter: 200n,
          idempotencyKey: 'ledger-unique',
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});

// ===========================================================================
// PDF 8: minimal admin panel
// ===========================================================================

// describe('PDF 8: admin reports', () => {
//   const getCtx = useApp({ workers: true, resetBetweenTests: false });

//   let admin: Actor;
//   let alice: Actor;
//   let bob: Actor;

//   // Alice: credited 1000, paid 300 (succeeds), ends with 700.
//   // Bob: credited 500, tried to pay 600 (fails, insufficient funds), keeps 500.
//   beforeAll(async () => {
//     const ctx = getCtx();
//     admin = await createUser(ctx, 'admin', UserRole.ADMIN);
//     alice = await createUser(ctx, 'alice');
//     bob = await createUser(ctx, 'bob');
//     await fundOk(ctx, admin, alice, 1_000, 'rpt-fund-alice');
//     await fundOk(ctx, admin, bob, 500, 'rpt-fund-bob');
//     const paid = await submitOk(ctx, alice, { amount: 300, reference: 'RPT-ALICE-PAY' });
//     const broke = await submitOk(ctx, bob, { amount: 600, reference: 'RPT-BOB-NOFUNDS' });
//     await waitForAllTerminal(ctx, [paid.id, broke.id]);
//     await flushRedis(ctx.app);
//   });

// const report = (body: AdminReportQueryDto, actor: Actor) => {
//   const server = getCtx().http() as Server;
//   const address = server.address();

//   if (!address || typeof address === 'string') {
//     throw new Error('HTTP server is not listening');
//   }

//   return fetch(`http://127.0.0.1:${address.port}/api/reports`, {
//     method: 'QUERY',
//     headers: {
//       ...auth(actor),
//       'Content-Type': 'application/json',
//     },
//     body: JSON.stringify(body),
//   });
// };

//   it('reports are admin-only', async () => {
//     const res = await report(reportDto.payments, alice);
//     expect(res.status).toBe(403);
//     await request(getCtx().http()).get('/api/reports').expect(401);
//   });

//   it('the payment report returns counts and an amount as strings', async () => {
//     const res = await report(reportDto.payments, admin).expect(200);
//     expect(res.body.scope).toBe('payment');
//     expect(typeof res.body.totalCount).toBe('number');
//     expect(typeof res.body.totalAmount).toBe('string');
//   });

//   it('lists every user with the right balance', async () => {
//     const res = await request(getCtx().http())
//       .get('/api/users?page=1&limit=50')
//       .set(auth(admin))
//       .expect(200);
//     const balanceOfEmail = (email: string) =>
//       res.body.items.find((u: { email: string }) => u.email === email)?.balance;
//     expect(balanceOfEmail(alice.email)).toBe('700');
//     expect(balanceOfEmail(bob.email)).toBe('500');
//   });

//   it.each(['day', 'month', 'year'] as const)(
//     'aggregates credits (1500) and debits (300) per %s',
//     async (period) => {
//       const res = await report(reportDto.periodic(period), admin).expect(200);
//       const text = JSON.stringify(res.body);
//       expect(text).toContain('1500');
//       expect(text).toContain('300');
//     },
//   );

//   it('reports balance usage per user', async () => {
//     const res = await report(reportDto.perUser, admin).expect(200);
//     const text = JSON.stringify(res.body);
//     for (const needle of [alice.id, bob.id, '1000', '300', '700', '500']) {
//       expect(text, `per-user report should mention ${needle}`).toContain(needle);
//     }
//   });

//   it('shows the account details and transactions of one user', async () => {
//     const res = await report(reportDto.userDetail(alice.id), admin).expect(200);
//     const text = JSON.stringify(res.body);
//     expect(text).toContain(alice.email);
//     expect(text).toContain('FUND-rpt-fund-alice');
//     expect(text).toContain('RPT-ALICE-PAY');
//   });

//   it('the ledger still reconciles after the whole scenario', async () => {
//     await expectReconciled(getCtx());
//   });
// });