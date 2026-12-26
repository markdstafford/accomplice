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

## Optional custom emoji pictures (#216)

**Existing connection:** Under **OAuth & Permissions → User Token Scopes**, add
`emoji:read` to the same Accomplice Slack app, not to bot scopes. Reinstall to the same
workspace, after admin approval if Slack requests it. Keep both saved tokens and choose
**Settings → Sources → Slack → Recheck**, or restart. Slack documents that added scopes
require installation and may add permission to the same token; it does not promise that
the saved token survives. If Slack rejects it, use **Replace credentials** for the same
identity. If the old token still works but has no grant, use **Disconnect → Reconnect**
with the replacement user token and the original app token. Do not intentionally revoke
either. If permission is blocked, leave it off: it is not needed for messages.

**New connection:** **Copy manifest** requests the optional `emoji:read` user grant.
It can be removed before installation; if granted later, follow the same reinstall flow.
**Check and save** records observed grants. Both tokens are still required for the
connection, and neither should be issued or replaced solely for picture downloads.

**First-run check:** Wait for an `emoji-pass` log entry (stage `slack-emoji`, local service
log). Reopen a known non-shared channel or a proved home-workspace DM with a selected custom
emoji. `usableList:false` means no complete list has been saved. A successful list with zero
`matchedAnchors` means no qualifying known use matched it. `refusedPictureHost` counts
catalog names that resolved outside the allowlist. The two accepted static origins are
inferred, not an exhaustive Slack guarantee; don't expand the allowlist or follow redirects
to fix a count. `capacityStop` means the source hit the local storage ceiling; cleanup and
another daily pass can reconsider it. Report outcomes and counts only, never app tokens,
addresses, messages, or pictures. No live Slack validation is part of agent verification.
