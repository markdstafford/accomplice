import { z } from 'zod';

export const plainDisplayText = (limit: number) =>
  z
    .string()
    .max(limit)
    .refine((value) => !!value.trim() && !/[\p{Cc}]/u.test(value));
export const displayName = plainDisplayText(2048);
