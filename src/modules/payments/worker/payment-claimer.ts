import type { ProcessEnvelope } from '../types/payment-process.types.ts';
import {
  PaymentEventType,
  PaymentRequestStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/db/prisma.service.ts';
import { Prisma as PrismaType } from '@prisma/client';
import type { ClaimResult } from '../types/payment-claim.types.ts';

export async function claimPayment(
  prisma: PrismaService,
  paymentRequestId: string,
  envelope: ProcessEnvelope | null,
): Promise<ClaimResult> {
  const now = new Date();
  return prisma.$transaction<ClaimResult>(async (tx: PrismaType.TransactionClient) => {
    try {
      return await claimInTransaction(tx, paymentRequestId, now, envelope);
    } catch (error: unknown) {
      if (
        error instanceof PrismaType.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        // Record vanished between our read and the claim update — another
        // worker already took it. Treat as race lost, not a DLQ-worthy failure.
        return { kind: 'race_lost' };
      }
      throw error;
    }
  });
}

async function claimInTransaction(
  tx: PrismaType.TransactionClient,
  paymentRequestId: string,
  now: Date,
  envelope: ProcessEnvelope | null,
): Promise<ClaimResult> {
  const current = await tx.paymentRequest.findUnique({
    where: { id: paymentRequestId },
    select: {
      id: true,
      userId: true,
      status: true,
      attempts: true,
      nextRetryAt: true,
    },
  });
  if (!current) return { kind: 'missing' };

  if (
    current.status === PaymentRequestStatus.SUCCEEDED ||
    current.status === PaymentRequestStatus.FAILED ||
    current.status === PaymentRequestStatus.CANCELLED
  ) {
    return { kind: 'terminal', status: current.status };
  }

  if (current.status === PaymentRequestStatus.PROCESSING) {
    return { kind: 'already_processing' };
  }

  if (
    current.status !== PaymentRequestStatus.PENDING &&
    current.status !== PaymentRequestStatus.QUEUED
  ) {
    return { kind: 'skipped', status: current.status };
  }

  // A PENDING payment whose nextRetryAt is still in the future must not be
  // claimed yet — it is waiting for its scheduled retry.
  if (
    current.status === PaymentRequestStatus.PENDING &&
    current.nextRetryAt &&
    current.nextRetryAt.getTime() > now.getTime()
  ) {
    return { kind: 'skipped', status: current.status };
  }

  // Claim with fence: WHERE includes the attempts value we read. The count
  // check guarantees no other worker stole the row between our read and this
  // update. We read the attempts value back from the updated row rather than
  // computing current.attempts + 1 (no "read + 1").
  const updated = await tx.paymentRequest.updateMany({
    where: {
      id: current.id,
      attempts: current.attempts,
      status: {
        in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.QUEUED],
      },
    },
    data: {
      status: PaymentRequestStatus.PROCESSING,
      processingStartedAt: now,
      attempts: { increment: 1 },
    },
  });

  if (updated.count !== 1) return { kind: 'race_lost' };

  const claimed = await tx.paymentRequest.findUniqueOrThrow({
    where: { id: current.id },
    select: { id: true, userId: true, attempts: true },
  });

  await tx.paymentEvent.create({
    data: {
      paymentRequestId: current.id,
      userId: current.userId,
      type: PaymentEventType.PROCESSING_STARTED,
      fromStatus: current.status,
      toStatus: PaymentRequestStatus.PROCESSING,
      attempt: claimed.attempts,
      metadata: {
        claimedAt: now.toISOString(),
        sourceEventType: envelope?.eventType ?? null,
      },
    },
  });

  return {
    kind: 'claimed',
    id: claimed.id,
    userId: claimed.userId,
    attempt: claimed.attempts,
  };
}
