# Tops Task — Asynchronous User Credit Payment Backend

MVP backend for managing user credit balances and processing payment requests asynchronously with strong correctness guarantees (no double debit, no negative balance, idempotent processing).

## Stack

- **NestJS** (API + worker entrypoints)
- **PostgreSQL** + **Prisma** (source of truth)
- **RabbitMQ** (async work delivery, at-least-once with manual acks + publisher confirms)
- **Redis** (optimization: cache/rate-limit/idempotency fast-path; not correctness authority)
- **JWT** auth/RBAC (`@nestjs/authentication` + `@nestjs/authorization` + `@nestjs/jwt`)
- **Docker Compose** for local infra
- **zod** for request + response DTO validation (`StandardSchemaValidationPipe` in `main.ts`)

## Project Status

| Task | Status |
|------|--------|
| Task 1 — Bootstrap & infrastructure | complete |
| Task 2 — Prisma domain schema, constraints, migrations, seed | complete (code/migration/seed; live DB migration apply not verified — Docker Desktop unavailable) |
| Task 3 — Auth & RBAC | complete |
| Task 4 — Users & credits | complete |
| Task 5 — Payment submission + idempotency + outbox row | complete |
| Task 6 — Outbox publisher (explicit `start()`/`stop()`, no auto-start) | complete |
| Task 7 — RabbitMQ topology/worker claim + manual acks | complete |
| Task 8 — Settlement/simulation/atomic debit + fence | complete |
| Task 9 — Cancel/reaper | complete |
| Task 10 — Retry/manual retry/DLQ | complete |
| Task 11 — Admin reports + caching + rate limiting | complete |
| Task 12 — E2E acceptance/reconciliation/tests | complete |

## Quick Start

### 1. Prerequisites

- Node.js 22+ (tested with Node 26.x)
- npm
- Docker Desktop / Docker Compose

### 2. Configure environment

```bash
cp .env.example .env
```

Review `.env` values. Defaults match `docker-compose.yml`. Set a strong `JWT_SECRET` (>= 16 chars) for non-local environments.

### 3. Start infrastructure

```bash
docker compose up -d
docker compose ps
```

Services:
- Postgres: `localhost:5432`
- Redis: `localhost:6379`
- RabbitMQ: `localhost:5672`, management UI `http://localhost:15672` (guest/guest)

### 4. Install dependencies

```bash
npm install
```

### 5. Generate Prisma client and apply migrations

```bash
npm run prisma:generate
npx prisma migrate deploy
npm run prisma:seed
```

> The initial migration is committed at `prisma/migrations/20260428120000_init_domain/migration.sql`. Raw SQL CHECK constraints for money/balance/attempt invariants are included because Prisma cannot declare them.

### 6. Run API

```bash
npm run start:api:dev
# or production build
npm run build && npm run start:api
```

API:
- Root: `http://localhost:3000/api` (prefix overridable via `API_PREFIX`)
- Health live: `http://localhost:3000/health/live`
- Health ready: `http://localhost:3000/health/ready`
- Swagger: `http://localhost:3000/docs` (title: "Credit Payment API", version 1.0.0)

### 7. Run worker

```bash
npm run start:worker:dev
# or after build
npm run build && npm run start:worker
```

The worker owns all queue processing. It runs inside `worker.ts` — **not** inside `AppModule` — keeping the API stateless. `WorkerModule` imports only worker needs.

## Process Lifecycle & Shutdown

All RabbitMQ consumers, the outbox publisher, the reaper, and the retry scheduler are started from `worker.ts` and stopped through a single shutdown path (`OnModuleDestroy`):

1. Graceful consumer cancel (via `RabbitmqService.cancel()`)
2. ~10s in-flight drain wait (handler + ack promises tracked per message)
3. Close channel, logging any errors (never swallowed)
4. `process.exit(1)` on failure (no `process.exit(0)` after failed shutdown)
5. `bootstrapWorker()` wrapped in `.catch` with `process.exit(1)`

