import type { PerUserUsage } from './per-user-usage.types.ts';

export type ReportAggregateResult = {
  entries: { status: string; count: number; totalAmount: string }[];
  totalCount: number;
  totalAmount: string;
  perUserUsage?: PerUserUsage[];
  detail?: {
    userId: string;
    email: string;
    currentBalance: string;
    transactions: {
      id: string; type: string; amount: string; balanceAfter: string;
      reference: string | null; description: string | null; createdAt: Date;
    }[];
    totalCount: number;
    page: number;
    limit: number;
    totalPages: number;
  };
};
