# Set up the installed app

How the owner puts the signed app into daily use, updates it, and goes back. The app's design is
in [installed Mac](installed-mac.md). The development app's test import is in
[clean reingestion](clean-reingestion.md).

**The owner runs these in Terminal, not an agent.** They stop services, replace the app and use
the login Keychain. Every command here works in fish, zsh and bash.

There are three parts, in this order:

| Part | Your time | Waiting |
| --- | --- | --- |
| [Build](#build) | 5 minutes | about 1 hour, mostly the Mac tests |
| [Try it in a spare account](#try-it-in-a-spare-account) | 15 to 20 minutes | none |
| [Install it for real](#install-it-for-real) | 15 minutes | the import, often hours |

The times are estimates.

## What to know first

- **One script does the work:** `tools/reingestion/installed.sh`. If something is wrong it prints
  `STOPPED:` and the reason. Fix the reason and run the same command again. That is always safe,
  and so is closing Terminal. If it says something is already done, go on to the next step.
- **If macOS says Terminal can't change apps,** or a command stops with `Operation not permitted`,
  turn on Terminal in System Settings → Privacy & Security → **App Management**, and run it again.
- **Nothing is deleted.** The data in `Accomplice` moves to a dated folder beside it,
  `Accomplice-original-…`, and no service opens it there. The old app goes to
  `~/accomplice-installed`.
- **The installed app starts empty,** with a new Slack import. Nothing carries over from the
  development app: settings, views, Done, Mute, pins, follow-ups, people, topics or AI sign-ins.
- **Only one service runs at a time.** Installing stops the development one and keeps it from
  starting at login. Its data stays where it is, and [going back](#go-back) starts it again.
- **The two apps have separate passwords.** You paste the two Slack tokens once into the installed
  app. Later updates keep them.
- **AI stays off.** Skip "Set up AI" everywhere on this page.

- **A numbered release can skip `install`.** Drag it from its disk image to Applications. Update,
  check and undo then work without `~/accomplice-installed/first`. 1.0.0's own script still needs
  that folder, so a 1.0.0 installed only from its disk image can't update itself.

## Build

1. **Check that the Mac tests passed on this version.** Start them, then look again after about
   40 minutes. You want `completed` and `success`. For the first few seconds the second command can
   still show an older run.

   ```sh
   gh workflow run CI -R markdstafford/accomplice --ref main
   ```

   ```sh
   gh run list -R markdstafford/accomplice --workflow CI --event workflow_dispatch -L 1 --json headSha,status,conclusion
   ```

2. **Get the code in its own folder.**

   ```sh
   git clone https://github.com/markdstafford/accomplice.git ~/accomplice-app
   ```

   ```sh
   git -C ~/accomplice-app log -1 --format=%H
   ```

   **Check:** the last command prints the same commit as `headSha` in step 1. If main has moved
   on, run `git -C ~/accomplice-app switch --detach` and add the commit from step 1.

3. **Build and sign.** This needs `fnm`, Rust, the Tauri command and your signing certificate
   ([how to make one](installed-mac.md#owner-signing-and-installation)). If macOS asks to use the
   certificate's key, choose **Always Allow**.

   ```sh
   ~/accomplice-app/tools/reingestion/installed.sh build
   ```

   **Check:** the last line says `Built`, the commit and the image's place.
   **Way back:** nothing installed has changed. Until you install, you can delete
   `~/accomplice-app`. After that, keep it: updating and going back run from it.

## Try it in a spare account

This tries what automated tests can't: your real certificate, the Keychain, macOS's approvals,
starting at login, and an update. It uses no Slack and no AI. Do it before the real install.

Your own account stays logged in, so other work keeps running. The development service has to be
stopped, because both use the same port. **Don't restart the Mac or log out of your own account
until this part is finished:** that would start the development service again.

1. **Make the account,** if you don't have one that has never opened Accomplice. System Settings →
   Users & Groups → Add User. Choose **Administrator**, because it has to put an app in
   Applications.

2. **In your own account,** quit Accomplice and stop the development service:

   ```sh
   ~/accomplice-clean/tools/reingestion/switch.sh stop
   ```

   Then prepare. This makes two versions of the app and sets the one in Applications aside.

   ```sh
   ~/accomplice-app/tools/reingestion/spare-account.sh prepare
   ```

   **Check:** it says `Ready.`
   **Way back:** `~/accomplice-app/tools/reingestion/spare-account.sh finish`.

3. **Switch to the spare account** from the Apple menu → Lock Screen → Switch User. Open Terminal
   and run this. It tells you what to do, asks a few yes-or-no questions, and waits for
   Return between steps.

   ```sh
   /Users/Shared/accomplice-rehearsal/checkout/tools/reingestion/spare-account.sh run
   ```

   **Check:** three `PASS` lines (first install, import length, crash), then it asks you to log
   out. If one says `FAIL`, run the same command again.

4. **Log out of the spare account and in again.** Don't open Accomplice. Run the same command.

   **Check:** four more `PASS` lines (login, update, undo, take out), then `All done`.
   **Way back:** if you can't finish, run the same command with `stop-early` in place of `run`.
   That takes the test app out.

5. **Log out, and return to your own account.** Then:

   ```sh
   ~/accomplice-app/tools/reingestion/spare-account.sh finish
   ```

   **Check:** it shows seven `PASS` lines. A `FAIL` is fine if the same check passed later.

6. **Start the development service again,** unless you're installing right away:

   ```sh
   ~/accomplice-clean/tools/reingestion/switch.sh start
   ```

**If a check fails twice, don't install.** Keep the results, and never delete Keychain items to get
past a failure. The spare account can be deleted when you are happy.

Not covered: a real Slack token kept across an update, a database that changes shape in an update,
and a full restart. The first real install and update are the first time these meet a real Mac.

## Install it for real

You need 10 GB free, and both Slack tokens at hand.

1. **Decide the import length.** It can't change after Slack connects. The shortest is 30 days. The
   time is about channels and direct messages × days ÷ 40, in minutes:

   | Channels and direct messages | 30 days | 60 days |
   | --- | --- | --- |
   | 50 | 40 minutes | 1 hour 15 minutes |
   | 100 | 1 hour 15 minutes | 2 hours 30 minutes |
   | 200 | 2 hours 30 minutes | 5 hours |

2. **Quit Accomplice, then install.** This stops the development service, moves the old data and
   app aside, and puts the new app in Applications.

   ```sh
   ~/accomplice-app/tools/reingestion/installed.sh install
   ```

   **Check:** it names the old data's new folder and ends with `Installed.`
   **Way back:** [go back](#go-back), from here on.

3. **Restart the Mac.** macOS can still hold the old app's launch settings, and a restart clears
   them.

4. **Open Accomplice from Applications.** If macOS blocks it, use System Settings → Privacy &
   Security → **Open Anyway**. If Accomplice asks for approval, choose **Open Login Items** and
   turn it on. An error in the window is fine for now. Don't connect Slack yet. Until the new app
   has been opened, macOS can keep running the old one from where it was moved.

5. **Quit Accomplice (Command-Q) and restart the Mac again.** Without this, macOS can keep the old
   app's launch settings. Then, before opening Accomplice:

   ```sh
   ~/accomplice-app/tools/reingestion/installed.sh check
   ```

   **Check:** `PASS: the installed service is running and ready.`

   If it stops, it says what to do. Settings can't help here: it opens only after first setup.

6. **Set the import length.** Use your own number in place of 60:

   ```sh
   ~/accomplice-app/tools/reingestion/installed.sh depth 60
   ```

   **Check:** `Import depth set to 60 days.`

7. **Check that Slack will send live messages.** In [Slack apps](https://api.slack.com/apps), open
   your app, then **Event Subscriptions**. **Enable Events** must be on. If it's off, turn it on and
   save. With it off, the import still works but no new messages arrive, and Settings still says
   "Live since."

   **Check:** **Enable Events** is still on after you reload the page.

8. **Connect Slack.** Open Accomplice. Choose Slack, then **I already have both tokens**. Paste the
   same **User OAuth Token** and **App-level token** as before. They are on the Slack app's pages,
   under **OAuth & Permissions** and **Basic Information**. Don't make new ones, or going back stops
   working. **Skip "Set up AI."**

   **Check:** Settings → Sources shows Slack connected and the import moving.
   **Way back:** if the length was wrong, [go back](#go-back), then start again from step 2.

9. **Check that a new message arrives.** In Slack, send yourself a message. Then look for it in All
   in Accomplice. Don't rely on "Live since": it doesn't show that messages are arriving.

   **Check:** the message is there. If it isn't, go back to step 7, then send another.

10. **Leave the Mac awake and online.** `caffeinate -i` in a spare Terminal window does it. A
    restart is fine; the import carries on. **All stays short until the import finishes:** after a
    first few conversations, the rest appear at the end. Changing views or reopening the app
    doesn't add more. Look at the progress at any time with:

    ```sh
    ~/accomplice-app/tools/reingestion/installed.sh report
    ```

    **Check:** when it is finished the last line starts with `PASS`. `NOT YET` is normal until then.
    Also look for:

    - `WITHOUT a clean version` and every AI line are 0;
    - `Gaps Slack would not fill` is 0, or you know why it isn't. Each conversation Slack refuses to
      share counts once per day of the import, so one conversation can add about 60 to a 60-day
      import. Settings → Sources → **Coverage details** lists the periods;
    - `Clean but blank` is at most 1 in 100 messages;
    - in the app, All shows recent conversations, with names rather than codes and no "Message
      unavailable."

## Update

1. **Build the new version.** Start the Mac tests and look at the result, as in step 1 of
   [Build](#build). Put the commit they passed on (`headSha`) in place of `COMMIT`.

   ```sh
   git -C ~/accomplice-app fetch
   ```

   ```sh
   git -C ~/accomplice-app switch --detach COMMIT
   ```

   ```sh
   ~/accomplice-app/tools/reingestion/installed.sh build
   ```

   **Check:** the last line says `Built` and the new commit. If it stops with a credential reset
   warning, stop there: that version would need the Slack tokens and AI keys again.

2. **Quit Accomplice, then update.** This stops the service, copies all the data, replaces the app,
   prepares the database if needed, and starts it.

   ```sh
   ~/accomplice-app/tools/reingestion/installed.sh update
   ```

   **Check:** `PASS: updated.` Open Accomplice: your conversations are there, and macOS asks for
   nothing. **Way back:** undo the update.

   **If it stops and mentions another copy,** the new app is in place, but macOS started the old one
   from where it was moved. Open Accomplice from Applications, quit it, restart the Mac, then run
   the same `update` command again. It carries on and should end with `PASS: updated.`

To put back the version and data from just before the last update, quit Accomplice and run:

```sh
~/accomplice-app/tools/reingestion/installed.sh undo-update
```

If it mentions another copy, follow the steps it prints. They end with `undo-update` again.

**Check:** `PASS: back to the version and data from before the update.` Slack messages from since
then arrive again. Anything you did in the app since then, such as Done or a changed setting, is
only in the newer data, which is kept.

Each update keeps its copy in `~/accomplice-installed/update-…`. It takes little room at first and
more as the data changes. Delete old ones by hand, but never the newest.

## First public release and in-app updates

The first numbered **public** release is 1.0.0. Follow the [release and owner setup
runbook](installed-mac.md#published-releases) first. If the existing authorized
storage floor is higher, stop the rollout; don't lower the floor or substitute a
different first public version.

Download both files in Terminal, not a browser. A browser marks them as quarantined, and
the script copies that mark onto the installed app. macOS can then block the app or run
it from a temporary location, where it refuses to start and can't update itself:

```sh
gh release download v1.0.0 --repo markdstafford/accomplice \
  --pattern update.json --pattern Accomplice.dmg --dir /absolute/path/to/new-folder
```

Verify them locally with the reviewed pins:

```sh
(cd apps/mac/src-tauri && cargo build --locked -p accomplice-release-feed)
apps/mac/src-tauri/target/debug/accomplice-release-feed \
  tools/mac/release-trust.json /absolute/path/to/update.json \
  v1.0.0 /absolute/path/to/Accomplice.dmg
tools/reingestion/installed.sh update /absolute/path/to/Accomplice.dmg
tools/reingestion/installed.sh check
```

A verifier refusal is a stop, not permission to use the default local image.
Use the exact verified image path and confirm both the running Applications copy
and the ready background service report 1.0.0. Open Anyway, if needed for this
verified bootstrap, is a separate Gatekeeper launch approval. Don't remove
quarantine or disable Gatekeeper. If Keychain or Login Items asks again, stop.

For the schema-identical successor, open **Update** beside Triage. Read the notes
and choose **Restart to update**. The app verifies the DMG before it asks the
existing coordinator to save a data copy, update, and reopen. **Update failed**
means the old pair is confirmed unchanged and ready; **Try again** applies to that
exact offer, and a newer offer needs a new choice. After a completed swap,
**Getting ready** means the coordinator owns startup. If it pauses, **Open
Login Items** does not itself approve the app; return after macOS confirms
approval. **Resume Update** continues the same transaction without downloading
or swapping again. A Terminal undo or restore still resumes by its original
command. Public `check` observes startup; a bound in-app coordinator can
settle a ready journal separately.

Only the owner’s normal-account trial can prove the absence of App Management,
Keychain, Login Items, or launch prompts on the actual in-app replacement. Any
such prompt on that step is a failed trial. Confirm the Applications copy and the
ready writer both report the new version, and check views, connections, and
settings. Record only the OS version and sanitized outcomes. Use the existing
recovery for a [retained wrong-copy refusal](#for-agents); don't clear private
refusal files or use an unverified local build as an update.

## Numbered updates and recovery

Run the same update command from Terminal when Applications already has a numbered
build. Use a signed image with the same Keychain helper and a strictly newer version.
The app can stay open while the image is checked. It will save a recovery copy,
ask the window to quit, and reopen the new app from Applications.

    tools/reingestion/installed.sh update /absolute/path/to/Accomplice.dmg
    tools/reingestion/installed.sh check

Keep the recovery ID printed in Terminal. The saved app and data are retained as a
pair. To put the preceding numbered pair back (not 1.0.0), use:

    tools/reingestion/installed.sh undo-update

To open that saved data with a fixed build instead, use the printed ID:

    tools/reingestion/installed.sh restore-update RECOVERY_ID /absolute/path/to/Fixed-Accomplice.dmg

The fixed build must be newer than the failed build and meet the live data floor.
Both recovery commands name the saved and displaced locations before asking you to
confirm. The displaced data stays intact; it is not merged. AI is off in the restored
data. Settings › AI explains the risk of another charge before enabling it. Use the
first-update undo instructions above for a copy saved before the first numbered build.

| What happened | What to run |
| --- | --- |
| Interrupted during checking or staging | Run the original update. The installed copy has not changed. |
| Interrupted during drain, backup or quit | Run the original update to resume the old app. Once it is ready, run the update again to make a new attempt. |
| Interrupted at app exchange | Run the original update. It checks which copy is in Applications and either resumes the old pair or continues with the new pair. |
| Interrupted after exchange or during startup | Use **Resume Update** for the bound in-app update; otherwise rerun the original Terminal command. Public `check` explains what it sees without advancing numbered startup. |
| Same-boot recovery guard | If instructed, restart the Mac before running the checked recovery command shown. A refusal before reboot doesn't stage an exchange or consume the saved copy. |
| Failed undo or restore was retired | Use `restore-update` with the original recovery ID and a fixed newer image. Don’t try another undo. |
| Older copy proved | Quit Accomplice, restart your Mac, open Accomplice from Applications, then run `check`. Rerun the recorded command if instructed. |
| Checked migration failure | Use `undo-update` or `restore-update` with the recorded recovery ID and a fixed image. Do not repeatedly start the failed writer. |
| Interrupted during either recovery | Quit the window and rerun the same recovery command, with the same ID for fixed restore. Do not move the saved or displaced folders. |

Opening a window cannot start a pending replacement. On reboot, launchd
may already be running the new job, may reproduce the signing refusal, or
may leave an interrupted registration absent. The coordinator observes this
boot and resumes from disk. `go-back` and `prepare` cannot bypass an unfinished
transaction.

### Isolated #270 release trials (operator only)

Never run these on the owner's Mac. Use clean, disposable arm64 VM snapshots
with made-up data, no production login credentials, and no Slack/model calls.
For both trials, use VM-only DNS to resolve `github.com` to the fixture and
forward the VM's port 443 to the fixture's random loopback port. Use an
owner-authorized certificate for that name trusted only in the VM. Run
`node tools/mac/release-fixture.mjs <artifact-directory> <version> <VM-certificate> <VM-key>`
inside the VM. Precheck both fixed URLs with an HTTPS client using the VM's
trust and the same host and SNI as the app; never bypass certificate checks.
Use the service's normal authenticated readiness in the VM, not a launchd
PID alone.

1. The owner authorizes disposable signing/updater keys and dispatches
   **Build the disposable Mac update trial**. Use its 1.0.2 source, 1.0.3
   candidate and 1.0.4 fixed image. The run reports 4K/16K page sizes and
   compares their cdhashes; 1.0.4 must share 1.0.3's cdhash. Do not use these
   trust pins or artifacts in a production release.
2. Copy 1.0.2 from its disk image into Applications in the VM only, and don't create
   `~/accomplice-installed`. Open it once with no data so it makes its key, then swap in
   made-up data that a numbered release already converted. Serve 1.0.3 and start from **Update**.
   Record the ordered refusal, one remove/register cycle, readiness and intact
   test data without a reboot or Terminal; reboot, then undo to 1.0.2 and
   confirm readiness. Restore fresh snapshots to test reboot before refresh,
   after refresh but before removal, and between unregister and registration.
   Exercise approval guidance if required and an undo from a failed start.
3. For same-fingerprint recovery, stop the coordinator after it records
   refresh but before it calls unregister. Wait out the recorded window,
   request checked restore with 1.0.4, and record what the retained job
   actually reports (exit 78 without a fresh signing refusal). Confirm the
   same restart instruction in the UI, `check` and Terminal refusal. Verify
   no exchange or extra registration on that boot. Reboot and run the same
   command: the saved pair must become ready without an invented signing
   failure or unnecessary re-registration.
4. During the protected Publish pause, start with verified, unmodified
   published 1.0.0 in a separate clean VM. Match the real candidate's three
   files to the sign job summary and serve the exact 1.0.1 manifest and DMG.
   Update from the button, check the canonical version, ready service and
   fake data. Record the OS, attempt, digests, prompts and outcome; no
   manual install, rebuild, or undo to 1.0.0. The owner reviews this evidence
   before approving Publish.

The fresh signing refusal → later 78 spawn failure comes from launchd, not
from comparing the exchanged bundles. Stand-in macOS 27.2 trials saw a retry
about 10 seconds after the first post-registration exit 78 in about 2 of 28
runs. The 30-second repair budget allows that retry without another removal.
Stand-in reboots reproduced the ordered failure before refresh, started
normally after refresh, retained absence between mutations, and started
normally after repair. These observations are not substitutes for the
Accomplice VM trials.

## Go back

This returns to exactly what you had before installing, including the development service. Quit
Accomplice, then:

```sh
~/accomplice-app/tools/reingestion/installed.sh go-back
```

**Check:** `PASS: everything is as it was before the install.` Then open the development app:

```sh
~/accomplice-clean/tools/reingestion/switch.sh app
```

The installed app's data is kept in `Accomplice-installed-…`. Installing again starts a new import.

## For agents

- `tools/verify/reingestion-installed.test.mjs` runs both scripts on a made-up Mac, on macOS only.
  CI runs it in the Mac job (`native-mac`) when `tools/reingestion/` or the test changes, and in every
  full run. That job can be on the Mac with the real app, so `confined` in the test support runs every
  command in a macOS sandbox: only the made-up folder can change, only listed programs start, and there
  is no network or Keychain. Only the program list protects launch jobs. If a script needs a new command,
  add a stand-in for it. Add it to `programs` only if it can't reach launchd or the real app.
  Its stand-ins cover `launchctl`, `codesign`, `hdiutil`, `security`, the app and its Node. No agent
  runs the real thing.
- To practice the steps without a real Mac's Accomplice, run
  `node tools/verify/reingestion-installed.test-support.mjs <new folder>` and follow what it prints.
- Saved apps have no `.app` ending, so macOS can't open or register one by mistake.
- macOS keeps a registered service with its app when the app is moved. After the first install it ran
  the old app from `first/old-app` until the new one was opened, and kept the old launch settings
  until one more restart. `check`, `update` and `undo-update` compare the running process's program
  (`lsof`, which follows a move) with the app in Applications. `launchctl print` doesn't show the
  place, and a version or health answer can't tell two copies apart.
- The wrong copy shows in one of two ways. With the same database version it runs, and `update` and
  `undo-update` end it with SIGTERM so it stops writing. With another version, the boot guard
  (`installedBrowseAllowed`) writes `browse-preparation.json` and exits 0, so no process is left to
  find. That file stops every copy until `prepare-browse-routing` clears it. So a stopped update
  ends with `update` again, which prepares again; otherwise `prepare` does it. Each `undo-update`
  takes a fresh copy of the saved data and sets the earlier try aside.
- `build` runs Nx without a terminal. In one, Nx asks about usage data and saves the answer in
  `nx.json`, and the next build refuses the changed checkout.
- An update refuses an app whose Keychain helper has a different code hash, because that app
  couldn't read the saved passwords.
- `undo-update` puts back the full copy. The app's own `restore-browse-routing-backup` works only
  before the updated version has started.
- The spare-account check makes its second version by changing the build number and signing only the
  outside again. The Keychain helper stays byte for byte the same, as in a real update.
- In these scripts, don't let `awk`, `sed` or `head` stop reading early. With `pipefail`, the
  command still writing fails, and so does the script.

### Custom Slack emoji and rollback

The committed local picture cache is part of the database and backs up with it, but its
artwork is separate from retained message originals. An installed `go-back` restores the
saved development installation; pictures added only to the installed copy do not follow
it. `undo-update` restores the saved full copy. Reading always checks the restored
connection, current grant, and occurrence proof. Rollback does not restore a token that
Slack invalidated. Reuse both saved Slack tokens when possible; see the same-identity
**Replace credentials** or **Disconnect → Reconnect** instructions in
[Slack setup](slack-setup.md#optional-custom-emoji-pictures-216).
## First update to a numbered build

Finish active checks, turn off AI and quit the app before confirming in Terminal.
The script verifies the saved AI setting after the old service stops. If it
cannot verify that AI is off, it does not make an update copy or move the app;
it tries to resume the unchanged app and tells you what to do if that fails.

The first update still has a gap between the two app moves. If Applications
is empty after an interruption, leave Accomplice closed. Verify the saved app
and data at the directory recorded in `updating`. Copy the saved old app to
a private temporary directory on the Applications volume, verify that copy,
and rename it to the canonical path only if the path remains empty. Do not
open it. Run `undo-update` instead; it will put back the matching saved data.
If verification fails, stop without overwriting anything.

During first startup, use `check` to distinguish slow preparation from a
reported failure. Do not assume a timeout means migration failed.
