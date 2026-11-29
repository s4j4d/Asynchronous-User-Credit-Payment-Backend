import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { TransactionType } from '@prisma/client';
import { PrismaService } from '../../common/db/prisma.service.ts';
import type { CreditUserDto } from './dto/credit-user.dto.ts';
import type { ListUsersQueryDto } from './dto/list-users-query.dto.ts';
import type { PaginatedUsersResponseDto } from './dto/paginated-users-response.dto.ts';
import type { UserResponseDto } from './dto/user-response.dto.ts';

type UserRow = {
  id: string;
  email: string;
  role: import('@prisma/client').UserRole;
  balance: bigint;
  createdAt: Date;
  updatedAt: Date;
};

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
  constructor(private readonly prisma: PrismaService) {}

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

    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true },
      });
      if (!existing) {
        throw new NotFoundException('User not found');
      }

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

      await tx.transaction.create({
        data: {
          userId: user.id,
          paymentRequestId: null,
          type: TransactionType.CREDIT,
          amount,
          balanceAfter: user.balance,
          reference: dto.reference ?? null,
          description: dto.description ?? 'Admin credit/recharge',
        },
      });

      return user;
    });

    return toUserResponse(updated);
  }
}
