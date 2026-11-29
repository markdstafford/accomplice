import { z } from 'zod';
import { itemRef } from './live.js';
import { identifier } from './service.js';

export const scratchParams = z.strictObject({ id: identifier });
export const scratchTitle = z.strictObject({
  title: z.string().min(1).max(200),
});
export const scratchRank = z.strictObject({ rank: z.int() });
export const scratchFields = scratchTitle.extend(scratchRank.shape);
export const scratchCreate = scratchFields.extend(scratchParams.shape);
export const scratchResult = z.object({
  itemRef: itemRef.extend({ kind: z.literal('scratch') }),
});
