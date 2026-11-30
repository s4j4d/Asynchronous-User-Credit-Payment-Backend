import {
  Injectable,
  Inject,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { TransactionType } from '@prisma/client';
import { PrismaService } from '../../common/db/prisma.service.ts';
import {
  DB_CONSTRAINT,
  isUniqueConstraintError,
} from '../../common/db/db-constraints.ts';
import type { CreditUserDto } from './dto/credit-user.dto.ts';
import type { ListUsersQueryDto } from './dto/list-users-query.dto.ts';
import type { PaginatedUsersResponseDto } from './dto/paginated-users-response.dto.ts';
import type { UserResponseDto } from './dto/user-response.dto.ts';
import type { UserRow } from './types/user-row.types.ts';

function toUserResponse(user: UserRow): UserResponseDto {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    balance: user.balance.toString(),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

@Injectable()
export class UsersService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async getMe(userId: string): Promise<UserResponseDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        role: true,
        balance: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return toUserResponse(user);
  }

  async listUsers(query: ListUsersQueryDto): Promise<PaginatedUsersResponseDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const [total, items] = await this.prisma.$transaction([
      this.prisma.user.count(),
      this.prisma.user.findMany({
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          email: true,
          role: true,
          balance: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    ]);

    return {
      items: items.map(toUserResponse),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getById(userId: string): Promise<UserResponseDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        role: true,
        balance: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return toUserResponse(user);
  }

  async creditUser(userId: string, dto: CreditUserDto): Promise<UserResponseDto> {
    const amount = BigInt(dto.amount);
    const idempotencyKey = dto.idempotencyKey;

    // Check user exists before attempting the credit.
    const existingUser = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, balance: true },
    });
    if (!existingUser) {
      throw new NotFoundException('User not found');
    }

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        // Insert the ledger row FIRST inside the same $transaction. The
        // idempotency_key UNIQUE index is the single source of truth for
        // duplicate detection — no findFirst-then-insert.
        const balance = BigInt(existingUser.balance);
        const _creditTx = await tx.transaction.create({
          data: {
            userId,
            paymentRequestId: null,
            type: TransactionType.CREDIT,
            amount,
            idempotencyKey,
            balanceAfter: balance + amount,
            reference: dto.reference,
            description: dto.description ?? 'Admin credit/recharge',
          },
        });

        // Then increment the user balance inside the same transaction.
        const user = await tx.user.update({
          where: { id: userId },
          data: { balance: { increment: amount } },
          select: {
            id: true,
            email: true,
            role: true,
            balance: true,
            createdAt: true,
            updatedAt: true,
          },
        });

        return user;
      });

      return toUserResponse(updated);
    } catch (error) {
      if (
        isUniqueConstraintError(
          error,
          DB_CONSTRAINT.transactionIdempotencyKey,
        )
      ) {
        // Duplicate idempotency key. Load the original transaction row to
        // check whether the same key was used with a different amount.
        const original = await this.prisma.transaction.findFirst({
          where: { idempotencyKey },
          orderBy: { createdAt: 'desc' },
        });
        if (
          original &&
          original.amount !== amount
        ) {
          throw new ConflictException(
            `Idempotency key already used with a different amount`,
          );
        }
        // Same key, same amount: return current user state without re-crediting.
        const user = await this.prisma.user.findUnique({
          where: { id: userId },
          select: {
            id: true,
            email: true,
            role: true,
            balance: true,
            createdAt: true,
            updatedAt: true,
          },
        });
        if (!user) throw new NotFoundException('User not found');
        return toUserResponse(user);
      }
      throw error;
    }
  }
}
