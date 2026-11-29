export type UserDetailTransaction = {
  id: string;
  type: string;
  amount: string;
  balanceAfter: string;
  reference: string | null;
  description: string | null;
  createdAt: Date;
};

export type UserDetail = {
  userId: string;
  email: string;
  currentBalance: string;
  transactions: UserDetailTransaction[];
  totalCount: number;
  page: number;
  limit: number;
  totalPages: number;
};
