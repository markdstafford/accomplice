# Service storage and local API

- The listener binds IPv4 loopback only. `app.ts` checks the raw socket,
  exact Host and port, bearer bytes, and absence of Origin before readiness
  gating, including for unknown paths. It does not use forwarded headers.
- `GET /health` reports `starting/unavailable` before database work commits.
  Once ready it probes with `SELECT 1` and reports a failed probe as
  `ready/unavailable` without demoting readiness. Unexpected worker exit ends
  the service with exit 1.
- The worker owns the SQLite writer, migrations, and live namespace registry.
  The IPC protocol carries the composition ID, operation values, and results
  or fixed error codes; it never carries keychain contents or Zod schemas.
- `ApplicationDatabase.transaction(fn)` is synchronous. Do not use an
  `async` callback, return a thenable, or schedule database work after returning
  from the callback. Writes made before a thenable is detected roll back. Use `tx.db` for
  synchronous Drizzle access. Commit signals run outside the transaction in writer order.
- The first migration creates `meta` (including the persistent database ID)
  and `config_records`. The second adds the change log, job metadata, jobs, and attempt history.
  The pending SQL batch and migration bookkeeping share
  one transaction. The migration directory sits beside `dist/` in the store
  package, not relative to the launch directory.
- Namespace owners supply strict schemas for objects with credential slots.
  Mark the slots with `secretRef` and persist only `{ secretRef: "<name>" }`,
  without resolving references or requiring the named secret to exist.
  Only development composition registers `dev.test`.
- `PUT` bumps the revision even for identical values. The service supplies
  the timestamp from its injected clock. Invalid writes leave the record
  unchanged. `GET /v1/config/:namespace` sorts by key.
- Secret routes return names and presence only. The reserved bearer item is
  inaccessible from those routes. See [keychain binding](../decisions/keychain-binding.md)
  for the identity clients use.