## Auth (Task 3)

Endpoints:

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/api/auth/register` | Public | Register a new USER account; returns JWT access token + user |
| `POST` | `/api/auth/login` | Public | Login with email/password; returns JWT access token + user |
| `GET` | `/api/users/me` | Bearer JWT | Current authenticated user profile |

Behavior:
- Passwords hashed with `@nestjs/authentication` `PasswordHasher` (scrypt). Login verifies against stored hash; unknown emails still go through `verify(password, undefined)` to avoid timing-based account enumeration.
- JWT access tokens signed via `@nestjs/jwt` with `JWT_SECRET` / `JWT_EXPIRES_IN`. Bearer auth is implemented as a custom `AuthenticationProvider` (`JwtAccessProvider`) that verifies JWT and loads the current user from DB on every request (deleted users / role changes take effect immediately).
- Global auth guard is enabled by `AuthenticationModule.forRoot({})`; routes must be explicitly `@Public()` or have an authorization policy. `AuthorizationModule` denies routes with no check; public routes use `@Public()` + `@Can.Anyone()`, authenticated routes use `@Can(...)`.
- RBAC primitives: `AdminPolicy.administer` (ADMIN role), `AuthenticatedUserPolicy.access` (any authenticated user). Policies are registered in `AuthModule` and exported for feature modules.
- Current-user endpoint lives in the **users** module (`GET /api/users/me`), NOT under `/auth`.

Seed users (after `npm run prisma:seed`):

| Email | Role | Password |
|---|---|---|
| `admin@tops.local` | ADMIN | `Admin123!` |
| `alice@tops.local` | USER | `Password123!` |
| `bob@tops.local` | USER | `Password123!` |
| `charlie@tops.local` | USER | `Password123!` |



## Payments (Task 5)

Endpoints:

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/api/payments` | Bearer JWT (user) | Submit a payment request; idempotent by `idempotencyKey`. Returns 202 ACCEPTED. |
| `GET` | `/api/payments` | Bearer JWT (user) | List current user's payment requests (newest first) |
| `GET` | `/api/payments/:id` | Bearer JWT (user) | Get own payment request by UUID |

Behavior:
- `POST /api/payments` runs in a single DB transaction: creates `PaymentRequest` (`status=PENDING`, `attempts=0`), `PaymentEvent` (`CREATED`, `fromStatus=null`, `toStatus=PENDING`), and `OutboxMessage` (`aggregateType=payment_request`, `eventType=payment_request.created`, `status=PENDING`).
- 202 ACCEPTED on submit (async processing — worker picks up the outbox row later).
- Idempotency: unique `idempotencyKey` on `payment_requests`; on conflict the original request is returned (replayed) without creating duplicate rows/events/outbox messages. Same key + different amount → 409 Conflict. `idempotencyKey` is required (no reference fallback).
- Ownership: list/get are scoped to the authenticated user's `userId`; unknown IDs return 404.
- Amount is integer minor units (`BIGINT` in DB, string in API responses).
- Payload hash (`sha256` of request body) stored on `PaymentRequest`; mismatch on replay → 409.
- Failure simulation: gated behind `ENABLE_FAILURE_SIMULATION` (default `false`). Fail/flaky tokens can trigger deterministic BUSINESS/TECHNICAL failures for testing retry paths.

## Workers & Async Processing (Tasks 6–10)

Endpoints (worker consumes RabbitMQ, not HTTP):

| Queue | Exchange | Purpose |
|---|---|---|
| `payments.process` | `payments` | Payment request processing (manual ack, prefetch matching concurrency) |
| `payments.dlq` | `payments.dlx` | Dead-letter queue for nacked (non-requeued) messages |

