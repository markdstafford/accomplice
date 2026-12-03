import { conversationIntroductionPosition } from '@accomplice/conversations';
import type { ReadDatabase } from '@accomplice/store';
import type { Choice } from './coverage.js';

export interface Introduction {
  kind: 'message' | 'activity';
  id: string;
  firstArrival: number;
  restored: boolean;
}
export function arrivedAfterChoice(
  ask: Introduction,
  choice: Pick<Choice, 'occurredAt' | 'historyPosition'>,
  position: number | undefined,
) {
  // Compare the original intake, not the latest edit or the admission time.
  return (
    !ask.restored &&
    ask.firstArrival >= choice.occurredAt &&
    position !== undefined &&
    position > choice.historyPosition
  );
}

/** The ledger passed here is already admitted and directed to this viewer.
 * A message must belong to the choice itself, not merely to the winning row. */
export function newAskIds(
  db: ReadDatabase,
  introductions: ReadonlyMap<string, Introduction>,
  choice: Choice,
  coverage: ReadonlySet<string>,
) {
  return new Set(
    [...introductions].flatMap(([askId, intro]) =>
      intro.kind === 'message' &&
      coverage.has(intro.id) &&
      arrivedAfterChoice(
        intro,
        choice,
        conversationIntroductionPosition(db, intro.id),
      )
        ? [askId]
        : [],
    ),
  );
}
