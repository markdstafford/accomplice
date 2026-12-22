import { sql } from 'drizzle-orm';
import type { ReadDatabase } from '@accomplice/store';
import { propertyKey } from './definitions.js';
import { gateOpen } from './evidence.js';

/** Set-based read for a registered personal user-authored, noncorrectable text
 * slot. Authored slots depend on access, not on support's content version. */
export function readPersonalUserText(
  db: ReadDatabase,
  kind: string,
  name: string,
  inputs: readonly { id: string; visibility: string }[],
): ReadonlyMap<string, string> {
  if (!inputs.length) return new Map();
  const keys = sql.join(
    inputs.map(
      ({ id, visibility }) =>
        sql`(${id}, ${propertyKey({ itemKind: kind, itemId: id }, name)}, ${visibility})`,
    ),
    sql`,`,
  );
  const now = Date.now();
  const mono = Number(process.hrtime.bigint() / 1_000_000n);
  const rows = db.all<{
    id: string;
    value: string;
    held: number | null;
    validFrom: number | null;
    monotonicFrom: number | null;
    validUntil: number | null;
    support: number;
  }>(sql`
    WITH keys(id, property, visibility) AS (VALUES ${keys})
    SELECT keys.id, json_extract(value.value_json, '$') AS value,
      gate.held, gate.valid_from_ms AS validFrom,
      gate.monotonic_from_ms AS monotonicFrom, gate.valid_until_ms AS validUntil,
      (SELECT COUNT(*) FROM supporting_material AS edge
        LEFT JOIN material_state AS material ON material.material_ref = edge.material_ref
        LEFT JOIN material_state AS parent ON parent.material_ref = material.visibility_ref
        WHERE edge.scope = 'personal' AND edge.property_ref = keys.property
          AND edge.slot = 'base' AND edge.value_version = value.value_version
          AND edge.role <> 'withdrawn-hint'
          AND (
            (material.accessible = 1 AND material.deleted = 0 AND material.current_version IS NOT NULL
              AND (material.visibility_ref IS NULL OR (parent.accessible = 1 AND parent.deleted = 0))
              AND NOT EXISTS (
                SELECT 1 FROM material_source_gate AS blocked
                WHERE blocked.source_id = material.source_id AND (
                  blocked.held <> 0 OR
                  (blocked.valid_from_ms IS NOT NULL AND blocked.monotonic_from_ms IS NOT NULL
                    AND blocked.valid_until_ms IS NOT NULL AND (
                      ${now} NOT BETWEEN blocked.valid_from_ms AND blocked.valid_until_ms OR
                      ${mono} - blocked.monotonic_from_ms
                        NOT BETWEEN 0 AND blocked.valid_until_ms - blocked.valid_from_ms OR
                      abs(${now} - blocked.valid_from_ms -
                        (${mono} - blocked.monotonic_from_ms)) > 1000
                    ))
                )
              )
            ) OR (material.material_ref IS NULL AND edge.material_ref GLOB 'property:*'
              AND edge.observed_version = 0 AND edge.access_epoch = 0)
          )
      ) AS support
    FROM keys
    JOIN property_values_personal AS value
      ON value.item_kind = ${kind} AND value.item_id = keys.id AND value.property_name = ${name}
    JOIN material_state AS clock
      ON clock.material_ref = keys.property AND clock.current_version = value.value_version
    JOIN property_provenance AS provenance
      ON provenance.scope = 'personal' AND provenance.property_ref = keys.property
      AND provenance.slot = 'base' AND provenance.value_version = value.value_version
    JOIN material_state AS visibility ON visibility.material_ref = keys.visibility
    LEFT JOIN material_state AS parent ON parent.material_ref = visibility.visibility_ref
    LEFT JOIN material_source_gate AS gate ON gate.source_id = visibility.source_id
    WHERE value.state = 'set' AND value.user_set_at IS NULL AND json_type(value.value_json) = 'text'
      AND visibility.accessible = 1 AND visibility.deleted = 0 AND visibility.current_version IS NOT NULL
      AND (visibility.visibility_ref IS NULL OR (parent.accessible = 1 AND parent.deleted = 0))
      AND provenance.details IS NOT NULL AND provenance.support_count = support
      AND provenance.support_count = (
        SELECT COUNT(*) FROM supporting_material
        WHERE scope = 'personal' AND property_ref = keys.property
          AND slot = 'base' AND value_version = value.value_version
      )
      AND EXISTS (
        SELECT 1 FROM supporting_material AS direct
        WHERE direct.scope = 'personal' AND direct.property_ref = keys.property AND direct.slot = 'base'
          AND direct.value_version = value.value_version AND direct.role = 'direct' AND direct.material_ref = keys.visibility
      )
  `);
  return new Map(
    rows
      .filter(
        ({ held, validFrom, monotonicFrom, validUntil }) =>
          held === null ||
          gateOpen(
            { held: !!held, validFrom, monotonicFrom, validUntil },
            now,
            mono,
          ),
      )
      .map(({ id, value }) => [id, value]),
  );
}