Behavior:
- Claims are fenced: `WHERE id = ? AND attempts = ? AND status IN (PENDING, QUEUED)`. The count check guarantees no other worker stole the row between read and claim. `attempts` is read from `UPDATE ... RETURNING`, never computed as `current.attempts + 1` ("read + 1").
- PENDING payments with a future `nextRetryAt` are skipped (waiting for scheduled retry).
- If another worker claimed the row (`updateMany count !== 1` or Prisma P2025), result is `{ kind: 'race_lost' }` — no DLQ, no retry, no error.
- Settlement fence runs **first** in the transaction: `UPDATE ... WHERE status=PROCESSING AND attempts=?`. Only the worker that claimed this exact attempt may continue.
- Atomic debit: conditional relative update `WHERE id=? AND balance >= amount`. Prevents negative balance. Insufficient balance → BUSINESS failure, not retryable.
- DEBIT ledger row + `PaymentEvent.SUCCEEDED` written in the same transaction as the debit. On conflict (DEBIT already exists for this request), only finish bookkeeping.
- Failure simulation (BUSINESS failures with `retryable=false`) goes straight to FAILED — no retry, no DLQ nack.
- TECHNICAL failures are retryable up to `PAYMENT_MAX_ATTEMPTS` (default 4), with backoff from `PAYMENT_RETRY_BACKOFF_MS` and jitter ratio `PAYMENT_RETRY_JITTER_RATIO`.
- Retries run on a poll timer (`PAYMENT_RETRY_POLL_MS`, default 5s) with an overlap guard (`retryPolling`). Each row processed in its own transaction — one row's fence loss never aborts the sweep.
- Reaper (`PAYMENT_REAPER_INTERVAL_MS`, default 30s): recovers stale PROCESSING rows older than `PROCESSING_TIMEOUT_MS` (default 120s). Retryable → PENDING with `nextRetryAt`; exhausted → FAILED. Every PENDING written by the reaper has non-null `nextRetryAt`.
- Stranded QUEUED recovery (`reapStrandedQueued`): QUEUED payments older than `PAYMENT_QUEUE_STALE_MS` (default 5min) are re-enqueued through a new outbox row; `queuedAt` bumped so not re-enqueued every poll.
- Malformed messages (non-JSON, non-object body, or missing payment request id) throw → nack with `requeue=false` → DLQ.
- Claims that find no row throw → nack → DLQ (missing payment).
- Terminal claims (SUCCEEDED/FAILED/CANCELLED, already PROCESSING) are acknowledged and dropped — no retry.

## Users & Credits (Task 4)

Endpoints:

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/users/me` | Bearer JWT | Current authenticated user profile + balance |
| `GET` | `/api/users` | Admin | Paginated user list with balances |
| `GET` | `/api/users/:id` | Admin | User detail by UUID |
| `POST` | `/api/users/:id/credit` | Admin | Credit/recharge a user balance; creates a CREDIT transaction ledger row |

Behavior:
- Balances stored as integer minor units (`BIGINT`) in DB and serialized as strings in API responses.
- Admin credit/recharge: explicit `idempotencyKey` required. Ledger row inserted **first** inside `$transaction`, then user balance incremented. P2002 (unique constraint on `idempotency_key`) handled **outside** `$transaction` — loads and returns the original row without re-crediting. Same key + different amount → 409 Conflict.
- Amount validation: `amount` must be a positive integer (minor units).
- RBAC: `GET /users/me` requires any authenticated user (`AuthenticatedUserPolicy`); admin endpoints require `AdminPolicy`.

## Admin Reports (Task 11)

Endpoint:

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/reports` | Admin + throttled + cached | Aggregated payment/user/balance report |

