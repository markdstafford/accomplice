import { expect, test } from 'vitest';
import { packReplayState, unpackReplayState } from './replay-state.js';

test('a versioned checkpoint splits large cohorts and proofs without changing historical identity', () => {
  const witness = {
    materialRef: 'work-item:example',
    observedVersion: 2,
    accessEpoch: 1,
  };
  const members = Array.from({ length: 1_500 }, (_, index) => 'm-' + index);
  const checkpoint: Parameters<typeof packReplayState>[0] = {
    viewer: 'U1',
    position: 7,
    rows: [
      {
        id: 'local-address',
        born: 1,
        members,
        mergeOrigins: { 'm-2': 'operation-2' },
      },
    ],
    basis: {
      messages: [],
      proofs: [],
      neighborhoods: [],
      access: [
        ['place-1', true],
        ['place-2', false],
      ],
      proofRefs: [witness.materialRef],
      edges: [
        {
          id: 'edge-z',
          left: members,
          right: ['other'],
          proof: [[], [witness]],
        },
        { id: 'edge-a', left: [], right: [], proof: [] },
      ],
      modelCuts: [
        { id: 'model-cut', cohort: ['m-1', 'm-2'], proof: [[witness]] },
      ],
    },
  };
  const parts = [...packReplayState(checkpoint)].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key),
  );
  expect(
    parts.filter(
      ({ kind, value }) =>
        kind === 'rows' &&
        value.path[1] === 'members' &&
        value.path.length === 3,
    ),
  ).toHaveLength(1_500);
  expect(
    parts.filter(({ proof }) => proof === witness.materialRef),
  ).toHaveLength(3);
  expect(new Set(parts.map(({ kind, key }) => kind + ':' + key)).size).toBe(
    parts.length,
  );
  expect(
    unpackReplayState(checkpoint.viewer, checkpoint.position, parts),
  ).toEqual(checkpoint);
});
