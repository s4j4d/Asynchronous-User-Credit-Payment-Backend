import {
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../../common/db/prisma.service.ts';
import type { AdminReportQueryDto } from './dto/admin-report-query.dto.ts';
import type { ReportScope } from './dto/report-scope.ts';
import type { AdminReportResponseDto } from './dto/admin-report-response.dto.ts';

@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async adminReport(
    query: AdminReportQueryDto,
  ): Promise<AdminReportResponseDto> {
    const scope: ReportScope = query.scope ?? 'payment';

    const from = query.from ?? null;
    const to = query.to ?? null;
    const role = query.role ?? null;

    let entries: { status: string; count: number; totalAmount: string }[];
    let totalCount = 0;
    let totalAmount = '0';

    const result = await this.prisma.$transaction(
      async (tx) => {
        if (scope === 'payment') {
          return this.buildPaymentEntries(tx, from, to);
        }
        if (scope === 'user') {
          return this.buildUserEntries(tx, from, to, role as UserRole);
        }
        return this.buildBalanceEntries(tx, role as UserRole);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );

    entries = result.entries;
    totalCount = result.totalCount;
    totalAmount = result.totalAmount;

    return {
      scope,
      from,
      to,
      role,
      generatedAt: new Date().toISOString(),
      entries,
      totalCount,
      totalAmount,
    };
  }

  private async buildPaymentEntries(
    tx: Prisma.TransactionClient,
    from: string | null,
    to: string | null,
  ): Promise<{
    entries: { status: string; count: number; totalAmount: string }[];
    totalCount: number;
    totalAmount: string;
  }> {
    const rows = await tx.paymentRequest.findMany({
      where: {
        createdAt: this.dateRangeWhere(from, to),
      },
      orderBy: { createdAt: 'desc' },
    });
    const byStatus = new Map<string, { count: number; total: bigint }>();
    for (const row of rows) {
      const amount = row.amount;
      const existing = byStatus.get(row.status) ?? { count: 0, total: 0n };
      byStatus.set(row.status, {
        count: existing.count + 1,
        total: existing.total + amount,
      });
    }
    const entries = [...byStatus.entries()].map(([status, value]) => ({
      status,
      count: value.count,
      totalAmount: value.total.toString(),
    }));
    const totalCount = rows.length;
    const totalAmount = rows.reduce(
      (sum, row) => sum + row.amount,
      0n,
    ).toString();
    return { entries, totalCount, totalAmount };
  }

  private async buildUserEntries(
    tx: Prisma.TransactionClient,
    from: string | null,
    to: string | null,
    role: UserRole | undefined,
  ): Promise<{
    entries: { status: string; count: number; totalAmount: string }[];
    totalCount: number;
    totalAmount: string;
  }> {
    const users = await tx.user.findMany({
      where: {
        role: role ? { equals: role } : undefined,
        createdAt: this.dateRangeWhere(from, to),
      },
      orderBy: { createdAt: 'desc' },
    });
    const byRole = new Map<string, { count: number; total: bigint }>();
    for (const user of users) {
      const existing = byRole.get(user.role) ?? { count: 0, total: 0n };
      byRole.set(user.role, {
        count: existing.count + 1,
        total: existing.total + user.balance,
      });
    }
    const entries = [...byRole.entries()].map(([roleKey, value]) => ({
      status: roleKey,
      count: value.count,
      totalAmount: value.total.toString(),
    }));
    const totalCount = users.length;
    const totalAmount = users.reduce(
      (sum, user) => sum + user.balance,
      0n,
    ).toString();
    return { entries, totalCount, totalAmount };
  }

  private async buildBalanceEntries(
    tx: Prisma.TransactionClient,
    role: UserRole | undefined,
  ): Promise<{
    entries: { status: string; count: number; totalAmount: string }[];
    totalCount: number;
    totalAmount: string;
  }> {
    // balance scope: aggregate balances by role
    const users = await tx.user.findMany({
      where: {
        role: role ? { equals: role } : undefined,
      },
      orderBy: { role: 'asc' },
    });
    const byRole = new Map<string, { count: number; total: bigint }>();
    for (const user of users) {
      const existing = byRole.get(user.role) ?? { count: 0, total: 0n };
      byRole.set(user.role, {
        count: existing.count + 1,
        total: existing.total + user.balance,
      });
    }
    const entries = [...byRole.entries()].map(([roleKey, value]) => ({
      status: roleKey,
      count: value.count,
      totalAmount: value.total.toString(),
    }));
    const totalCount = users.length;
    const totalAmount = users.reduce(
      (sum, user) => sum + user.balance,
      0n,
    ).toString();
    return { entries, totalCount, totalAmount };
  }

  private dateRangeWhere(from: string | null, to: string | null): object {
    const where: Record<string, unknown> = {};
    if (from) {
      where.gte = new Date(from);
    }
    if (to) {
      where.lte = new Date(to);
    }
    return where;
  }
}