Behavior:
- Snapshot isolation: `RepeatableRead` transaction (not `Serializable`) — per-user correctness without serializable serialization anomalies.
- Scopes: `payment` (default), `user`, `credit`, `debit`, `perUser`, `userDetail`.
- `perUser`: returns `perUserUsage` array — per user: `userId`, `credited`, `debited`, `currentBalance`, `percentUsed` (`debited * 100 / currentBalance`, 0 when balance is 0), `successCount`, `failureCount`.
- `userDetail`: paginated with `page`/`limit` (default page 1, limit 10, max 100), ordered by `createdAt desc, id desc`. Returns `totalCount`, `totalPages`.
- `date_trunc` uses `created_at AT TIME ZONE 'UTC'` for correct period bucketing.
- Rate limited: `ThrottleGuard` + `@Throttle` (scope `general`, limit 60/60s default).
- Cached: `CacheInterceptor` + `@Cached` (key prefix `admin-report`, TTL `ADMIN_REPORT_CACHE_TTL_SECONDS`, default 60s). Cache is Redis-backed but fail-open when Redis is down.
- Response DTOs use zod schemas (`AdminReportResponseSchema`) alongside Swagger `@ApiProperty` classes.

## Scripts

| Command | Description |
|---|---|
| `npm run start:api` | Start API (Nest) |
| `npm run start:api:dev` | Start API in watch mode |
| `npm run start:worker` | Start built worker (`dist/worker.js`) |
| `npm run start:worker:dev` | Start worker in watch mode via tsx |
| `npm run build` | Build to `dist/` |
| `npm run lint` | Oxlint (type-aware) |
| `npm test` | Unit tests (Vitest) |
| `npm run test:e2e` | E2E tests (Vitest) |
| `npm run prisma:generate` | Generate Prisma client |
| `npm run prisma:migrate` | Run dev migrations |
| `npm run prisma:deploy` | Deploy migrations |
| `npm run prisma:seed` | Seed database |

## Environment Variables

See `.env.example` for the full list. Key groups:

- **App**: `NODE_ENV`, `PORT`, `API_PREFIX`, `LOG_LEVEL`
- **Postgres**: `DATABASE_URL`, `POSTGRES_*`
- **Redis**: `REDIS_URL`, `REDIS_*`
- **RabbitMQ**: `RABBITMQ_URL`, `RABBITMQ_*`, `RABBITMQ_PREFETCH`
- **JWT**: `JWT_SECRET`, `JWT_EXPIRES_IN`
- **Processing/retry**: `PAYMENT_MAX_ATTEMPTS`, `PAYMENT_RETRY_BACKOFF_MS`, `PAYMENT_RETRY_JITTER_RATIO`, `PROCESSING_TIMEOUT_MS`, `PAYMENT_REAPER_INTERVAL_MS`, `PAYMENT_RETRY_POLL_MS`, `PAYMENT_QUEUE_STALE_MS`
- **Outbox**: `OUTBOX_POLL_INTERVAL_MS`, `OUTBOX_BATCH_SIZE`, `OUTBOX_PUBLISH_MAX_ATTEMPTS`
- **Failure simulation**: `ENABLE_FAILURE_SIMULATION` (default `false`), `FAILURE_FAIL_TOKEN`, `FAILURE_FLAKY_TOKEN`, `FAILURE_RANDOM_BASE`, `FAILURE_RANDOM_CAP`, `FAILURE_RANDOM_AMOUNT_DIVISOR`
- **Reports/rate limits**: `ADMIN_REPORT_CACHE_TTL_SECONDS`, `THROTTLE_TTL_MS`, `THROTTLE_LIMIT`, `PAYMENT_THROTTLE_TTL_MS`, `PAYMENT_THROTTLE_LIMIT`

Config validation is enforced at startup; missing/invalid required env vars cause a fast fail with a clear error.

## Domain Model (Task 2)

