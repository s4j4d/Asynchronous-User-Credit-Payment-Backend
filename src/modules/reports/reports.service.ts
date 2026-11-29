import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../common/db/prisma.service.js';
import type { AdminReportQueryDto, ReportScope } from './dto/admin-report.dto.js';
import type { AdminReportResponseDto } from './dto/admin-report.dto.js';

@Injectable()
export class ReportsService {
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

    if (scope === 'payment') {
      const rows = await this.prisma.paymentRequest.findMany({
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
      entries = [...byStatus.entries()].map(([status, value]) => ({
        status,
        count: value.count,
        totalAmount: value.total.toString(),
      }));
      totalCount = rows.length;
      totalAmount = rows.reduce((sum, row) => sum + row.amount, 0n).toString();
    } else if (scope === 'user') {
      const users = await this.prisma.user.findMany({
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
      entries = [...byRole.entries()].map(([roleKey, value]) => ({
        status: roleKey,
        count: value.count,
        totalAmount: value.total.toString(),
      }));
      totalCount = users.length;
      totalAmount = users.reduce((sum, u) => sum + u.balance, 0n).toString();
    } else {
      // balance scope: aggregate balances by role
      const users = await this.prisma.user.findMany({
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
      entries = [...byRole.entries()].map(([roleKey, value]) => ({
        status: roleKey,
        count: value.count,
        totalAmount: value.total.toString(),
      }));
      totalCount = users.length;
      totalAmount = users.reduce((sum, u) => sum + u.balance, 0n).toString();
    }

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
