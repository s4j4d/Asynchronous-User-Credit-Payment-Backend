import { z } from 'zod';

export const ReportScopeSchema = z.enum(['payment', 'user', 'balance']);

export type ReportScope = z.infer<typeof ReportScopeSchema>;