- **users**: UUID id, unique email, password hash, role (`USER`/`ADMIN`), `balance BIGINT` minor units, timestamps. DB CHECK `balance >= 0`.
- **payment_requests**: UUID id, user FK, `amount BIGINT > 0`, reference/description, unique `idempotency_key`, status enum (`PENDING`/`QUEUED`/`PROCESSING`/`SUCCEEDED`/`FAILED`/`CANCELLED`), attempts, failure type/reason, retry/processing/completion timestamps, `queuedAt` (nullable), `requestPayloadHash`. Indexes for user history, status polling, retry/reaper scans.
- **transactions**: UUID id, user FK, nullable payment_request FK, type (`DEBIT`/`CREDIT`), `amount BIGINT > 0`, `balance_after BIGINT >= 0`, reference/description, created_at. **UNIQUE `(payment_request_id, type)`** prevents double debit/credit per payment request (Postgres allows multiple NULL payment_request_id rows for manual credits).
- **payment_events**: append-only audit log; payment_request/user FKs, event type, from/to status, attempt, JSONB metadata, created_at.
- **outbox_messages**: transactional outbox for RMQ publish; aggregate type/id, event type, JSONB payload, status, attempts, available/locked/published timestamps, last error. Index for publisher polling.

Raw SQL CHECK constraints are in the initial migration because Prisma cannot declare them.

## Seed Data

`npm run prisma:seed` creates deterministic dev users (idempotent upsert by email). Seed also records initial CREDIT ledger rows for seeded non-zero balances (skips existing seed reference). Re-seeding does **not** overwrite existing user balances. Passwords are hashed with `PasswordHasher` (scrypt), matching the auth flow.

## Health Checks

- `GET /health/live` — liveness only; returns `{ status: "ok", timestamp }`.
- `GET /health/ready` — readiness; checks PostgreSQL (`SELECT 1`), Redis (`PING`), RabbitMQ (channel open). Returns 503 with per-dependency details when any dependency is down.

Both endpoints are public (`@Public() @Can.Anyone()`).



## Task 5 Acceptance Checklist

- [x] `POST /api/payments` creates PENDING payment request with CREATED event and outbox row in one transaction (202 ACCEPTED)
- [x] Same `idempotencyKey` replay returns original request without duplicate rows/events/outbox messages; same key + diff amount → 409
- [x] `GET /api/payments` lists own requests; `GET /api/payments/:id` returns own request / 404 for unknown
- [x] Auth enforced (401 missing token); ownership scoped to authenticated user
- [x] Payload hash (`sha256`) stored; mismatch on replay → 409
- [x] Unit tests cover payments service (create, replay, conflict, not-found, list)
- [x] E2E covers submit, replay, list, get/404, 401
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e` pass

## Task 6 Acceptance Checklist

- [x] Outbox publisher explicit `start()`/`stop()`, no auto-start in `AppModule`
- [x] Publisher confirms, manual acks, prefetch matching concurrency
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e` pass

## Task 7 Acceptance Checklist

- [x] RabbitMQ topology/worker claim with manual acks
- [x] Claim fence (`id`, `attempts`, status IN PENDING/QUEUED); read + 1 eliminated
- [x] `race_lost` handling (P2025 / count !== 1) — no DLQ, no retry
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e` pass

## Task 8 Acceptance Checklist

- [x] Settlement fence first in transaction (`status=PROCESSING AND attempts=?`)
- [x] Atomic debit (`balance >= amount`); no negative balance
- [x] DEBIT ledger row + `PaymentEvent.SUCCEEDED` in same transaction; idempotent on re-run
- [x] BUSINESS failure (insufficient balance / simulation) not retryable, no DLQ nack
- [x] TECHNICAL failures retryable up to `PAYMENT_MAX_ATTEMPTS`
- [x] Failure simulation gated behind `ENABLE_FAILURE_SIMULATION` (default `false`)
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e` pass

## Task 9 Acceptance Checklist

- [x] Reaper 120s timeout (`PROCESSING_TIMEOUT_MS`)
- [x] Every PENDING written by reaper has non-null `nextRetryAt`
- [x] Retryable → PENDING; exhausted → FAILED
- [x] Cancel + graceful drain (~10s in-flight wait)
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e` pass

## Task 10 Acceptance Checklist

- [x] Retry poll timer (`PAYMENT_RETRY_POLL_MS`) with overlap guard (`retryPolling`)
- [x] Per-row isolation — one row's fence loss never aborts the sweep
- [x] Stranded QUEUED recovery via `reapStrandedQueued` (`queuedAt` tracking)
- [x] Malformed messages → nack `requeue=false` → DLQ
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e` pass

