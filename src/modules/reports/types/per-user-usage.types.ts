export type PerUserUsage = {
  userId: string;
  credited: string;
  debited: string;
  currentBalance: string;
  percentUsed: number;
  successCount: number;
  failureCount: number;
};
