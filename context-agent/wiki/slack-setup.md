# Test Slack setup safely

## Synthetic checks

Use the exact versions in `.node-version` and `package.json`. The supported Nx targets are
`@accomplice/source-slack:test`, `@accomplice/sources:test`, `@accomplice/service:test`,
`@accomplice/contract:test`, `@accomplice/sdk:test`, and `@accomplice/mac:test`.
The source service suite uses the built handlers and SQLite worker with injected Fastify
requests, Slack Web API replies and Socket Mode hello, restart-capable fake Keychain slots,
and an injected clock. It can run without loopback permissions. The broader service suites
still require loopback TCP. Do not replace fixtures with Slack workspace exports.

## Disposable Slack workspace acceptance (not yet run)

1. Use a disposable internal workspace and a test user, with admin approval if required.
   In [Slack apps](https://api.slack.com/apps), create a new app **From an app manifest**
   and paste the shipped YAML. Verify Slack accepts every event and scope, that the app
   is not distributed or org-deployed, and that rotation is off. Keep the app private.
2. Install it in the test workspace. Obtain the **User OAuth Token** from **OAuth &
   Permissions**. In the same app's **Basic Information**, create an app-level token with
   `connections:write`. Treat both values and Socket Mode URLs as passwords. Never put
   them in Git, commands, shell history, logs, or a note. Do not use `data/`.
3. In a disposable local account, use the native client after #30. Submit both fields,
   check the workspace, account and app, and verify both rows say **Not started**. No content
   should be read. Verify copying the manifest and opening the fixed browser destination.
   Use a deliberately reduced grant to verify missing-`search:read` guidance. Restore the
   app grants, then revoke test access and check repair guidance. Record safe results and
   any capability gaps in the manifest decision. Do not expose credentials or identities.
4. Disconnect, then Forget setup. Disconnect removes local access, not the Slack
   installation. As separate cleanup, revoke the disposable credentials and uninstall or
   delete the test app in Slack.

If Slack will not grant user search or Socket Mode, flag the missing capability before
claiming support; do not substitute bot privileges. Synthetic and build checks are not a
manifest import or native transport proof.
