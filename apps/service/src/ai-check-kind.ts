import { checkSteps, type Recipe } from '@accomplice/ai';
import type { AiCheckKind } from '@accomplice/contract';

/** Work without a language step is local Search. */
export const aiCheckKind = (recipe?: Recipe): AiCheckKind =>
  recipe ? checkSteps[recipe].check : 'search';
