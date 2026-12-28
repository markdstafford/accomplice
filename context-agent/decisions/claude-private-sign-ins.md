---
date: 2026-12-26
status: accepted
superseded_by: null
---
# A private Claude sign-in for each account

**Decision:** Each attempt to sign in gets a new folder under `claude-sign-ins` in the service data,
passed to Claude Code as `CLAUDE_CONFIG_DIR`. Accepting the attempt makes its folder the account's.
Everything on disk that the database no longer names is signed out with Claude's own `auth logout`
and then removed. Logout and its confirmation use the same resolved executable for each attempt;
a later retry resolves the current installation again.

**Rationale:**
- Claude Code names its Keychain entry after the folder's path. A folder is therefore never moved or
  reused, and removing one without a logout would leave the sign-in behind.
- The database names what may exist: the login of each active binding, and an undecided attempt.
  `SignIns.follow` compares that with the folders after each edit, each ended attempt and each start.
  Cancel, refusal, replacement, disconnect and a crash all need only this one cleanup.
- A removal that fails keeps its folder, which is the record to try again: after 5 seconds, doubling
  to 5 minutes, and at each start. The account is already out of use by then.
- The attempt lives on the connection's row, so accepting it, checking for a duplicate account and
  changing the binding happen in one transaction. A late result names an attempt that is gone.
- Claude's sign-in runs under a helper process that ends when the service's channel closes. The helper
  and Claude hold the read end of a pipe in the folder. The system refuses to open a pipe for writing
  when no process reads it, so a new service can tell that both have ended without a process ID.
- Signing in does not end a review. A matching look counts toward it, and the owner still ends it.

**Constraints:** Only folders with mode 0700, owned by the service's user and reached without links,
are used. A missing or unsafe one means signed out. Only UUID names are ever removed. Sign-in output
is not read, because it holds an address with a code. Logs carry a code and the attempt ID.

**Rejected:**
- Copy or rename the folder on acceptance — the Keychain entry would not follow.
- A saved process ID or a record written on exit — the first can be reused, and the second is
  missing exactly when a process was killed.
- Look at the account again when the owner confirms — each send checks the account anyway.
