import * as crypto from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OutboxStatus,
  PaymentEventType,
  PaymentFailureType,
  PaymentRequestStatus,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../common/db/prisma.service.ts';
import {
  DB_CONSTRAINT,
  isUniqueConstraintError,
} from '../../common/db/db-constraints.ts';
import type { AuthenticatedUser } from '../../common/types/auth.types.ts';
import { CreatePaymentRequestDto } from './dto/create-payment-request.dto.ts';
import type { PaymentRequestDto } from './dto/payment-request-response.dto.ts';
import {
  PaymentDlqEntryDto,
  PaymentDlqListResponseDto,
} from './dto/payment-retry.dto.ts';
import type { PaymentRequestRow } from './types/payment-request-row.types.ts';

function toPaymentResponse(row: PaymentRequestRow): PaymentRequestDto {
  return {
    id: row.id,
    userId: row.userId,
    amount: row.amount.toString(),
    reference: row.reference,
    description: row.description ?? null,
    idempotencyKey: row.idempotencyKey,
    requestPayloadHash: row.requestPayloadHash ?? null,
    status: row.status,
    attempts: row.attempts,
    failureType: row.failureType ?? null,
    failureReason: row.failureReason ?? null,
    nextRetryAt: row.nextRetryAt ?? null,
    processingStartedAt: row.processingStartedAt ?? null,
    completedAt: row.completedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function sha256Hex(input: string): string {
  return require('crypto').createHash('sha256').update(input).digest('hex');
}

function payloadHash(dto: CreatePaymentRequestDto): string {
  return sha256Hex(
    `${dto.amount}|${dto.reference}|${dto.description ?? ''}|${dto.idempotencyKey}`,
  );
}

const REQUEST_SELECT = {
  id: true,
  userId: true,
  amount: true,
  reference: true,
  description: true,
  idempotencyKey: true,
  requestPayloadHash: true,
  status: true,
  attempts: true,
  failureType: true,
  failureReason: true,
  nextRetryAt: true,
  processingStartedAt: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async submit(
    userId: string,
    dto: CreatePaymentRequestDto,
  ): Promise<{ request: PaymentRequestDto; replayed: boolean }> {
    const amount = BigInt(dto.amount);

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const row = await tx.paymentRequest.create({
          data: {
            userId,
            amount,
            reference: dto.reference,
            description: dto.description ?? null,
            idempotencyKey: dto.idempotencyKey ?? crypto.randomUUID(),
            requestPayloadHash: payloadHash(dto),
            status: PaymentRequestStatus.PENDING,
          },
          select: REQUEST_SELECT,
        });

        await tx.paymentEvent.create({
          data: {
            paymentRequestId: row.id,
            userId,
            type: PaymentEventType.CREATED,
            fromStatus: null,
            toStatus: PaymentRequestStatus.PENDING,
            attempt: 0,
            metadata: {
              amount: row.amount.toString(),
              reference: row.reference,
              description: row.description ?? null,
              idempotencyKey: row.idempotencyKey,
            },
          },
        });

        await tx.outboxMessage.create({
          data: {
            aggregateType: 'payment_request',
            aggregateId: row.id,
            eventType: 'payment_request.created',
            payload: {
              id: row.id,
              userId: row.userId,
              amount: row.amount.toString(),
              reference: row.reference,
              description: row.description ?? null,
              idempotencyKey: row.idempotencyKey,
              status: row.status,
              createdAt: row.createdAt.toISOString(),
            },
            status: 'PENDING',
          },
        });

        return row;
      });

      return { request: toPaymentResponse(created), replayed: false };
    } catch (error) {
      if (
        isUniqueConstraintError(
          error,
          DB_CONSTRAINT.paymentRequestIdempotency,
        )
      ) {
        const existing = await this.prisma.paymentRequest.findUnique({
          where: { idempotencyKey: dto.idempotencyKey },
          select: REQUEST_SELECT,
        });
        if (!existing) {
          throw new ConflictException(
            'Idempotency key conflict; retry the request',
          );
        }
        // Same idempotencyKey with a different payload hash is a conflict.
        if (existing.requestPayloadHash !== payloadHash(dto)) {
          throw new ConflictException(
            'Idempotency key conflict: same key used with a different payload',
          );
        }
        return { request: toPaymentResponse(existing), replayed: true };
      }
      throw error;
    }
  }

  async getByIdForUser(userId: string, id: string): Promise<PaymentRequestDto> {
    const row = await this.prisma.paymentRequest.findFirst({
      where: { id, userId },
      select: REQUEST_SELECT,
    });
    if (!row) {
      throw new NotFoundException('Payment request not found');
    }
    return toPaymentResponse(row);
  }

  async listForUser(userId: string): Promise<PaymentRequestDto[]> {
    const rows = await this.prisma.paymentRequest.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: REQUEST_SELECT,
    });
    return rows.map(toPaymentResponse);
  }

  async cancel(
    id: string,
    actor: AuthenticatedUser,
  ): Promise<PaymentRequestDto> {
    const existing = await this.prisma.paymentRequest.findUnique({
      where: { id },
      select: REQUEST_SELECT,
    });
    if (!existing) {
      throw new NotFoundException('Payment request not found');
    }

    const isOwner = existing.userId === actor.id;
    const isAdmin = actor.role === UserRole.ADMIN;
    if (!isOwner && !isAdmin) {
      throw new ForbiddenException("Cannot cancel another user's payment request");
    }

    if (existing.status === PaymentRequestStatus.CANCELLED) {
      return toPaymentResponse(existing);
    }

    if (
      existing.status === PaymentRequestStatus.SUCCEEDED ||
      existing.status === PaymentRequestStatus.FAILED
    ) {
      throw new ConflictException(
        `Cannot cancel a ${existing.status.toLowerCase()} payment request`,
      );
    }

    if (existing.status === PaymentRequestStatus.PROCESSING) {
      throw new ConflictException(
        'Cannot cancel a processing payment request; wait for settlement or reaper',
      );
    }

    if (
      existing.status !== PaymentRequestStatus.PENDING &&
      existing.status !== PaymentRequestStatus.QUEUED
    ) {
      throw new BadRequestException(
        `Cannot cancel payment in status ${existing.status}`,
      );
    }

    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.paymentRequest.updateMany({
        where: {
          id,
          status: { in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.QUEUED] },
        },
        data: {
          status: PaymentRequestStatus.CANCELLED,
          failureType: null,
          failureReason: null,
          nextRetryAt: null,
          processingStartedAt: null,
          completedAt: now,
        },
      });

      if (result.count !== 1) {
        const current = await tx.paymentRequest.findUnique({
          where: { id },
          select: REQUEST_SELECT,
        });
        if (!current) throw new NotFoundException('Payment request not found');
        return { row: current, changed: false };
      }

      const row = await tx.paymentRequest.findUnique({
        where: { id },
        select: REQUEST_SELECT,
      });
      if (!row) throw new NotFoundException('Payment request not found');

      await tx.paymentEvent.create({
        data: {
          paymentRequestId: id,
          userId: existing.userId,
          type: PaymentEventType.CANCELLED,
          fromStatus: existing.status,
          toStatus: PaymentRequestStatus.CANCELLED,
          attempt: existing.attempts,
          metadata: {
            cancelledBy: actor.id,
            cancelledByRole: actor.role,
            reason: isAdmin && !isOwner ? 'admin_cancel' : 'user_cancel',
          },
        },
      });

      return { row, changed: true };
    });

    if (!updated.changed) {
      if (updated.row.status === PaymentRequestStatus.CANCELLED) {
        return toPaymentResponse(updated.row);
      }
      if (
        updated.row.status === PaymentRequestStatus.SUCCEEDED ||
        updated.row.status === PaymentRequestStatus.FAILED
      ) {
        throw new ConflictException(
          `Cannot cancel a ${updated.row.status.toLowerCase()} payment request`,
        );
      }
      if (updated.row.status === PaymentRequestStatus.PROCESSING) {
        throw new ConflictException(
          'Cannot cancel a processing payment request; wait for settlement or reaper',
        );
      }
    }

    return toPaymentResponse(updated.row);
  }

  private computeNextRetryAt(attempt: number): Date | null {
    const maxAttempts = this.config.get<number>('PAYMENT_MAX_ATTEMPTS', 4);
    if (attempt >= maxAttempts) return null;
    const raw = this.config.get<string>(
      'PAYMENT_RETRY_BACKOFF_MS',
      '5000,30000,120000',
    );
    const jitterRatio = this.config.get<number>('PAYMENT_RETRY_JITTER_RATIO', 0.2);
    const backoffs = raw
      .split(',')
      .map((v) => Number.parseInt(v.trim(), 10))
      .filter((v) => Number.isFinite(v) && v > 0);
    const idx = Math.max(0, Math.min(attempt - 1, backoffs.length - 1));
    const base = backoffs[idx] ?? 5000;
    const jitter = base * jitterRatio * (Math.random() * 2 - 1);
    return new Date(Date.now() + Math.max(0, Math.round(base + jitter)));
  }

  /**
   * Admin manual retry: requeue a FAILED (TECHNICAL) payment back to PENDING with a fresh
   * nextRetryAt and RETRY_TRIGGERED event. BUSINESS failures and terminal SUCCEEDED/CANCELLED
   * cannot be retried; non-admin/non-owner callers are rejected.
   */
  async manualRetry(
    id: string,
    actor: AuthenticatedUser,
    reason?: string,
  ): Promise<PaymentRequestDto> {
    const existing = await this.prisma.paymentRequest.findUnique({
      where: { id },
      select: REQUEST_SELECT,
    });
    if (!existing) {
      throw new NotFoundException('Payment request not found');
    }

    const isOwner = existing.userId === actor.id;
    const isAdmin = actor.role === UserRole.ADMIN;
    if (!isOwner && !isAdmin) {
      throw new ForbiddenException("Cannot retry another user's payment request");
    }

    if (existing.status === PaymentRequestStatus.SUCCEEDED) {
      throw new ConflictException('Cannot retry a SUCCEEDED payment request');
    }
    if (existing.status === PaymentRequestStatus.CANCELLED) {
      throw new ConflictException('Cannot retry a CANCELLED payment request');
    }
    if (existing.status === PaymentRequestStatus.PENDING || existing.status === PaymentRequestStatus.QUEUED) {
      throw new ConflictException(
        `Payment request is already ${existing.status.toLowerCase()}; no retry needed`,
      );
    }
    if (existing.status === PaymentRequestStatus.PROCESSING) {
      throw new ConflictException('Cannot retry a PROCESSING payment request; wait for settlement or reaper');
    }
    if (
      existing.status === PaymentRequestStatus.FAILED &&
      existing.failureType !== PaymentFailureType.TECHNICAL
    ) {
      throw new ConflictException(
        `Cannot retry a ${existing.failureType?.toLowerCase() ?? 'business'} failure; only TECHNICAL failures are retryable`,
      );
    }

    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.paymentRequest.updateMany({
        where: {
          id,
          status: { in: [PaymentRequestStatus.FAILED] },
        },
        data: {
          status: PaymentRequestStatus.PENDING,
          failureType: null,
          failureReason: null,
          processingStartedAt: null,
          completedAt: null,
          nextRetryAt: this.computeNextRetryAt(existing.attempts) ?? now,
        },
      });

      if (result.count !== 1) {
        const current = await tx.paymentRequest.findUnique({
          where: { id },
          select: REQUEST_SELECT,
        });
        if (!current) throw new NotFoundException('Payment request not found');
        return { row: current, changed: false };
      }

      const row = await tx.paymentRequest.findUnique({
        where: { id },
        select: REQUEST_SELECT,
      });
      if (!row) throw new NotFoundException('Payment request not found');

      await tx.paymentEvent.create({
        data: {
          paymentRequestId: id,
          userId: existing.userId,
          type: PaymentEventType.RETRY_TRIGGERED,
          fromStatus: PaymentRequestStatus.FAILED,
          toStatus: PaymentRequestStatus.PENDING,
          attempt: existing.attempts,
          metadata: {
            manual: true,
            retriedBy: actor.id,
            retriedByRole: actor.role,
            reason: reason ?? 'admin_manual_retry',
          },
        },
      });

      return { row, changed: true };
    });

    if (!updated.changed) {
      if (updated.row.status === PaymentRequestStatus.PENDING || updated.row.status === PaymentRequestStatus.QUEUED) {
        return toPaymentResponse(updated.row);
      }
      throw new ConflictException(
        `Cannot retry payment in status ${updated.row.status.toLowerCase()}`,
      );
    }

    return toPaymentResponse(updated.row);
  }

  /**
   * Admin DLQ listing: FAILED payments joined with their FAILED outbox rows (if any),
   * so operators can see terminal failures and outbox publish failures in one place.
   */
  async listDlq(limit = 100): Promise<PaymentDlqListResponseDto> {
    const take = Math.min(Math.max(1, limit), 200);
    const failedOutbox = await this.prisma.outboxMessage.findMany({
      where: { status: OutboxStatus.FAILED },
      orderBy: { updatedAt: 'desc' },
      take,
      select: {
        id: true,
        aggregateId: true,
        attempts: true,
        lastError: true,
        updatedAt: true,
      },
    });

    const failedPayments = await this.prisma.paymentRequest.findMany({
      where: { status: PaymentRequestStatus.FAILED },
      orderBy: { completedAt: 'desc' },
      take,
      select: REQUEST_SELECT,
    });

    const outboxByPayment = new Map(
      failedOutbox
        .filter((o) => o.aggregateId)
        .map((o) => [o.aggregateId, o]),
    );

    const paymentItems: PaymentDlqEntryDto[] = failedPayments.map((row) => ({
      id: row.id,
      userId: row.userId,
      amount: row.amount.toString(),
      reference: row.reference,
      status: row.status,
      attempts: row.attempts,
      failureType: row.failureType ?? null,
      failureReason: row.failureReason ?? null,
      nextRetryAt: row.nextRetryAt ?? null,
      requeuedAt: null,
      outboxMessageId: null,
      outboxAttempts: null,
      lastError: null,
      failedAt: row.completedAt ?? null,
    }));

    const paymentById = new Map(paymentItems.map((p) => [p.id, p]));
    const outboxOnlyItems: PaymentDlqEntryDto[] = failedOutbox
      .filter((o) => !paymentById.has(o.aggregateId))
      .map((o) => ({
        id: o.aggregateId,
        userId: '',
        amount: '0',
        reference: '',
        status: 'OUTBOX_FAILED',
        attempts: 0,
        failureType: null,
        failureReason: null,
        nextRetryAt: null,
        requeuedAt: null,
        outboxMessageId: o.id,
        outboxAttempts: o.attempts,
        lastError: o.lastError,
        failedAt: o.updatedAt ?? null,
      }));

    const items = [...paymentItems, ...outboxOnlyItems];
    for (const item of paymentItems) {
      const ob = outboxByPayment.get(item.id);
      if (ob) {
        item.outboxMessageId = ob.id;
        item.outboxAttempts = ob.attempts;
        item.lastError = ob.lastError;
      }
    }

    return { items };
  }
}