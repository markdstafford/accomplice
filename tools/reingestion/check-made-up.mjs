// Rehearsal only: checks the import against the made-up workspace.
//   node tools/reingestion/check-made-up.mjs <rehearsal profile> [<second rehearsal profile>]
// With two profiles it also proves that both imports gave the same clean messages.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { madeUpWorkspace } from './made-up-slack.mjs';
import { rehearsalOf } from './service.mjs';
import { firstDifference, structure } from './compare-structure.mjs';

const profiles = process.argv.slice(2);
if (!profiles.length || profiles.length > 2 || !profiles.every(rehearsalOf)) {
  console.error(
    'Usage: node tools/reingestion/check-made-up.mjs <rehearsal profile> [<second rehearsal profile>]',
  );
  process.exit(1);
}
let failed = 0;
const check = (label, ok, detail) => {
  if (!ok) failed++;
  console.log(
    (ok ? 'ok    ' : 'WRONG ') +
      label +
      (ok || detail === undefined ? '' : ': ' + JSON.stringify(detail)),
  );
};

// Local ids are new in every profile, so write each reference as what it points to.
function read(profile) {
  const db = new DatabaseSync(join(profile, 'accomplice.sqlite'), {
    readOnly: true,
    timeout: 5000,
  });
  const names = new Map();
  for (const [collection, table] of [
    ['accounts', 'source_accounts'],
    ['places', 'source_places'],
  ])
    for (const row of db.prepare(`SELECT id, identifier FROM ${table}`).all())
      names.set(
        `accomplice://${collection}/${row.id}`,
        `<${collection}:${row.identifier}>`,
      );
  for (const row of db.prepare('SELECT id, shortcode FROM source_emoji').all())
    names.set('accomplice://emoji/' + row.id, `<emoji:${row.shortcode}>`);
  let unknown = 0;
  const rows = db
    .prepare(
      `SELECT m.place_id AS place, m.identifier, m.parent_id AS parent, m.deleted, m.text, b.markdown
    FROM source_messages m LEFT JOIN source_message_bodies b ON b.message_id=m.id ORDER BY m.place_id, m.source_time_ms DESC, m.identifier`,
    )
    .all();
  for (const row of rows)
    row.clean = row.markdown
      ?.replace(
        /accomplice:\/\/[a-z]+\/[A-Za-z0-9_-]+/g,
        (address) => names.get(address) ?? (unknown++, '<unknown>'),
      )
      .trim();
  const placement = profiles.length === 2 ? structure(db) : [];
  db.close();
  return { rows, unknown, placement };
}

const results = profiles.map(read);
const [{ rows, unknown }] = results;
const launch = rows.filter(({ place }) => place === 'CLAUNCH');
const [first, plain, edited, deleted, file, bot] = launch;
check(
  'a mention, a channel and a custom emoji became references',
  ['<accounts:UROBIN>', '<places:GPLANNING>', '<emoji:shipit>'].every((part) =>
    first?.clean?.includes(part),
  ),
  first?.clean,
);
check(
  'a standard emoji became its character',
  first?.clean?.includes('🎉'),
  first?.clean,
);
check(
  'plain text kept its shortcode (known limit)',
  plain?.clean === 'Plain text only :shipit:',
  plain?.clean,
);
check(
  'the edited message kept its bold text and link',
  edited?.clean === 'Edited **plan** [here](https://example.test/plan)',
  edited?.clean,
);
check(
  'the deleted message has no text in either form',
  deleted?.deleted === 1 && deleted.text === null && deleted.markdown === null,
  deleted,
);
check(
  'a file with no text is present',
  file?.markdown?.includes('launch-notes.pdf'),
  file?.clean,
);
check(
  'a bot message kept its formatting',
  bot?.clean === 'Build **passed**',
  bot?.clean,
);
const thread = rows.filter(({ parent }) => parent?.startsWith('GPLANNING/'));
check(
  'both thread replies joined their thread',
  thread.length === 2,
  thread.length,
);
check(
  'an unknown person is still a reference',
  rows.some(
    ({ place, clean }) =>
      place === 'DJUNO' && clean?.includes('<accounts:UNOBODY>'),
  ),
);
check('every reference points at a saved record', unknown === 0, unknown);
profiles.forEach((profile, n) => {
  const { messages, threads } = madeUpWorkspace(rehearsalOf(profile));
  // A thread's first message is in both lists.
  const sent = [
    ...new Set(
      [...messages, ...threads].flatMap(([key, list]) =>
        list.map(({ ts }) => key.split('/')[0] + '/' + ts),
      ),
    ),
  ].sort();
  const kept = results[n].rows.map(({ identifier }) => identifier).sort();
  check(
    `all ${sent.length} made-up messages arrived once${n ? ' (second profile)' : ''}`,
    JSON.stringify(kept) === JSON.stringify(sent),
    kept.length,
  );
});

if (results[1]) {
  const moved = firstDifference(results[0].placement, results[1].placement);
  check(
    'AI-off partitions, ordered units/parts and native parents match',
    !moved,
    moved,
  );
  const digest = ({ rows }) =>
    createHash('sha256')
      .update(
        JSON.stringify(
          rows.map(({ place, deleted, clean }) => [
            place,
            deleted,
            clean ?? null,
          ]),
        ),
      )
      .digest('hex');
  check(
    'both profiles hold the same clean messages',
    digest(results[0]) === digest(results[1]),
  );
}
console.log(
  failed ? `\nFAIL: ${failed} wrong.` : '\nPASS: the made-up import is right.',
);
process.exitCode = failed ? 1 : 0;
