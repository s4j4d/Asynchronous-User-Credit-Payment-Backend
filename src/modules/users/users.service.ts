import {
  Injectable,
  Inject,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../common/db/prisma.service.ts';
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

    const existingUser = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!existingUser) {
      throw new NotFoundException('User not found');
    }

    const user = await this.prisma.user.update({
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

    return toUserResponse(user);
  }
}
