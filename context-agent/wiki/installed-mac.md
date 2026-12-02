# Installed Mac app

## Packaging and the OS gate

Target: native Apple silicon, macOS 13.0 (Ventura). **The current pins do not meet this
target; do not ship or advertise a supported install yet.** The unsigned bundle audit
found these Mach-O deployment minimums on arm64:

| Payload | Locked input | Actual minimum |
| --- | --- | --- |
| Node.js | `.node-version` 26.13.1, upstream darwin-arm64 binary | 13.5 |
| sqlite-vec | 0.1.6 darwin-arm64 loadable | 14.0 |
| node-llama-cpp Metal | 3.22.3 darwin-arm64 addon and libraries | 14.0 |

The gate also inspects better-sqlite3 and the Keychain helper rebuilt at 13.0. Staging and
native compilation succeeded locally; the deployment checks rejected the bundle before Tauri
assembly. Do not rewrite Mach-O headers to lower the claim. Pin compatible verified
builds, or have the owner approve a baseline change and verify the actual minimum on that OS.
The signed image, Metal smoke, cache hit after successful staging, and owner acceptance are
not yet proven.

### Baseline decision needed

Round 2 rechecked the locked inputs on arm64. The uncached bundle build still rejects
Node at 13.5 and both sqlite-vec and the Metal payload at 14.0, so `mac:package`
stops at its `service:bundle` prerequisite. The same audit accepts an arm64 test
executable linked for 13.0 and rejects one linked for 14.0. The other locally
available Node (24.22.3) also reports 13.5 and does not match the workspace pin.
No verified Ventura-compatible set was available; this workspace could not reach
Node's release host, npm, or GitHub to obtain alternatives.

Bring **Apple silicon on macOS 14.0 (Sonoma)** back to spec review as the candidate
minimum. It is the first OS version that meets all three declared floors, not proof
that the full app runs on 14.0. The tradeoff is dropping Ventura rather than taking
on custom runtime and native builds. If Ventura remains required, use verified compatible
pins or source builds for all three payloads and prove them on Ventura.

Until the spec approves a different floor, keep the Tauri minimum and Mach-O gate at
13.0. After approval, rerun `service:bundle`, demonstrate cache reuse and a runtime-pin
rebuild, and run `mac:package` and the signed arm64 smoke. On the approved minimum OS,
verify the Metal backend and the installed app; a pass on a newer macOS host does not
establish minimum-OS support.

Use the official arm64 Node distribution with its matching headers and npm-managed node-gyp; a
version match alone is not verification. Verify the upstream archive against Node's signed
release checksums before updating the binary digest in `tools/mac/node-darwin-arm64.json`.
Install frozen pnpm dependencies and the pinned Tauri CLI as in [commands](commands.md).

```sh
pnpm install --frozen-lockfile
pnpm nx run service:bundle
pnpm nx run mac:package
```

`service:bundle` caches only `tools/service/dist/service`: it stages the locked runtime
closure with relative internal symlinks and builds the helper and better-sqlite3 against the
pinned toolchain. The cache key includes platform/architecture, actual runtime and ABI,
binary digest, lockfile, emitted inputs, compiler, SDK and deployment target. The independent
Mach-O inventory checks arm64, deployment versions and library paths before assembly.
`mac:package` builds the Tauri `installed` feature, inserts the service and plist, signs
inside out, and verifies the mounted image. Signing and the disk image are never cached.
`mac:bundle` still builds the development transport, not the installed supervisor.

## Owner signing and installation

In Keychain Access, use Certificate Assistant → Create a Certificate with a unique name,
**Self Signed Root** as the identity type and **Code Signing** as the certificate type. Keep
the private key with its certificate in the login Keychain. Trust it for Code Signing
on the build Mac if required. Export the identity as an encrypted `.p12` for offline
backup. Import that same identity (certificate **and** key) into the new build Mac's
login Keychain if moving build machines. Never commit the backup or use the owner's key in
PR CI.

```sh
security find-identity -p codesigning
ACCOMPLICE_SIGN_IDENTITY='<certificate SHA-1 fingerprint>' pnpm nx run mac:package
```

A dedicated trusted build Keychain can be selected with `ACCOMPLICE_SIGN_KEYCHAIN`.
A configured invalid or ambiguous identity fails the build. With no identity, the output is
`tools/mac/dist/package/Accomplice-unsigned-for-distribution.dmg`, ad hoc only.
The owner-signed image is `tools/mac/dist/package/Accomplice.dmg`.
`bash tools/mac/ci-package.sh` uses a one-run identity in a disposable Keychain instead.
The image smoke uses only the app's Node, relocates the app, and uses synthetic account paths
and credentials. It checks the loader without model weights and never installs an agent.

