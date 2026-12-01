import type { Properties, PropertyValue } from '@accomplice/properties';
import type { DatabaseTransaction } from '@accomplice/store';
import { rowItemId } from '../visibility/properties.js';
import { generatedNames, shortTask, summaryTask } from './definitions.js';

const pending = { state: 'pending', stale: false } as const;
const publicSupport = {
  'source-message': 'message',
  'source-place': 'place',
  'participant-view': 'participant',
  'source-evidence': 'evidence',
} as const;

function slot(value: PropertyValue) {
  if (
    value.state === 'pending' ||
    value.provenance?.origin !== 'model' ||
    value.provenance.computedAt === null ||
    !('messagesRead' in value.provenance.details)
  )
    return pending;
  const { details, computedAt, support } = value.provenance;
  const provenance = {
    origin: 'model' as const,
    ...details,
    computedAt,
    support: support.flatMap(({ materialRef, observedVersion }) => {
      const split = materialRef.indexOf(':');
      const kind = materialRef.slice(0, split);
      if (!Object.hasOwn(publicSupport, kind)) return [];
      return [
        {
          kind: publicSupport[kind as keyof typeof publicSupport],
          id: materialRef.slice(split + 1),
          version: observedVersion,
        },
      ];
    }),
  };
  return value.state === 'set'
    ? { state: value.state, stale: value.stale, value: value.value, provenance }
    : { state: value.state, stale: value.stale, provenance };
}

export function generatedProjection(
  tx: DatabaseTransaction,
  properties: Properties,
  address: string,
) {
  const item = { itemKind: 'conversation', itemId: rowItemId(address) };
  const names = [
    ...generatedNames[shortTask],
    ...generatedNames[summaryTask],
  ] as const;
  return Object.fromEntries(
    names.map((name) => [name, slot(properties.readValue(tx, item, name))]),
  );
}
