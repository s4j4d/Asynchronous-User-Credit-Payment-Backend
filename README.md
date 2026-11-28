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

This repository currently implements **Task 1 — Bootstrap & infrastructure**:

- NestJS API and worker skeletons
- Docker Compose for Postgres, Redis, RabbitMQ (management UI)
- Env validation via Joi (`ConfigModule.forRoot` + schema)
- Prisma bootstrap (`PrismaModule`, placeholder schema for generation)
- Redis and RabbitMQ client modules
- Health endpoints: `GET /health/live`, `GET /health/ready`
- Swagger docs at `/docs`
- Lint/build/unit/e2e smoke tests

Domain schema, auth, payments, outbox publisher, worker settlement, retries, and admin reports are delivered in subsequent tasks per the execution plan.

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

### 5. Generate Prisma client

```bash
npm run prisma:generate
```

> Task 1 includes a placeholder Prisma schema so the Prisma module compiles. Task 2 replaces it with the full domain schema and migrations.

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
| `npm run prisma:migrate` | Run dev migrations (Task 2+) |
| `npm run prisma:deploy` | Deploy migrations |
| `npm run prisma:seed` | Seed database (Task 2+) |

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

## Task 1 Acceptance Checklist

- [x] Docker Compose starts Postgres, Redis, RabbitMQ
- [x] `.env.example` documents required env vars; invalid config fails fast
- [x] API boots; `GET /health/live` returns 200
- [x] `GET /health/ready` reports DB/Redis/RMQ health
- [x] Worker boots without HTTP port conflict
- [x] Swagger UI available at `/docs`
- [x] Lint/typecheck/build pass

## Next Tasks

1. **Task 2** — Prisma domain schema, constraints, migrations, seed
2. **Task 3** — JWT auth & RBAC
3. **Task 4** — Users/balances/credit API
4. **Task 5** — Payment submission, idempotency, events, outbox row
5. **Task 6** — Outbox publisher
6. **Task 7** — RabbitMQ topology + worker claim
7. **Task 8** — Settlement, simulation, atomic debit
8. **Task 9** — Cancel + PROCESSING reaper
9. **Task 10** — Auto-retry, manual retry, DLQ
10. **Task 11** — Admin reports, caching, rate limiting
11. **Task 12** — E2E acceptance, reconciliation, docs
