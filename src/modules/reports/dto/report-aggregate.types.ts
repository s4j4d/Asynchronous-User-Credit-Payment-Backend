export type ReportAggregateResult = {
  entries: { status: string; count: number; totalAmount: string }[];
  totalCount: number;
  totalAmount: string;
};
