# Tops Task — Asynchronous User Credit Payment Backend

MVP backend for managing user credit balances and processing payment requests asynchronously with strong correctness guarantees (no double debit, no negative balance, idempotent processing).

## Stack

- **NestJS** (API + worker entrypoints)
- **PostgreSQL** + **Prisma** (source of truth)
- **RabbitMQ** (async work delivery, at-least-once)
- **Redis** (optimization: cache/rate-limit/idempotency fast-path; not correctness authority)
- **JWT** auth/RBAC (planned in Task 3)
- **Docker Compose** for local infra

## Project Status

- **Task 1 — Bootstrap & infrastructure**: complete.
- **Task 2 — Prisma domain schema, constraints, migrations, seed**: complete (code/migration/seed); live DB migration apply not verified in this session because Docker Desktop engine was unavailable.

Planned next: auth/RBAC (Task 3), users/credits (Task 4), payment submission + idempotency + outbox row (Task 5), outbox publisher (Task 6), RMQ topology/worker claim (Task 7), settlement/simulation/atomic debit (Task 8), cancel/reaper (Task 9), retry/manual retry/DLQ (Task 10), admin reports/caching/rate limiting (Task 11), E2E acceptance/reconciliation/docs (Task 12).

## Quick Start

### 1. Prerequisites

- Node.js 22+ (tested with Node 26.x)
- npm
- Docker Desktop / Docker Compose

### 2. Configure environment

```bash
cp .env.example .env
```

Review `.env` values. Defaults match `docker-compose.yml`.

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
npm run prisma:migrate -- --name init_domain   # first time only, or use deploy
# for existing migration history:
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
| `npm run test:e2e` | E2E smoke tests (Vitest) |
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
- **JWT**: `JWT_SECRET`, `JWT_EXPIRES_IN` (used by Task 3+)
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

`npm run prisma:seed` creates deterministic dev users (idempotent upsert by email):

| Email | Role | Balance (minor units) | Password |
|---|---|---:|---|
| `admin@tops.local` | ADMIN | 0 | `Admin123!` |
| `alice@tops.local` | USER | 100000 | `Password123!` |
| `bob@tops.local` | USER | 50000 | `Password123!` |
| `charlie@tops.local` | USER | 0 | `Password123!` |

Seed also records initial CREDIT ledger rows for seeded non-zero balances (skips existing seed reference). Re-seeding does **not** overwrite existing user balances.

## Health Checks

- `GET /health/live` — liveness only; returns `{ status: "ok", timestamp }`.
- `GET /health/ready` — readiness; checks PostgreSQL (`SELECT 1`), Redis (`PING`), RabbitMQ (channel open). Returns 503 with per-dependency details when any dependency is down.

## Docker Compose

```bash
docker compose up -d      # start
docker compose ps         # status
docker compose logs -f    # logs
docker compose down       # stop
docker compose down -v    # stop + remove volumes
```

## Task 2 Acceptance Checklist

- [x] Prisma schema models users, payment_requests, transactions, payment_events, outbox_messages
- [x] Enums/statuses/failure types/transaction types/outbox statuses defined
- [x] Money stored as integer minor units (`BIGINT`)
- [x] Unique idempotency key on payment requests
- [x] Unique `(payment_request_id, type)` on transactions
- [x] Raw SQL CHECK constraints for non-negative balance, positive amounts, non-negative attempts/balance_after
- [x] Indexes for payment status/created_at, user history, transaction reporting, outbox polling
- [x] Initial migration SQL committed
- [x] Deterministic seed script + `prisma.seed` config
- [x] Prisma client generated
- [x] Lint/build/unit tests pass
- [ ] Live `prisma migrate deploy`/seed verified against running Postgres (Docker Desktop engine unavailable this session)
