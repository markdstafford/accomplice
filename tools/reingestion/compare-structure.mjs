// Synthetic AI-off rehearsal only. Group local IDs inside each database, but
// serialize only stable source keys and the order of each structural cohort.
export function structure(db) {
  const messages = db
    .prepare(
      `
    SELECT m.id, m.source_id, s.kind AS connector, slack.workspace_id AS workspace,
      m.place_id AS place, m.identifier, m.parent_id AS parent, m.timestamp,
      c.conversation_id AS conversation, c.unit_id AS unit, c.part, u.kind, u.structural_key AS unit_key, u.start, u.end
    FROM source_messages m
    JOIN sources s ON s.id = m.source_id
    LEFT JOIN slack_connections slack ON slack.source_id = m.source_id
    LEFT JOIN conversation_membership c ON c.message_id = m.id
    LEFT JOIN conversation_units u ON u.id = c.unit_id
    ORDER BY CAST(m.timestamp AS INTEGER),
      rtrim(substr(m.timestamp, instr(m.timestamp, '.') + 1), '0'),
      connector, workspace, m.place_id, m.identifier
  `,
    )
    .all();
  const key = ({ connector, workspace, place, identifier }) =>
    JSON.stringify([connector, workspace, place, identifier]);
  const native = new Set();
  const partitions = new Map();
  for (const row of messages) {
    const id = key(row);
    if (native.has(id)) throw new Error('Duplicate native message: ' + id);
    native.add(id);
    if (!row.conversation || !row.unit || !row.kind)
      throw new Error('Missing placement: ' + id);
    if (!partitions.has(row.conversation))
      partitions.set(row.conversation, new Map());
    const units = partitions.get(row.conversation);
    if (!units.has(row.unit))
      units.set(row.unit, {
        boundary: [row.kind, row.unit_key, row.start, row.end],
        parts: new Map(),
      });
    const { parts } = units.get(row.unit);
    if (!parts.has(row.part)) parts.set(row.part, []);
    parts.get(row.part).push([id, row.parent]);
  }
  return [...partitions.values()].map((units) =>
    [...units.values()].map(({ boundary, parts }) => [
      boundary,
      [...parts.values()],
    ]),
  );
}

export function firstDifference(before, after) {
  function compare(a, b, path) {
    if (a === b) return;
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const changed = compare(a[i], b[i], [...path, i]);
        if (changed) return changed;
      }
      return;
    }
    return { partition: path[0], path, before: a ?? null, after: b ?? null };
  }
  return compare(before, after, []);
}
