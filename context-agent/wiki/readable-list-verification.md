# Readable list wording (#153): verification

Name writes still discover and publish field IDs in the same transaction. Up to
32 changed account and place keys, one SQL read filters candidates by first
eligible normalized prefix, changed DM member places, and configured row
property kinds. Exact reference, lead, access, and displayed-wording checks
still decide publication. Larger commits use the full candidate pass. The
owner approved optional `soft: true` on the existing preview invalidation notice;
a hard notice still wins. See [direct label publication](../decisions/direct-label-publication.md).

## Matched writer fixture

Ran the opt-in `ACCOMPLICE_MEASURE_LABELS=1` case in
`apps/service/src/view-writer.test.ts` with Node 26.13.1 on the same Mac. Each run
seeded 1,000 and 1,500 invented, admitted conversations. The fixture writes three
directory-shaped commits (200, 200, 49), then 300 separate profile commits for
previously unnamed accounts referenced by first messages. It offers Sources
message saves at a deterministic writer-queue boundary. These saves park
downstream formation to hold the admitted corpus fixed.

Each cell reads **pre-feature baseline** (`16a7a96`, run with
`ACCOMPLICE_LABEL_BASELINE=1`) **→ full search** (`d86200b`) **→ narrowed search**
(current code).

| Measurement | 1,000 conversations | 1,500 conversations |
| --- | ---: | ---: |
| Directory phase wall time | 0.84 → 7.79 → 2.45 s | 2.03 → 1.32 → 1.81 s |
| Directory holds, total / longest | 0.83 / 0.37 → 7.77 / 5.46 → 2.44 / 1.12 s | 2.02 / 1.11 → 1.32 / 0.66 → 1.79 / 0.82 s |
| Directory discovery inside holds | 0 → 469 → 268 ms | 0 → 167 → 292 ms |
| Directory offered save, longest wait / completion | 372 / 376 → 5,461 / 5,468 → 1,122 / 1,126 ms | 1,114 / 1,119 → 661 / 663 → 821 / 824 ms |
| Single-profile phase wall time | 0.87 → 9.71 → 4.13 s | 0.65 → 14.46 → 2.83 s |
| Single-profile holds, total / longest | 848 / 16 → 9,653 / 204 → 4,060 / 99 ms | 629 / 6 → 14,424 / 133 → 2,788 / 30 ms |
| Single-profile discovery inside holds | 0 → 7,346 → 1,587 ms | 0 → 12,141 → 1,403 ms |
| Single-profile offered save, longest wait / completion | 7 / 13 → 150 / 158 → 39 / 61 ms | 6 / 12 → 57 / 62 → 14 / 19 ms |
| In-process All preparation and encoding | 122 → 2,853 → 339 ms | 771 → 371 → 619 ms |
| Single-account rename | 3.8 → 344.0 → 11.3 ms | 12.3 → 26.8 → 8.0 ms |
| Single-channel rename | 3.4 → 106.6 → 12.0 ms | 6.1 → 21.6 → 7.8 ms |
| Standalone Sources message save | 1.9 → 5.0 → 4.1 ms | 3.9 → 1.9 → 2.2 ms |
| 300 account renames in one transaction | 1.17 → 1.79 → 0.90 s | 0.99 → 0.98 → 0.70 s |

Host load varied across the runs, including the full-pass directory and bulk
phases that the filter does not change. The first narrowed run's 300-profile
phase took 2.72 s at 1,000 and 29.70 s at 1,500; its 1,500-row bulk rename also
took 12.34 s. The table uses the repeat run at both sizes. These timings are
writer-fixture observations, not end-to-end import or save results.

The full and narrowed versions each ran three directory passes and 300 profile
passes at both sizes, and no passes for unchanged or photo-only controls.
Directory passes still proved and loaded 3,000 and 4,500 prefixes at 1,000 and
1,500 rows. For the single-profile phase, only 300 and 600 prefixes reached
lead proof and loading, down from 300,000 and 450,000. The SQL filter still
examines eligible prefixes; these are counts of the rows passed to proof, not
total SQL reads. Parsed bytes and field counts stayed the same: directory
58,699 bytes / 698 fields and profile 25,200 / 300 at 1,000; directory
75,432 / 898 and profile 50,467 / 600 at 1,500.

The bulk commit recorded the same 550 and 600 fields, respectively. All restarted
once at each size. The forced replay-budget case emitted one snapshot request and
none after admission; it does not measure natural-budget replay. The flat scale
fixture had no group replacements.

## Checks

- All 15 focused writer, REST, and reference-resolution cases passed. Filtered
  and full searches published the same field IDs for mention, DM peer, group
  handle, all-originals-missing, and configured topic consumers.
- The Topics paging test now checks admitted addresses and decisions; it no
  longer reads a display label from the membership result. Topics typecheck
  and the focused paging suite passed.
- The shared gallery has a long-title row with `Juno Marsh` to check that the
  title gives way before the DM label reaches its 40% cap.
- Eleven Mac live-view cases passed, including hard invalidation taking
  precedence over `soft: true`. Changed-file lint and the shared stylesheet
  policy check passed.

The separate verification step runs `pnpm verify`. The implementer did not retry
the sandbox's blocked pnpm store lock or loopback bind. The operator runs the
browser cases (including the AI-off comparison and narrow layouts), end-to-end
import comparison, and ordinary save and redraw timings on this Mac before
approval. Those checks, total SQL reads, and natural-budget replay are not
reported as passed here.
