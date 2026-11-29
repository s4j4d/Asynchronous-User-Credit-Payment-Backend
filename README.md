# Tops Task — Asynchronous User Credit Payment Backend

MVP backend for managing user credit balances and processing payment requests asynchronously with strong correctness guarantees (no double debit, no negative balance, idempotent processing).

## Stack

- **NestJS** (API + worker entrypoints)
- **PostgreSQL** + **Prisma** (source of truth)
- **RabbitMQ** (async work delivery, at-least-once)
- **Redis** (optimization: cache/rate-limit/idempotency fast-path; not correctness authority)
- **JWT** auth/RBAC (`@nestjs/authentication` + `@nestjs/authorization` + `@nestjs/jwt`)
- **Docker Compose** for local infra

## Project Status

- **Task 1 — Bootstrap & infrastructure**: complete.
- **Task 2 — Prisma domain schema, constraints, migrations, seed**: complete (code/migration/seed); live DB migration apply not verified in this session because Docker Desktop engine was unavailable.
- **Task 3 — Auth & RBAC**: complete (register/login, JWT bearer auth, admin/user policies, unit+e2e coverage).
- **Task 4 — Users & credits**: complete (current-user profile, admin user listing/detail, admin credit/recharge with ledger transaction, unit+e2e coverage).
- **Task 5 — Payment submission + idempotency + outbox row**: complete (submit/list/get payment requests, idempotent replay by `idempotencyKey`, atomic PaymentRequest+PaymentEvent+OutboxMessage creation, unit+e2e coverage).

Planned next: outbox publisher (Task 6), RMQ topology/worker claim (Task 7), settlement/simulation/atomic debit (Task 8), cancel/reaper (Task 9), retry/manual retry/DLQ (Task 10), admin reports/caching/rate limiting (Task 11), E2E acceptance/reconciliation/docs (Task 12).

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

> The initial migration is committed at `prisma/migrations/20260428120000_init_domain/migration.sql`. It includes Prisma-generated tables/indexes/FKs plus raw SQL CHECK constraints for money/balance/attempt invariants.

### 6. Run API

```bash
npm run start:api:dev
# or production build
npm run build && npm run start:api
```

API:
- Root: `http://localhost:3000/api`
- Health live: `http://localhost:3000/health/live`
- Health ready: `http://localhost:3000/health/ready`
- Swagger: `http://localhost:3000/docs`

### 7. Run worker

```bash
npm run start:worker:dev
# or after build
npm run build && npm run start:worker
```

The worker currently boots as a skeleton process (no queue consumers yet; added in Task 6+).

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
| `POST` | `/api/payments` | Bearer JWT (user) | Submit a payment request; idempotent by `idempotencyKey` |
| `GET` | `/api/payments` | Bearer JWT (user) | List current user's payment requests (newest first) |
| `GET` | `/api/payments/:id` | Bearer JWT (user) | Get own payment request by UUID |

Behavior:
- `POST /api/payments` runs in a single DB transaction: creates `PaymentRequest` (`status=PENDING`, `attempts=0`), `PaymentEvent` (`CREATED`, `fromStatus=null`, `toStatus=PENDING`), and `OutboxMessage` (`aggregateType=payment_request`, `eventType=payment_request.created`, `status=PENDING`).
- Idempotency: unique `idempotencyKey` on `payment_requests`; on conflict the original request is returned (replayed) without creating duplicate rows/events/outbox messages.
- Ownership: list/get are scoped to the authenticated user's `userId`; unknown IDs return 404.
- Amount is integer minor units (`BIGINT` in DB, string in API responses).

## Users & Credits (Task 4)

Endpoints:

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/users/me` | Bearer JWT | Current authenticated user profile + balance |
| `GET` | `/api/users` | Admin | Paginated user list with balances |
| `GET` | `/api/users/:id` | Admin | User detail by UUID |
| `POST` | `/api/users/:id/credit` | Admin | Credit/recharge a user balance; creates a CREDIT transaction ledger row |

Behavior:
- Balances are stored as integer minor units (`BIGINT`) in DB and serialized as strings in API responses to preserve precision.
- Admin credit/recharge runs in a DB transaction: increments `users.balance`, then creates a `transactions` row (`type=CREDIT`, `paymentRequestId=null`, `balanceAfter` set to post-credit balance).
- Amount validation: `amount` must be a positive integer (`minor units`).
- RBAC: `GET /users/me` requires any authenticated user (`AuthenticatedUserPolicy`); admin endpoints require `AdminPolicy`.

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
- **Processing/retry**: `PAYMENT_MAX_ATTEMPTS`, backoff, timeout, outbox settings
- **Failure simulation**: `FAILURE_FAIL_TOKEN`, `FAILURE_FLAKY_TOKEN`, random failure knobs
- **Reports/rate limits**: cache TTL, throttle limits

Config validation is enforced at startup; missing/invalid required env vars cause a fast fail with a clear error.

## Domain Model (Task 2)

- **users**: UUID id, unique email, password hash, role (`USER`/`ADMIN`), `balance BIGINT` minor units, timestamps. DB CHECK `balance >= 0`.
- **payment_requests**: UUID id, user FK, `amount BIGINT > 0`, reference/description, unique `idempotency_key`, status enum (`PENDING/QUEUED/PROCESSING/SUCCEEDED/FAILED/CANCELLED`), attempts, failure type/reason, retry/processing/completion timestamps. Indexes for user history, status polling, retry/reaper scans.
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

- [x] `POST /api/payments` creates PENDING payment request with CREATED event and outbox row in one transaction
- [x] Same `idempotencyKey` replay returns original request without duplicate rows/events/outbox messages
- [x] `GET /api/payments` lists own requests; `GET /api/payments/:id` returns own request / 404 for unknown
- [x] Auth enforced (401 missing token); ownership scoped to authenticated user
- [x] Unit tests cover payments service (create, replay, conflict, not-found, list)
- [x] E2E covers submit, replay, list, get/404, 401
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

## Docker Compose

```bash
docker compose up -d      # start
docker compose ps         # status
docker compose logs -f    # logs
docker compose down       # stop
docker compose down -v    # stop + remove volumes
```

## Task 3 Acceptance Checklist

- [x] `@nestjs/authentication` + `@nestjs/authorization` integrated; global auth guard enabled
- [x] `POST /api/auth/register` creates USER, hashes password (scrypt), returns JWT
- [x] `POST /api/auth/login` verifies credentials with timing-safe `PasswordHasher.verify`, returns JWT
- [x] `GET /api/users/me` returns current authenticated user (bearer token)
- [x] JWT bearer provider loads current user from DB on every request
- [x] RBAC policies: `AdminPolicy` (ADMIN) and `AuthenticatedUserPolicy` (any authenticated user)
- [x] Public routes explicitly marked (`@Public() @Can.Anyone()`)
- [x] Validation on auth DTOs; duplicate email returns 409; invalid credentials return 401
- [x] Unit tests for auth service/provider; e2e smoke covers register/login/me/401
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run test:e2e` pass
