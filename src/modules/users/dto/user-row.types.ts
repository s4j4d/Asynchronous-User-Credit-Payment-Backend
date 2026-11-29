export type UserRow = {
  id: string;
  email: string;
  role: import('@prisma/client').UserRole;
  balance: bigint;
  createdAt: Date;
  updatedAt: Date;
};
