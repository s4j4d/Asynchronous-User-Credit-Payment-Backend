import {
  Injectable,
  Inject,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, UserRole, TransactionType, PaymentEventType } from '@prisma/client';
import { PrismaService } from '../../common/db/prisma.service.ts';
import type { AdminReportQueryDto } from './dto/admin-report-query.dto.ts';
import type { AdminReportResponseDto } from './dto/admin-report-response.dto.ts';
import type { PerUserUsage } from './types/per-user-usage.types.ts';
import type { ReportAggregateResult } from './types/report-aggregate.types.ts';
import type { ReportScope } from './types/report-scope.ts';
import type { UserDetail } from './types/user-detail.types.ts';

@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async adminReport(
    query: AdminReportQueryDto,
  ): Promise<AdminReportResponseDto> {
    const scope: ReportScope = query.scope ?? 'payment';

    const from = query.from ?? null;
    const to = query.to ?? null;
    const role = query.role ?? null;
    const period = query.period ?? null;

    let entries: { status: string; count: number; totalAmount: string }[];
    let totalCount = 0;
    let totalAmount = '0';

    let perUserUsage: PerUserUsage[] | undefined;
    let userDetail: UserDetail | undefined;

    const result = await this.prisma.$transaction(
      async (tx) => {
        if (scope === 'payment') {
          return this.buildPaymentEntries(tx, from, to);
        }
        if (scope === 'user') {
          return this.buildUserEntries(tx, from, to, role as UserRole);
        }
        if (scope === 'credit') {
          return this.buildCreditEntries(tx, period, from, to);
        }
        if (scope === 'debit') {
          return this.buildDebitEntries(tx, period, from, to);
        }
        if (scope === 'perUser') {
          const usage = await this.buildPerUserUsage(tx, role as UserRole | undefined);
          perUserUsage = usage.perUserUsage;
          return usage as ReportAggregateResult;
        }
        if (scope === 'userDetail') {
          if (!query.userId) {
            throw new Error('userId is required for userDetail scope');
          }
          const detail = await this.buildUserDetail(tx, query.userId, query.page ?? 1, query.limit ?? 50);
          userDetail = detail.detail;
          return {
            entries: detail.entries,
            totalCount: detail.totalCount,
            totalAmount: detail.totalAmount,
          } as ReportAggregateResult;
        }
        return this.buildBalanceEntries(tx, role as UserRole);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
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
      period,
      generatedAt: new Date().toISOString(),
      entries,
      totalCount,
      totalAmount,
      perUserUsage,
      userDetail,
    };
  }

  private async buildPaymentEntries(
    tx: Prisma.TransactionClient,
    from: string | null,
    to: string | null,
  ): Promise<ReportAggregateResult> {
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
  ): Promise<ReportAggregateResult> {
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

  private async buildCreditEntries(
    tx: Prisma.TransactionClient,
    period: string | null,
    from: string | null,
    to: string | null,
  ): Promise<ReportAggregateResult> {
    const rows = await this.dateTruncAggregation(
      tx,
      'transactions',
      'type = $1 AND payment_request_id IS NOT NULL',
      [TransactionType.CREDIT],
      period,
      from,
      to,
    );
    return this.buildAggregationResult(rows);
  }

  private async buildDebitEntries(
    tx: Prisma.TransactionClient,
    period: string | null,
    from: string | null,
    to: string | null,
  ): Promise<ReportAggregateResult> {
    const rows = await this.dateTruncAggregation(
      tx,
      'transactions',
      'type = $1 AND payment_request_id IS NOT NULL',
      [TransactionType.DEBIT],
      period,
      from,
      to,
    );
    return this.buildAggregationResult(rows);
  }

  private async dateTruncAggregation(
    tx: Prisma.TransactionClient,
    table: string,
    where: string,
    params: unknown[],
    period: string | null,
    from: string | null,
    to: string | null,
  ): Promise<Array<{ period: string | null; count: number; totalAmount: string }>> {
    const periodSelect = period
      ? `date_trunc($2, "created_at" AT TIME ZONE 'UTC')::text AS period`
      : `NULL AS period`;
    const whereClauses = [where];
    const queryParams: unknown[] = [...params];
    let paramIndex = params.length + 1;
    if (period) {
      queryParams.push(period);
      paramIndex++;
    }
    if (from) {
      whereClauses.push(`"created_at" >= $${paramIndex}`);
      queryParams.push(new Date(from));
      paramIndex++;
    }
    if (to) {
      whereClauses.push(`"created_at" <= $${paramIndex}`);
      queryParams.push(new Date(to));
      paramIndex++;
    }
    const sql = `
      SELECT ${periodSelect},
             COUNT(*) AS count,
             SUM("amount")::text AS total_amount
      FROM "${table}"
      WHERE ${whereClauses.join(' AND ')}
      GROUP BY period
      ORDER BY period
    `;
    const rows = (await tx.$queryRawUnsafe(sql, ...queryParams)) as Array<{
      period: string | null;
      count: string;
      total_amount: string;
    }>;
    return rows.map((row: { period: string | null; count: string; total_amount: string }) => ({
      period: row.period ?? null,
      count: Number(row.count),
      totalAmount: row.total_amount ?? '0',
    }));
  }

  private buildAggregationResult(
    rows: Array<{ period: string | null; count: number; totalAmount: string }>,
  ): ReportAggregateResult {
    const entries = rows.map((row) => ({
      status: row.period ?? 'all',
      count: row.count,
      totalAmount: row.totalAmount,
    }));
    const totalCount = rows.reduce((sum, row) => sum + row.count, 0);
    const totalAmount = rows.reduce(
      (sum, row) => sum + BigInt(row.totalAmount),
      0n,
    ).toString();
    return { entries, totalCount, totalAmount };
  }

  private async buildBalanceEntries(
    tx: Prisma.TransactionClient,
    role: UserRole | undefined,
  ): Promise<ReportAggregateResult> {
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

  private async buildPerUserUsage(
    tx: Prisma.TransactionClient,
    role: UserRole | undefined,
  ): Promise<ReportAggregateResult> {
    const users = await tx.user.findMany({
      where: {
        role: role ? { equals: role } : undefined,
      },
      orderBy: { createdAt: 'desc' },
    });
    const entries: PerUserUsage[] = [];
    let totalAmount = 0n;

    for (const user of users) {
      const [creditSum, debitSum, successCount, failureCount] =
        await Promise.all([
          tx.transaction.aggregate({
            where: {
              userId: user.id,
              type: TransactionType.CREDIT,
            },
            _sum: { amount: true },
            _count: true,
          }),
          tx.transaction.aggregate({
            where: {
              userId: user.id,
              type: TransactionType.DEBIT,
            },
            _sum: { amount: true },
            _count: true,
          }),
          tx.paymentEvent.count({
            where: {
              userId: user.id,
              type: PaymentEventType.SUCCEEDED,
            },
          }),
          tx.paymentEvent.count({
            where: {
              userId: user.id,
              type: PaymentEventType.FAILED,
            },
          }),
        ]);

      const credited = (creditSum._sum?.amount ?? 0n).toString();
      const debited = (debitSum._sum?.amount ?? 0n).toString();
      const currentBalance = user.balance.toString();
      const percentUsed =
        user.balance > 0n
          ? Number((BigInt(debited) * 100n) / user.balance)
          : 0;

      entries.push({
        userId: user.id,
        credited,
        debited,
        currentBalance,
        percentUsed,
        successCount,
        failureCount,
      });

      totalAmount += user.balance;
    }

    const totalCount = entries.length;
    return {
      entries: entries.map((e) => ({
        status: e.userId,
        count: 1,
        totalAmount: e.currentBalance,
      })),
      totalCount,
      totalAmount: totalAmount.toString(),
      perUserUsage: entries,
    };
  }

  private async buildUserDetail(
    tx: Prisma.TransactionClient,
    userId: string,
    page: number,
    limit: number,
  ): Promise<ReportAggregateResult> {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, balance: true },
    });
    if (!user) {
      throw new Error(`User not found: ${userId}`);
    }

    const skip = (page - 1) * limit;

    const [transactions, totalCount] = await Promise.all([
      tx.transaction.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
        select: {
          id: true,
          type: true,
          amount: true,
          balanceAfter: true,
          reference: true,
          description: true,
          createdAt: true,
        },
      }),
      tx.transaction.count({ where: { userId } }),
    ]);

    const totalPages = Math.ceil(totalCount / limit);
    const detail: UserDetail = {
      userId: user.id,
      email: user.email,
      currentBalance: user.balance.toString(),
      transactions: transactions.map((t: {
        id: string; type: string; amount: bigint; balanceAfter: bigint;
        reference: string | null; description: string | null; createdAt: Date;
      }) => ({
        id: t.id,
        type: t.type,
        amount: t.amount.toString(),
        balanceAfter: t.balanceAfter.toString(),
        reference: t.reference ?? null,
        description: t.description ?? null,
        createdAt: t.createdAt,
      })),
      totalCount,
      page,
      limit,
      totalPages,
    };

    return {
      entries: [
        {
          status: 'user_detail',
          count: 1,
          totalAmount: user.balance.toString(),
        },
      ],
      totalCount: 1,
      totalAmount: user.balance.toString(),
      detail,
    } as unknown as ReportAggregateResult;
  }
}
