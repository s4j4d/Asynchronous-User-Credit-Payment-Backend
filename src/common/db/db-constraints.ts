import { Prisma } from '@prisma/client';

export const DB_CONSTRAINT = {
  userBalanceNonNegative: 'users_balance_non_negative_chk',
  paymentAmountPositive: 'payment_requests_amount_positive_chk',
  transactionAmountPositive: 'transactions_amount_positive_chk',
  transactionBalanceAfterNonNegative:
    'transactions_balance_after_non_negative_chk',
  paymentAttemptsNonNegative: 'payment_requests_attempts_non_negative_chk',
  outboxAttemptsNonNegative: 'outbox_messages_attempts_non_negative_chk',
  outboxAggregateType: 'outbox_messages_aggregate_type_chk',
  paymentRequestIdempotency: 'payment_requests_idempotency_key_key',
  transactionPaymentRequestTypeUnique:
    'transactions_payment_request_id_type_key',
  transactionIdempotencyKey: 'transactions_idempotency_key_key',
  userEmailUnique: 'users_email_key',
} as const;

export type DbConstraintName =
  (typeof DB_CONSTRAINT)[keyof typeof DB_CONSTRAINT];

export function isPrismaKnownError(
  error: unknown,
): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError;
}

export function getDbConstraintName(error: unknown): string | null {
  if (!isPrismaKnownError(error)) return null;
  const meta = error.meta as { constraint?: unknown } | undefined;
  return typeof meta?.constraint === 'string' ? meta.constraint : null;
}

export function isUniqueConstraintError(
  error: unknown,
  constraint?: DbConstraintName,
): boolean {
  if (!isPrismaKnownError(error) || error.code !== 'P2002') return false;
  if (!constraint) return true;
  const name = getDbConstraintName(error);
  if (name === constraint) return true;
  const target = (error.meta as { target?: unknown } | undefined)?.target;
  if (Array.isArray(target) && constraint === DB_CONSTRAINT.userEmailUnique) {
    return target.includes('email');
  }
  if (
    Array.isArray(target) &&
    constraint === DB_CONSTRAINT.paymentRequestIdempotency
  ) {
    return target.includes('idempotency_key') || target.includes('idempotencyKey');
  }
  if (
    Array.isArray(target) &&
    constraint === DB_CONSTRAINT.transactionIdempotencyKey
  ) {
    return target.includes('idempotency_key') || target.includes('idempotencyKey');
  }
  if (
    Array.isArray(target) &&
    constraint === DB_CONSTRAINT.transactionPaymentRequestTypeUnique
  ) {
    return (
      target.includes('payment_request_id') && target.includes('type')
    );
  }
  return false;
}

export function isCheckConstraintError(
  error: unknown,
  constraint?: DbConstraintName,
): boolean {
  if (!isPrismaKnownError(error)) return false;
  // Postgres check violations surface as P2004 (constraint failed) in recent Prisma,
  // or raw driver errors in some cases. P2004 is the standard Prisma signal.
  if (error.code !== 'P2004') return false;
  if (!constraint) return true;
  return getDbConstraintName(error) === constraint;
}
