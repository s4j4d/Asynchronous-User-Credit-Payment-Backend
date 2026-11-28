import { Prisma } from '@prisma/client';
import {
  DB_CONSTRAINT,
  getDbConstraintName,
  isCheckConstraintError,
  isUniqueConstraintError,
} from './db-constraints.js';

function prismaKnownError(
  code: string,
  meta?: Record<string, unknown>,
): Prisma.PrismaClientKnownRequestError {
  const error = new Prisma.PrismaClientKnownRequestError('db error', {
    code,
    clientVersion: 'test',
    meta,
  });
  return error;
}

describe('db constraint helpers', () => {
  it('detects unique constraint by explicit constraint name', () => {
    const error = prismaKnownError('P2002', {
      constraint: DB_CONSTRAINT.paymentRequestIdempotency,
    });
    expect(isUniqueConstraintError(error)).toBe(true);
    expect(isUniqueConstraintError(error, DB_CONSTRAINT.paymentRequestIdempotency)).toBe(
      true,
    );
    expect(isUniqueConstraintError(error, DB_CONSTRAINT.userEmailUnique)).toBe(false);
  });

  it('detects unique constraint from target metadata', () => {
    const error = prismaKnownError('P2002', {
      target: ['payment_request_id', 'type'],
    });
    expect(
      isUniqueConstraintError(
        error,
        DB_CONSTRAINT.transactionPaymentRequestTypeUnique,
      ),
    ).toBe(true);
  });

  it('detects check constraint by constraint name', () => {
    const error = prismaKnownError('P2004', {
      constraint: DB_CONSTRAINT.userBalanceNonNegative,
    });
    expect(isCheckConstraintError(error)).toBe(true);
    expect(isCheckConstraintError(error, DB_CONSTRAINT.userBalanceNonNegative)).toBe(
      true,
    );
    expect(isCheckConstraintError(error, DB_CONSTRAINT.paymentAmountPositive)).toBe(
      false,
    );
  });

  it('returns null for unknown/non-prisma errors', () => {
    expect(getDbConstraintName(new Error('boom'))).toBeNull();
    expect(isUniqueConstraintError({ code: 'P2002' })).toBe(false);
    expect(isCheckConstraintError(null)).toBe(false);
  });
});
