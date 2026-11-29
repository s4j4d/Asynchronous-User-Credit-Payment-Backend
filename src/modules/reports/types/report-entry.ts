import { z } from 'zod';

export const ReportEntrySchema = z.object({
  status: z.string(),
  count: z.number().int().nonnegative(),
  totalAmount: z.string(),
});

export type ReportEntry = z.infer<typeof ReportEntrySchema>;
