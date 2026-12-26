# Test Slack setup safely

## Synthetic checks

Use the exact versions in `.node-version` and `package.json`. The supported Nx targets are
`@accomplice/source-slack:test`, `@accomplice/sources:test`, `@accomplice/service:test`,
`@accomplice/contract:test`, `@accomplice/sdk:test`, and `@accomplice/mac:test`.
The source service suite uses the built handlers and SQLite worker with injected Fastify
requests, Slack Web API replies and Socket Mode hello, restart-capable fake Keychain slots,
and an injected clock. It can run without loopback permissions. The broader service suites
still require loopback TCP. Do not replace fixtures with Slack workspace exports.

## Disposable Slack workspace acceptance

1. Use a disposable internal workspace and a test user, with admin approval if required.
   In [Slack apps](https://api.slack.com/apps), create a new app **From an app manifest**
   and paste the shipped YAML. Verify Slack accepts every event and scope, that the app
   is not distributed or org-deployed, and that rotation is off. Under
   **Event Subscriptions**, check that **Enable Events** is on, even though the manifest lists
   the events. Keep the app private.
2. Install it in the test workspace. Obtain the **User OAuth Token** from **OAuth &
   Permissions**. In the same app's **Basic Information**, create an app-level token with
   `connections:write`. Treat both values and Socket Mode URLs as passwords. Never put
   them in Git, commands, shell history, logs, or a note. Do not use `data/`.
3. In a disposable local account, use the native client after #30. Submit both fields
   and check the workspace, account and app. Since #9 and #10, connecting starts backfill and
   live intake, and that locks the source identity (see step 4). Verify copying the manifest and
   opening the fixed browser destination. Then send yourself a Slack message and check that it
   arrives in Accomplice. "Live since" in Settings is not proof: a real import showed it while
   **Enable Events** was off and no live messages arrived.
4. **Missing-`search:read` guidance:** Slack user tokens keep the scopes they were granted.
   Removing a scope and reinstalling does not take it away from the saved token. Uninstall the
   app (or revoke the token) first, reinstall with the reduced manifest, then use **Replace
   credentials** with the new token before **Recheck**. Restore the grants afterwards, revoke
   test access, and check the repair guidance. Record safe results and any capability gaps in
   the manifest decision. Do not expose credentials or identities.
5. **Disconnect.** It removes local access, not the Slack installation. **Forget setup** shows
   only for a disconnected source whose identity was never locked, which means one that never
   ingested anything. After any backfill it is absent by design (see the #8 spec). To check it,
   disconnect before the first ingestion write. As separate cleanup, revoke the disposable
   credentials and uninstall or delete the test app in Slack.

Hands-on run 2026-11-29 (db4838e):
- The manifest was accepted, and connecting worked.
- Forget setup was absent after Disconnect. That's expected, because backfill had locked the identity.
- The missing-`search:read` check was inconclusive: Slack kept the old token's scopes. Rerun it with step 4.

If Slack will not grant user search or Socket Mode, flag the missing capability before
claiming support; do not substitute bot privileges. Synthetic and build checks are not a
manifest import or native transport proof.
