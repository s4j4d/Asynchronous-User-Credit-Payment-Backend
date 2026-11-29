import { z } from 'zod';

export const ReportScopeSchema = z.enum([
  'payment',
  'user',
  'balance',
  'credit',
  'debit',
  'perUser',
  'userDetail',
]);

export type ReportScope = z.infer<typeof ReportScopeSchema>;