Stop the development agent first with `pnpm nx run service:uninstall-agent` from its
checkout. Drag Accomplice from the mounted image to Applications and open it there.
If macOS blocks the unnotarized app, use System Settings → Privacy & Security → Open Anyway.
This isn't background approval. If Accomplice asks separately, use **Open Login Items**
and enable the Accomplice background service. The app reconnects once it can authenticate.
A newly quarantined copy may need a separate launch approval even with the same signing
identity.

The installed app uses `com.accomplice.mac` and the GUI launch job
`com.accomplice.service.installed`. After login it uses the fixed IPv4 loopback origin
and the effective account's `~/Library/Application Support/Accomplice/`. The database,
account lock and model files are outside the app. Find private structured logs at
`~/Library/Logs/Accomplice/service.log`. Closing the window doesn't stop the service.

### Keychain

The signed helper creates the bearer under `com.accomplice.service / local-access` in
the login Keychain. The bearer ACL trusts the exact signed client and helper. Managed source
and AI items use helper-only ACLs in `com.accomplice.service.slots`; activation and retirement
still go through ADR-011's private pipes and slot fence. A missing or locked login Keychain,
or a denied read, is not an instruction to rotate credentials. Do not print passwords.

A pre-existing development item may not allow the signed code. In Keychain Access, unlock
the login Keychain and inspect that item's Access Control. Add the installed client and
helper for the bearer, and only the helper for other Accomplice items, as needed. Locate
the helper under `Accomplice.app/Contents/Resources/service/deps/` in the store package's
`dist/`. Don't use **Allow all applications**. This is a one-time dev migration, not
evidence of prompt-free signed-to-signed replacement.

## Manual replacement

Run the exact stop command while the old app is still installed. The service stops without
unregistering. If the command fails, don't replace an app with an unverified stop; the
maintenance intent might already be held. Retry the stop command after correcting the issue.

```sh
"/Applications/Accomplice.app/Contents/MacOS/accomplice-mac" background-service stop-for-replacement
```

Quit the old app and replace it at the same path with a build signed by the same identity.
The hold survives reboot. On an open client, **Background service paused for app replacement**
links to offline Settings, which copies the exact resume command below. Connection Retry
doesn't resume or register the held service.

```sh
"/Applications/Accomplice.app/Contents/MacOS/accomplice-mac" background-service start-after-replacement
```

The command checks the existing enabled registration. It releases the hold, requests a
non-forcing start, and waits for authenticated readiness. A timeout after release doesn't
mean the service stopped. The open app notices when the hold clears and reconnects.

## Remove or restore

In Settings → Background Service, choose **Remove background service** and confirm. If
removal is incomplete, retry it before deleting the app. After confirmed removal, quit
Accomplice and move `/Applications/Accomplice.app` to Trash. In Terminal, this fixed job
should be absent from your GUI domain:

```sh
launchctl print "gui/$(id -u)/com.accomplice.service.installed"
```

Removal keeps the database, model, logs, and Keychain items. Relaunch or reinstall stays
off. Use **Set up background service** in offline Settings to re-register, or **Retry setup**
after an incomplete setup. Keychain and Login Items approvals are separate.

Optional data deletion: after confirmed removal, quit and delete the app. In Finder
remove `~/Library/Application Support/Accomplice/` (database, model, and off intent)
and `~/Library/Logs/Accomplice/` if you no longer need them. In Keychain Access delete
only the retained Accomplice items in `com.accomplice.service` and
`com.accomplice.service.slots`. Deleting Application Support alone resets the local
removal choice; do not do it with an app you want to remain off.

## Acceptance still required

After the OS gate is resolved, verify from a clean GUI login with synthetic data: separate
launch and background approvals; readiness across logout/reboot with the window closed;
verified first model transfer; exact ACL and direct-client denial for a managed item;
same-identity old-to-new replacement with no new Keychain or Login Items prompts; held
startup and reboot before issuing the resume command; verified model reuse with zero model
network traffic; and cancel, remove, reinstall, explicit setup, and final uninstall.

The existing product only wires the live shell to the development scratch view;
ordinary conversation views are not implemented at this revision. Do not enable
scratch fixtures in the installed app to fake an owner acceptance result.

Record the OS version and sanitized outcomes. CI can prove binary and core readiness checks,
not the owner's Gatekeeper, GUI login supervision, Keychain or Login Items experience.
