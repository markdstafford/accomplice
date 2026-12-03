import { z } from 'zod';

export const decisionsSchema = z.strictObject({
  decisions: z.array(
    z.strictObject({
      ruleId: z.string().min(1),
      askId: z.string().min(1).nullable(),
      matched: z.boolean(),
      messageIds: z.array(z.string().min(1)),
    }),
  ),
});
export type Decisions = z.infer<typeof decisionsSchema>;
