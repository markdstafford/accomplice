# Property authoring

The writer constructs one `Properties` instance with its `ApplicationDatabase` and `Jobs`. Register
item kinds, property definitions, computers, and handlers before `properties.seal()` and
`jobs.start()`. The service does not register any production definitions yet. Record production
definitions in [property-schema.md](property-schema.md).

## Define and consume a property

- Register each kind with a pure `visibilityRef(itemRef)` mapping to a stable external material
  reference. Register reference target kinds too. An item ref is `{ itemKind, itemId }`. Use the
  same identity mapping for visibility reports, whether the item owns a value or is a selected
  target. Never reuse an identity after deletion.
- Call `defineProperty` with the item kind, name, kind, origin, and scope. Choices and labels declare
  distinct allowed strings; choice order controls sorting. References declare a target kind and
  can specify `multiple`. An empty list is not a set value. Date and number grouping requires a
  caller-supplied period or range bucketer.
- Use `readValue(read, ref, name)` for effective state and `readComputedValue` for a separate base
  explanation. For views, pass the scoped reader from `database.readCommitted`,
  `database.read`, or `database.changeLog.snapshot`. An active writer transaction is also accepted
  when an owner needs to read its own uncommitted changes. Pending values have no readable
  provenance. Only groupable kinds get an absence
  bucket: `not-yet-known` for pending or stale opt-outs, `empty` for confirmed absence. Always use
  `operationsFor` and `usableFor` rather than treating empty or pending as a scalar. Text never
  filters, sorts, or groups. Permitted stale text remains searchable.
- For source writes, capture the current material evidence with `captureMaterial(tx, ref)` in the
  same snapshot as the source read. `writeSourceValue` requires evidence for the source record and
  rejects stale versions or access epochs. The writer adds item visibility and referenced targets.
- `setUserValue` and `clearUserValue` write the base on a user-origin definition, or only the correction
  on a correctable personal non-user definition. A correction is a set value. A correction can
  win over a stale or withdrawn base. If the correction becomes inaccessible, it takes precedence
  as pending/withdrawn; it never falls through silently. Clear a suppressed correction using the
  owner's current item access. Clearing does not require access to the old selected target. The
  correction stays suppressed until every required ref is currently permitted and only reappears
  if still present. Its payload, note, and set time never change on suppression or gain.

## Report versions and access in the owner transaction

Use `materialChanged(tx, ref, version)` with a monotonically increasing nonnegative safe integer.
Content reports do not authorize a ref. Report current access separately with `materialAccessGained`
or `materialAccessLost`, using all affected refs in one call where possible. Loss/gain/deletion
reports are authoritative and unversioned. Filter out-of-order source ACL notifications before
calling; duplicate transitions are no-ops. `materialDeleted` is terminal, even if later reports
have larger versions. The new source record must have a new identity.

Edits mark only direct computed bases stale, and every newer input version updates the directly
affected rule/model refresh obligation. Changes to the set of material that can be read need a
versioned collection or policy ref, or explicit enqueue in the owner transaction. Do the same for
new items or first-generation permission transitions without a committed read set. The package
does not fetch source records or regenerate user-origin values or corrections.

Loss walks direct and inherited snapshot evidence across both scopes. Derived values become
pending/withdrawn and leave recovery hints, not readable history. A later gain enqueues fresh jobs;
it does not restore old derived text. An immediate rule might try to run before a withdrawn model
has regenerated. A visible upstream content publication can wake a direct dependent still pending
from withdrawal via its recovery hint; the hint is not a freshness or access edge.

A restarted writer may encounter stored dependencies for definitions no longer registered.
It still walks and fences those nodes during loss. In the same transaction it prunes their
support and search projections, discards old derived payloads, and leaves authored content
private rather than interpreting or clearing it. No refresh or change event is emitted for an
unregistered definition; other dependents follow the normal rules.

## Register and run computers

`registerComputer({ itemKind, name, compute, priorityClass, priority })` binds one computer to a
rule or model property. Both origins default to the `user-visible` class. Only rules can opt into
`live`. Rules have zero debounce in either class. Models default to a 2 s debounce and 15 s
maximum wait; override through properties tuning. Max wait caps postponement by edits, not
admission, retries, or leases. `enqueueRefresh(tx, ref, name, priority?)` can boost within the
configured jobs priority bounds, but cannot change the class.

The computer receives the item, abort signal, and context. Use `ctx.readMaterial(ref, read)` to
load only the named record or collection in the provided read snapshot. The loader is synchronous;
report a versioned ref for every rule, policy, collection, and target that supplies data. Use
`ctx.readProperty(ref, name)` for property inputs. It returns effective state and payload, not
provenance, timing, or stale flags. Never read the property tables or close over versioned source
content. Reads throw a fixed access error before invoking a loader for denied material. A denied
or inconsistent read cannot be converted to an empty output by catching the error. The context
closes when the computer returns. Use `ctx.call` for future provider calls outside transactions
and do not perform non-replayable side effects.

Return `{ state: 'empty', provenance }` or `{ state: 'set', value, provenance }`. Rule provenance
contains `ruleId` and `ruleVersion`; model provenance contains `task`, `provider`, `model`,
`profileId`, and `profileRevision`. Conditional publication uses the job lease, captured access
epochs, the claimed trigger sequence, and direct input versions. Exact property revisions are
for provenance and search. Computations compare effective content versions, so a stale-only
flip or hidden base update does not invalidate a dependent's freshness.

## Follow-up work and search

Use `onValueChanged(kind, name, (tx, subject) => { ... })` to enqueue work using the exact writer
transaction. `subject` contains only `itemKind`, `itemId`, and `name`. Do not write properties
recursively, perform external work, or use a change-log reader to duplicate direct invalidation.
A failed index update, handler, or enqueue rolls back the producer transaction. The private log
contains identifiers and outcomes, not values, provenance, or notes.

`searchText(read, query, { itemKind })` returns deduplicated refs and no snippets. It accepts the
same scopes as property reads and checks effective values and name evidence in the same snapshot
as the index match. To add reference names, register one
synchronous `registerReferenceNameProvider((target, readMaterial) => ...)` callback. Return only
a name from authorized, versioned material, or `null`. The target's own visibility is checked
automatically; read any independent name ref through the callback's `readMaterial`. Report the
name version and call `refreshProjection` with the affected properties in the same transaction,
including when a previously denied name becomes available. Permission loss removes affected
names automatically. Never substitute raw IDs for names.

Withdrawal is not forensic deletion from WAL, backups, or SQLite free pages.
