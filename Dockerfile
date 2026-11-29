# syntax=docker/dockerfile:1

ARG NODE_VERSION=22.22

# ── Build stage ──────────────────────────────────────────────
FROM node:${NODE_VERSION}-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Generate Prisma client and compile the NestJS app
RUN npx prisma generate
RUN npm run build

# ── Runtime stage ────────────────────────────────────────────
FROM node:${NODE_VERSION}-alpine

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

# Run migrations, then start the API (APP_MODE=worker runs the worker)
CMD ["sh", "-c", "npx prisma migrate deploy && if [ \"${APP_MODE:-api}\" = \"worker\" ]; then node dist/worker.js; else node dist/main; fi"]