## Task 4 Acceptance Checklist

- [x] `GET /api/users/me` returns current authenticated user profile/balance
- [x] `GET /api/users` returns paginated users/balances (admin only)
- [x] `GET /api/users/:id` returns user detail (admin only)
- [x] `POST /api/users/:id/credit` credits balance and records CREDIT ledger transaction (admin only)
- [x] Balance serialized as string in responses; amount validated as positive integer
- [x] RBAC enforced (403 for non-admin on admin endpoints; 401 for missing token)
- [x] Unit tests cover users service; e2e covers users/me/admin list/detail/credit/forbidden
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e` pass

## Task 11 Acceptance Checklist

- [x] `GET /api/reports` returns aggregated payment/user/balance report (admin only)
- [x] Snapshot isolation: `RepeatableRead` transaction (not `Serializable`)
- [x] Scopes: `payment` (default), `user`, `credit`, `debit`, `perUser`, `userDetail`
- [x] `perUserUsage`: credited, debited, currentBalance, percentUsed, successCount, failureCount
- [x] `userDetail` paginated with `page`/`limit`, ordered by `createdAt desc, id desc`
- [x] `date_trunc` uses `created_at AT TIME ZONE 'UTC'`
- [x] Rate limited via `ThrottleGuard` + `@Throttle`
- [x] Cached via `CacheInterceptor` + `@Cached` (Redis-backed, fail-open)
- [x] Response DTOs use zod schemas alongside Swagger `@ApiProperty`
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e` pass

## Task 12 Acceptance Checklist

- [x] 26/26 E2E tests pass (cancel/retry/DLQ/reports/reconciliation acceptance)
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e` pass

## All-Tasks Acceptance Checklist

- [x] Auth register/login/me, JWT bearer, RBAC policies
- [x] 401 missing token, 403 non-admin, duplicate email 409
- [x] Users/me, users list/detail (admin), credit with ledger
- [x] Balance as string, amount positive integer, idempotency key required
- [x] Payments submit → PENDING + CREATED event + outbox row (202)
- [x] Idempotency replay without duplicates; same key + diff amount → 409
- [x] Payload hash + 409 on mismatch
- [x] Outbox publisher explicit start/stop, no auto-start in AppModule
- [x] Manual acks, prefetch = concurrency, publisher confirms
- [x] Claim fence, read + 1 eliminated, race_lost handling
- [x] Settlement fence first, atomic debit, no negative balance
- [x] Failure simulation gated behind ENABLE_FAILURE_SIMULATION
- [x] Reaper 120s timeout, nextRetryAt on every PENDING
- [x] Cancel + graceful drain (~10s in-flight wait)
- [x] Retry poll timer with overlap guard, per-row isolation
- [x] Stranded QUEUED recovery via reapStrandedQueued
- [x] Reports RepeatableRead, perUserUsage, userDetail pagination
- [x] Rate limiting + caching (fail-open Redis)
- [x] 26/26 E2E tests pass
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e` pass

## Docker Compose

```bash
docker compose up -d      # start
docker compose ps         # status
docker compose logs -f    # logs
docker compose down       # stop
docker compose down -v    # stop + remove volumes
```

## Limitations

- Live migration/seed verification against a real Postgres was **not** performed in this session — Docker Desktop unavailable and network geo-blocked. Tests mock Prisma with in-memory arrays.
- Real-Postgres integration tests (concurrency/fencing under load) are blocked for the same reason.
- `.env` is gitignored and auto-loaded by Docker Compose. JWT secret and `.env` values are redacted (`***`) in this README and in `.env.example`.
