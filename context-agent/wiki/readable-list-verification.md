# Readable list wording (#153): stop at the writer gate

The implementation candidate is **not ready to advance**. The approved direct-in-commit
search made the separate late-profile tail clearly slower. Stop for the owner; do not
add an index, change import batching, or relax the read or replay budgets.

## Matched writer fixture

Ran the opt-in `ACCOMPLICE_MEASURE_LABELS=1` case in the service's
`view-writer.test.ts` on the same Mac with Node 26.13.1. The baseline is the
unmodified code at `16a7a96`; the same test was run against that source with
`ACCOMPLICE_LABEL_BASELINE=1`. Each case starts with the same invented, admitted
conversation count. The fixture uses three directory-shaped commits (200, 200,
49), then 300 separate profile writes for previously unnamed accounts referenced
by first messages. It offers normal Sources message writes at a deterministic
writer-queue boundary. Those saves commit; downstream formation is parked during
the offered writes so it cannot change the size of the admitted corpus. This is
an isolated writer comparison, not a full Slack import or browser rehearsal.

| Writer measurement | 1,000 baseline → candidate | 1,500 baseline → candidate |
| --- | ---: | ---: |
| Directory phase wall time | 3.06 → 4.09 s | 1.62 → 2.85 s |
| Directory holds, sum / longest | 3.03 s / 1.36 s → 4.02 s / 1.65 s | 1.60 s / 0.73 s → 2.83 s / 1.31 s |
| Directory discovery inside holds | 0 → 439 ms | 0 → 400 ms |
| Directory save wait / completion, longest | 1.36 s / 1.38 s → 1.65 s / 1.70 s | 0.73 s / 0.73 s → 1.31 s / 1.31 s |
| Single-profile phase wall time | 2.33 → 11.56 s | 1.49 → 16.72 s |
| Single-profile holds, sum / longest | 2.27 s / 35 ms → 11.51 s / 160 ms | 1.46 s / 13 ms → 16.66 s / 105 ms |
| Single-profile discovery inside holds | 0 → 8.91 s | 0 → 14.02 s |
| Single-profile save wait / completion, longest | 8 / 17 → 160 / 170 ms | 6 / 10 → 77 / 88 ms |
| In-process All preparation and encoding | 490 → 767 ms | 252 → 722 ms |

Candidate counts were 3 directory passes and 300 single-profile passes at each
size. No-op and photo-only controls performed no search. At 1,000 rows, directory
commits probed 3,000 eligible prefixes and parsed 58,632 bytes; profile commits
probed 300,000 and parsed 25,200 bytes. At 1,500, the respective counts were
4,500 / 75,432 and 450,000 / 50,400. Direct field records numbered 698 and 300
at 1,000, and 898 and 600 at 1,500 (directory, profile). There were no group
replacements in this flat fixture. The fixture checks rollback and small-row
replay separately. It did not count all SQL reads, transport restarts, browser
redraws, or bulk snapshot recovery. No end-to-end import processor measurement
or host acceptance is claimed.

### Round 2 follow-up

The direct discovery design is unchanged and still fails the writer gate. The follow-up
used the same pinned Node and baseline source, added a channel mention in one lead,
and timed isolated writes in the seeded store. The standalone Sources save and channel
rename park downstream formation; these figures do not include processing or redraw.
Wall-clock samples varied with host load; the isolated original run remains the
comparison for the full page/profile distributions.

| Additional fixture measurement | 1,000 baseline → candidate | 1,500 baseline → candidate |
| --- | ---: | ---: |
| Single-account rename | 5.3 → 228.6 ms | 7.4 → 56.8 ms |
| Single-channel rename | 7.5 → 41.1 ms | 8.7 → 87.2 ms |
| Standalone Sources message save | 4.1 → 6.2 ms | 5.7 → 7.9 ms |
| 300 account renames in one transaction | 1.24 → 2.32 s | 1.46 → 2.49 s |
| Single-profile phase wall time | 2.04 → 13.79 s | 2.67 → 17.81 s |
| Bulk direct field records | 0 → 550 | 0 → 600 |
| Bulk All preparation restarts | 1 → 1 | 1 → 1 |
| Candidate overflow rejection frames | 1 | 1 |

The mass write occurs once between All preparation and admission. The REST read retries
once. The candidate replay uses a deterministic exhausted work budget and emits just
one snapshot request, then no further refresh from the admitted checkpoint. That counts
the recovery path, not the host rate of naturally exhausted replay.

Still unmeasured: end-to-end import processor, ordinary saves including downstream
formation, total SQL reads, natural-budget replay and browser redraws. No owner
decision authorizes advancing, changing the discovery design, or waiving checks.

## Browser

Neither the baseline nor the candidate synthetic rehearsal could bind loopback (`listen EPERM`),
so `show-app.mjs` could not attach. The baseline #172 symptom, candidate visual
comparison, densities, themes, and narrow preview checks were not exercised.


## Local verification

- Service/UI build, service/Mac type checks, changed-file lint, and generated
  OpenAPI drift and released compatibility checks passed.
- Focused tests passed: 76 Markdown, one contract, one Conversations lead-reader,
  10 selected service tests, and 26 selected Mac tests. The wider service run was
  interrupted before it returned a test summary. The opt-in writer fixture ran both
  corpus sizes; the timings above fail the gate even though its behavior assertions passed.
- The pinned `pnpm verify` launcher stalled in its private frozen dependency install
  and was stopped. A separate offline install confirmed an uncached tarball. No
  static-unit, browser, integration, or native-mac group completed through the
  launcher. Packaging was not selected.

In round 2 the loopback probe still returned `EPERM`. The pinned `pnpm verify`
launcher could not open the pnpm store operation lock; static-unit, browser,
integration and native-mac did not run, and packaging was not selected.
The wider service unit run was stopped without a summary. Focused in-process
checks cover real record mutations and name/support loss, assignment parity and
refresh, final-send account and DM withdrawal races, and mass replay recovery.
The replacement-row test supplies the reconstructed cohort at the routing seam
and exercises the real REST encoding; it does not rerun historical reconstruction.
Mac's jsdom test checks wire-field drawing and the list and preview anchors with
synthetic geometry, not browser layout, accessibility, or redraw cost.

### Round 3 recheck

- The direct service unit run passed all 403 tests across 39 files. A separate
  run of the two view-writer and REST suites passed all 22 tests. Focused Markdown
  excerpt (34), contract (one), and Mac app and live-view (17) tests also passed.
- The baseline and candidate synthetic rehearsals both failed at the loopback
  bind (`listen EPERM`) before import or browser startup. The AI-off comparison
  and layout checks remain unrun.
- `pnpm verify` again stopped at `ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`.
  Static-unit, browser, integration and native-mac did not run through the
  launcher. Packaging was not selected.

The existing writer measurements still fail the gate. No owner accepted the cost,
authorized a cheaper same-commit search or approved another design. The candidate
also still needs an owner decision on the optional `soft` stream field. The focused
checks do not replace the missing import, save-through-formation, SQL-read, natural
replay or redraw measurements.
