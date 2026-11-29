# syntax=docker/dockerfile:1

# ── Build stage ──────────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /app

# Native module compilation (bcrypt, @prisma/client, etc.)
RUN apk add --no-cache python3 make g++ libc6-compat

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Generate Prisma client and compile the NestJS app
RUN npx prisma generate
RUN npm run build

# ── Runtime stage ────────────────────────────────────────────
FROM node:20-alpine

WORKDIR /app

RUN apk add --no-cache libc6-compat wget

# Production dependencies only
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Compiled app
COPY --from=builder /app/dist ./dist
# Prisma client (generated) and schema
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=builder /app/prisma ./prisma

ENV NODE_ENV=production

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

# Run migrations, then start the API (APP_MODE=worker runs the worker)
CMD ["sh", "-c", "npx prisma migrate deploy && if [ \"${APP_MODE:-api}\" = \"worker\" ]; then node dist/worker.js; else node dist/main; fi"]
