import type { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import {
  PaymentEventType,
  PaymentFailureType,
  PaymentRequestStatus,
  TransactionType,
} from '@prisma/client';
import type { Prisma as PrismaType } from '@prisma/client';
import type { PrismaService } from '../../../common/db/prisma.service.ts';
import type { SettlementResult } from '../types/payment-process.types.ts';
import type {
  FailureInput,
  FailureOutcome,
  PaymentRef,
} from '../types/payment-failure.types.ts';
import { computeNextRetryAt } from '../utils/payment-retry-utils.utils.ts';
import { getFailureSimulation } from '../utils/payment-failure-simulation.utils.ts';

type Tx = PrismaType.TransactionClient;

export async function settlePayment(
  prisma: PrismaService,
  config: ConfigService,
  logger: Logger,
  paymentRequestId: string,
  userId: string,
  attempt: number,
): Promise<SettlementResult> {
  const ref: PaymentRef = { paymentRequestId, userId, attempt };

  try {
    const result = await prisma.$transaction((tx: Tx) =>
      settleInTransaction(tx, config, ref),
    );
    logResult(logger, paymentRequestId, result);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`Settlement error for payment ${paymentRequestId}: ${message}`);
    return handleSettlementError(prisma, config, logger, ref, message);
  }
}

async function settleInTransaction(
  tx: Tx,
  config: ConfigService,
  target: PaymentRef,
): Promise<SettlementResult> {
  const { paymentRequestId, attempt } = target;

  // FENCE: first statement. Only the worker that claimed this exact attempt may
  // continue. It also takes the payment row lock (lock order: payment, then user).
  const fenced = await tx.paymentRequest.updateMany({
    where: {
      id: paymentRequestId,
      status: PaymentRequestStatus.PROCESSING,
      attempts: attempt,
    },
    data: { updatedAt: new Date() },
  });
  if (fenced.count !== 1) return { kind: 'skipped', reason: 'stale' };

  // The fence proves the row exists and is PROCESSING, so no status checks are needed.
  const payment = await tx.paymentRequest.findUniqueOrThrow({
    where: { id: paymentRequestId },
    select: { userId: true, amount: true, reference: true, description: true },
  });
  const ref: PaymentRef = { ...target, userId: payment.userId };

  // Defensive idempotency: a DEBIT already exists, so only finish the bookkeeping.
  const existingDebit = await tx.transaction.findUnique({
    where: {
      paymentRequestId_type: { paymentRequestId, type: TransactionType.DEBIT },
    },
    select: { balanceAfter: true },
  });
  if (existingDebit) {
    await recordSuccess(tx, ref, payment.amount, existingDebit.balanceAfter);
    return { kind: 'succeeded' };
  }

  const simulationEnabled =
    config.get<boolean>('ENABLE_FAILURE_SIMULATION', false) ||
    process.env.ENABLE_FAILURE_SIMULATION === 'true';
  const simulation = simulationEnabled
    ? getFailureSimulation(
        config,
        payment.reference,
        payment.description,
        payment.amount,
      )
    : null;
  if (simulation?.kind === 'fail') {
    return failAttempt(tx, config, ref, simulation);
  }

  // Atomic debit: the conditional relative update prevents a negative balance.
  const debited = await tx.user.updateMany({
    where: { id: payment.userId, balance: { gte: payment.amount } },
    data: { balance: { decrement: payment.amount } },
  });
  if (debited.count !== 1) {
    const user = await tx.user.findUnique({
      where: { id: payment.userId },
      select: { balance: true },
    });
    return failAttempt(tx, config, ref, {
      failureType: PaymentFailureType.BUSINESS,
      reason: `Insufficient balance (available=${user?.balance.toString() ?? 'unknown'})`,
      retryable: false,
    });
  }

  // Same tx and the user row is still locked, so this is the value our debit produced.
  const { balance: balanceAfter } = await tx.user.findUniqueOrThrow({
    where: { id: payment.userId },
    select: { balance: true },
  });

  await tx.transaction.create({
    data: {
      userId: payment.userId,
      paymentRequestId,
      type: TransactionType.DEBIT,
      amount: payment.amount,
      balanceAfter,
      reference: payment.reference,
      description: payment.description,
    },
  });
  await recordSuccess(tx, ref, payment.amount, balanceAfter);

  return { kind: 'succeeded' };
}

async function failAttempt(
  tx: Tx,
  config: ConfigService,
  ref: PaymentRef,
  failure: FailureInput,
): Promise<SettlementResult> {
  const outcome = resolveFailure(config, ref.attempt, failure);
  const recorded = await recordFailure(tx, ref, failure, outcome);
  if (!recorded) return { kind: 'skipped', reason: 'stale' };

  return {
    kind: 'failed',
    failureType: failure.failureType,
    reason: outcome.reason,
    retryable: outcome.willRetry,
  };
}

