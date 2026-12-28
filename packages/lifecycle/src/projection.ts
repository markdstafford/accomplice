import {
  propertyKey,
  type Properties,
  type PropertyValue,
} from '@accomplice/properties';
import type { ReadDatabase } from '@accomplice/store';
import { binding, item, names } from './context.js';
import type { Recovery } from './fidelity/recovery.js';
import { evidenceSchema } from './status.js';

const pending = { state: 'pending', stale: false } as const;

export function projectLifecycle(
  db: ReadDatabase,
  properties: Properties,
  recovery: Recovery,
  address: string,
): Record<string, unknown> {
  const ref = item(address);
  const read = (name: string) => properties.readValue(db, ref, name);
  const evidence = read(names.evidence);
  const status = read(names.status);
  const live = binding(db);
  const fidelity = read(names.fidelity);
  const statusSupported =
    status.state === 'set' &&
    evidence.state === 'set' &&
    status.provenance?.support.some(
      (edge) =>
        edge.materialRef === propertyKey(ref, names.evidence) &&
        edge.observedVersion === evidence.provenance?.valueVersion,
    );
  const missing =
    fidelity.state === 'set' && fidelity.value === 'partial' && live
      ? recovery.inventory(db, live, address)
      : undefined;
  return {
    [names.status]:
      statusSupported && evidence.state === 'set'
        ? {
            ...slot(status),
            explanation: (() => {
              const { verdict, witnesses } = evidenceSchema.parse(
                evidence.value,
              );
              return {
                verdict,
                witnesses,
                evidenceVersion: evidence.provenance!.valueVersion,
              };
            })(),
          }
        : pending,
    [names.date]: slot(read(names.date)),
    [names.state]: statusSupported ? slot(read(names.state)) : pending,
    [names.fidelity]: missing
      ? missing.length
        ? {
            ...slot(fidelity),
            missingOriginals: missing.map(({ id, reason }) => ({
              id,
              reason,
            })),
          }
        : pending
      : slot(fidelity),
  };
}

function slot(value: PropertyValue) {
  if (
    value.state === 'pending' ||
    !value.provenance ||
    !('ruleId' in value.provenance.details)
  )
    return pending;
  const { ruleId, ruleVersion } = value.provenance.details;
  return {
    state: value.state,
    stale: value.stale,
    ...(value.state === 'set' && { value: value.value }),
    provenance: {
      origin: 'rule',
      ruleId,
      ruleVersion,
      computedAt: value.provenance.computedAt,
      valueVersion: value.provenance.valueVersion,
    },
  };
}
