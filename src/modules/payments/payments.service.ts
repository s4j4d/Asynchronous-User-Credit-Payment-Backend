import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  PaymentEventType,
  PaymentRequestStatus,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../common/db/prisma.service.js';
import {
  DB_CONSTRAINT,
  isUniqueConstraintError,
} from '../../common/db/db-constraints.js';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import type { CreatePaymentRequestDto } from './dto/create-payment-request.dto.js';
import type { PaymentRequestDto } from './dto/payment-request-response.dto.js';

type PaymentRequestRow = {
  id: string;
  userId: string;
  amount: bigint;
  reference: string;
  description: string | null;
  idempotencyKey: string;
  status: PaymentRequestStatus;
  attempts: number;
  failureType: string | null;
  failureReason: string | null;
  nextRetryAt: Date | null;
  processingStartedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function toPaymentResponse(row: PaymentRequestRow): PaymentRequestDto {
  return {
    id: row.id,
    userId: row.userId,
    amount: row.amount.toString(),
    reference: row.reference,
    description: row.description ?? null,
    idempotencyKey: row.idempotencyKey,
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

const REQUEST_SELECT = {
  id: true,
  userId: true,
  amount: true,
  reference: true,
  description: true,
  idempotencyKey: true,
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
  constructor(private readonly prisma: PrismaService) {}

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
            idempotencyKey: dto.idempotencyKey,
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
}