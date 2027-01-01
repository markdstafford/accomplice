---
created: 2027-01-01
last_updated: 2027-01-01
status: approved
issue: 280
specced_by: autocatalyst
---
# Enhancement: Finish the design lab limits without hiding a broken dismissal

## Safety rules

These rules come before every other instruction and apply to every agent, test and script. The owner uses this Mac and the installed Accomplice app every day, and the Mac CI runner is this same Mac.

1. Don't stop, restart, update, profile or read the data of the installed app. Don't touch its service, port 43127, any Keychain, login items, launch jobs, ~/Library/Application Support/Accomplice*, or ~/accomplice-installed.
2. Use temporary folders, spare ports and made-up data. Never stop a process this run did not start.
3. Keep test repetition light here: one test file at a time, no full integration run. The operator arranges the 50-run proofs.
4. Make no live model calls. Put no Slack data, names, tokens or workspace emoji names in code, tests, logs or GitHub.

## Parent feature

The [design system library](feature-design-system-library.md) provides a standalone lab that needs no Accomplice service. The [shared component baseline](enhancement-shared-component-baseline.md) defines its toast and overlay behavior. This is the design lab follow-up to [the first part of #280](enhancement-fix-the-tests-that-fail-by-chance.md).

## What

Give all design lab browser cases the same 12 s allowance for page operations and polled checks. Keep every existing behavior check, and make the toast dismissal tests fail when Escape, the narrow-window resize, or Undo fails to dismiss the toast. Leave the lab people use unchanged.

## Why

After #286, three required-specimen cases still hit a 4 s page limit and three cases hit the 1 s focus polling default. A busy Mac is a likely cause, not a proven one. The operator also showed that the 5 s toast expiry can make a broken dismissal pass: five forced cases failed with a 4 s wait but passed with a 12 s wait. The overlay test on main already has this gap.

## User stories

- A contributor can rely on lab checks to tolerate a slow page or delayed focus without retrying the test.
- A reviewer can see that each toast check still fails when its intended dismissal breaks.
- A person opening the lab normally can still see the toast expire and use all existing controls.

## Design changes

*(No visual or interaction changes.)* The normal browser and Mac development lab keep their existing expiry, layout, dismissal and focus behavior. Only the affected browser tests opt out of expiry.

## Technical changes

### Affected files

- `packages/ui/src/lab/lab.browser.test.ts` — keep dismissal checks tied to the intended action and apply the shared guard to page operations and polls.
- `packages/ui/src/lab/preview-toast.tsx` — opt out of Radix expiry only on test navigations that request it. Both the saved and live-view toasts use this specimen.
- `context-agent/decisions/hang-guards-not-speed-limits.md` — document the two uses of the shared guard, the separate case limits and the rule for disappearance waits.

No changes to shared components, product code, CI settings, other tests or other `context-human/` files. The history-import 503 (#284), the other #286 fixes and the separate tooltip bug (#206) are out of scope.

### Changes

**Baseline.** Checked the cached `origin/main` at `28619d2`, which matches this run's HEAD and includes #286. There are 15 page creation sites. Four set 4 s: required specimens, toast geometry, both preview alignment edges, and live view preview pins. First run and open overlays already set 12 s; the others use the Playwright default. No tests ran during authoring.

**Protect dismissal first.** On the three affected groups' navigations only, pass an explicit lab-only query flag such as `test-no-toast-expiry=1`. In `PreviewToast`, pass `duration={Infinity}` through the existing `Toast` duration prop when the flag is set; otherwise leave duration unset. Verify that the pinned Radix version treats `Infinity` as no timer. This keeps the browser clock, focus timers and resize observers real. Keep Escape and Undo on their existing input paths. Check that the toast is visible just before the dismissal trigger, and require it to detach afterward. In geometry, check the remaining toast before resizing from each starting width (1280 and 680 px) to 320 px and resetting scroll. The resize code can clear `data-placed` and hide the viewport even if removal breaks, so a `hidden` wait alone does not prove dismissal.

**Wait audit.** The 19 `hidden` sites cover the toast waits above, tooltip reset or dismissal, accent and settings dialogs, menus and Select, popovers (including the nested one), and the pane-bound properties panel. Only the toasts have autonomous expiry: tooltips can also close on input, scroll, blur or another overlay opening, and hover-preview close is delayed after pointer leave, but these are event-driven, not an idle lifetime; keep those triggers and the existing assertions. The 28 poll sites observe focus, density, color and accent, selection and activation, input values, media or motion state, and geometry; none expects an expiring object to go away. The row-motion polls that expect no visuals use paused animations and observe cleanup after explicit finish or a media change, not elapsed playback.

**Share one guard.** Use a single `12_000` ms constant. Route every `browser.newPage` through one helper that forwards its options and sets the Playwright default before navigation or actions. Route every `expect.poll` through a typed helper that sets the same timeout, including `expectFocus`; preserve the poll callbacks, matchers and diagnostic messages. Don't change retry settings or add sleeps to normal tests. In the decision file, explain that these are per-operation and per-poll hang guards, not speed checks or whole-case allowances. Before lengthening a wait for something to disappear, check that it cannot disappear by itself and satisfy the assertion.

**Keep the case limits.** A single full 12 s wait leaves at most 3 s for the rest of a 15 s first-run case, 18 s for a 30 s case (including those using the project default), or 78 s for a 90 s case (required specimens and open overlays). These figures are not measured headroom. The reported 69 s overlay sample was already within 21 s of its case limit. Keep 15/30/90 s and the setup limit unchanged. Record complete case durations in the focused run, compare with available runner timings, and report where headroom is unproven or an outer limit fires first. Bring evidence to the owner before proposing any case-limit increase.

**Prove the changes with temporary controls.** Run the same focused case before and after each guard change, with retries off for the proofs. Intercept only the required-specimens main document request and hold its response for 4.5 s after interception: before, navigation must hit the 4 s guard; after, the case must complete its original checks. Separately, at an `expectFocus` site such as the required-specimens segmented control's ArrowRight target, delay the target's actual browser focus request by 2 s without blocking key dispatch or delaying the poll. Confirm that focus has not landed when polling starts: before, the 1 s poll must fail; after, the same input must land real focus and the case must pass. Clean up the route and focus hook in the disposable fixture. Keep the forced delays out of the repository.

With expiry disabled, temporarily suppress each intended toast dismissal while leaving the toast mounted: Escape, resize-driven removal at both starting widths, and the effective Undo close path (not just its callback if the primitive still closes it). Each affected check must fail at the dismissal assertion, not at setup or because of the enclosing case limit. Restore each path and require the original cases and variants to pass. Verify that a normal navigation still allows automatic expiry. Keep mutations out of the repository. Give the operator the controls and record the first-attempt outcomes and operator-arranged 50-run results separately. Run only the focused lab file on this Mac; report broader verification as unrun here under the safety rules.

## Task list

- [ ] **Story: Keep toast dismissal checks honest**
  - [ ] **Task: Isolate toast expiry from dismissal**
    - **Description**: Use the lab-only expiry opt-out in the three affected groups, and check visible-to-detached dismissal on the existing Escape, resize and Undo paths before widening waits.
    - **Acceptance criteria**:
      - [ ] Only opted-in test navigations suppress expiry; normal lab navigation still shows and expires the same toast.
      - [ ] Removing each dismissal makes its check fail, including geometry from both starting widths; restoring it makes the original cases pass. Repeat the negative checks with the final shared guard.
    - **Dependencies**: None
- [ ] **Story: Tolerate delayed page operations and focus**
  - [ ] **Task: Unify page and poll guards**
    - **Description**: Route all page creation and polls through the two helpers backed by one 12 s constant. Update the hang-guard decision with the coverage, case limits and disappearance rule.
    - **Acceptance criteria**:
      - [ ] No page creation or `expect.poll` bypasses its helper, including `expectFocus`; existing options, messages and assertion semantics remain intact except for the stronger toast dismissal checks.
      - [ ] Case and setup limits, retries and normal test timing behavior stay unchanged apart from the agreed guards and toast opt-out.
    - **Dependencies**: Task: Isolate toast expiry from dismissal
  - [ ] **Task: Record focused before-and-after evidence**
    - **Description**: Use temporary controls to compare the 4.5 s navigation hold and 2 s focus delay against baseline and candidate. Run the unmodified candidate lab file once and record whole-case timings, the dismissal results and the operator's repetition evidence.
    - **Acceptance criteria**:
      - [ ] Each forced delay fails at its named old guard and passes with the new guard while the original behavior checks still run.
      - [ ] The evidence lists variant outcomes, case headroom or its limits, completed and unrun checks, and the operator-arranged 50-run proof results without counting retries as passes.
    - **Dependencies**: Task: Unify page and poll guards