async function recordSuccess(
  tx: Tx,
  ref: PaymentRef,
  amount: bigint,
  balanceAfter: bigint,
): Promise<void> {
  await tx.paymentRequest.update({
    where: { id: ref.paymentRequestId },
    data: {
      status: PaymentRequestStatus.SUCCEEDED,
      failureType: null,
      failureReason: null,
      nextRetryAt: null,
      processingStartedAt: null,
      completedAt: new Date(),
    },
  });
  await tx.paymentEvent.create({
    data: {
      paymentRequestId: ref.paymentRequestId,
      userId: ref.userId,
      type: PaymentEventType.SUCCEEDED,
      fromStatus: PaymentRequestStatus.PROCESSING,
      toStatus: PaymentRequestStatus.SUCCEEDED,
      attempt: ref.attempt,
      metadata: {
        amount: amount.toString(),
        balanceAfter: balanceAfter.toString(),
      },
    },
  });
}

/**
 * Runs after the settle transaction threw (it is rolled back, so no debit exists).
 * Records a TECHNICAL failure in its own transaction, but only if we still own the job.
 */
async function handleSettlementError(
  prisma: PrismaService,
  config: ConfigService,
  logger: Logger,
  ref: PaymentRef,
  message: string,
): Promise<SettlementResult> {
  const failure: FailureInput = {
    failureType: PaymentFailureType.TECHNICAL,
    reason: `Settlement error: ${message}`,
    retryable: true,
  };
  const outcome = resolveFailure(config, ref.attempt, failure);

  try {
    const recorded = await prisma.$transaction((tx: Tx) =>
      recordFailure(tx, ref, failure, outcome),
    );
    if (!recorded) {
      logger.warn(
        `Settlement error for ${ref.paymentRequestId} ignored: stale worker (attempt ${ref.attempt})`,
      );
      return { kind: 'skipped', reason: 'stale' };
    }
  } catch (error) {
    // The failure itself could not be written (database likely down). The payment
    // stays PROCESSING and the reaper recovers it once the timeout passes.
    const msg = error instanceof Error ? error.message : String(error);
    logger.error(`Failed to record settlement error for ${ref.paymentRequestId}: ${msg}`);
  }

  return {
    kind: 'failed',
    failureType: failure.failureType,
    reason: outcome.reason,
    retryable: outcome.willRetry,
  };
}

/** Pure decision: retry later, fail for good, or fail because retries ran out. */
export function resolveFailure(
  config: ConfigService,
  attempt: number,
  failure: FailureInput,
): FailureOutcome {
  const maxAttempts = config.get<number>('PAYMENT_MAX_ATTEMPTS', 4);
  const exhausted = failure.retryable && attempt >= maxAttempts;
  const willRetry = failure.retryable && !exhausted;

  return {
    willRetry,
    toStatus: willRetry ? PaymentRequestStatus.PENDING : PaymentRequestStatus.FAILED,
    reason: exhausted ? `MAX_RETRIES_EXCEEDED: ${failure.reason}` : failure.reason,
    nextRetryAt: willRetry ? computeNextRetryAt(config, attempt) : null,
  };
}

/** Writes the outcome. Returns false if this worker no longer owns the job (stale). */
export async function recordFailure(
  tx: Tx,
  ref: PaymentRef,
  failure: FailureInput,
  outcome: FailureOutcome,
): Promise<boolean> {
  const updated = await tx.paymentRequest.updateMany({
    where: {
      id: ref.paymentRequestId,
      status: PaymentRequestStatus.PROCESSING,
      attempts: ref.attempt, // fence
    },
    data: {
      status: outcome.toStatus,
      failureType: failure.failureType,
      failureReason: outcome.reason.slice(0, 255),
      nextRetryAt: outcome.nextRetryAt,
      processingStartedAt: null,
      completedAt: outcome.willRetry ? null : new Date(),
    },
  });
  if (updated.count !== 1) return false; // stale: no status change, no event

  await tx.paymentEvent.create({
    data: {
      paymentRequestId: ref.paymentRequestId,
      userId: ref.userId,
      type: outcome.willRetry ? PaymentEventType.RETRY_TRIGGERED : PaymentEventType.FAILED,
      fromStatus: PaymentRequestStatus.PROCESSING,
      toStatus: outcome.toStatus,
      attempt: ref.attempt,
      metadata: {
        failureType: failure.failureType,
        reason: outcome.reason,
        retryable: outcome.willRetry,
        nextRetryAt: outcome.nextRetryAt?.toISOString() ?? null,
      },
    },
  });
  return true;
}

function logResult(logger: Logger, paymentRequestId: string, result: SettlementResult): void {
  if (result.kind === 'succeeded') {
    logger.log(`Payment ${paymentRequestId} succeeded`);
  } else if (result.kind === 'failed') {
    logger.warn(
      `Payment ${paymentRequestId} failed (${result.failureType}, retryable=${result.retryable}): ${result.reason}`,
    );
  } else if (result.reason === 'stale') {
    logger.warn(`Payment ${paymentRequestId} settlement skipped: stale worker`);
  } else {
    logger.debug(`Payment ${paymentRequestId} settlement skipped: ${result.reason}`);
  }
}