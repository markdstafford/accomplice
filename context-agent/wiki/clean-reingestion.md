# Clean reingestion

How to start a new, empty profile and import Slack again, so that every message has the clean
version from #147. Messages saved before #147 have none and show "Message unavailable."

There are two halves. [Rehearse it](#rehearse-it) uses a made-up Slack workspace and can't
touch a real profile. [Do it for real](#do-it-for-real) replaces the profile that is running.
A profile is one data folder: the database, its logs and the local search model.

For the signed app and its permanent data, use
[set up the installed app](installed-setup.md) instead.

## What to know first

- **Use a new, empty profile.** Don't clear or reuse the old one. The old folder stays as it
  is, so you can go back.
- **Nothing the AI wrote comes along.** Titles, summaries, asks and decisions live in the
  profile's database, and a new one has none. That includes old asks with a blank first
  message.
- **These don't come along either.** You set them again by hand:
  - all settings: appearance, conversation preferences, shortcuts, time zone, import depth;
  - views you made, and what is read or unread;
  - Done, Mute, pins and follow-ups;
  - your manager, VIPs and important channels;
  - topics you own, and corrections to topics, people or properties;
  - AI keys and the Claude Team sign-in;
  - the Slack tokens. You paste the same two tokens again.
- **Only one profile runs at a time.** All profiles on a Mac share one launch agent
  (`com.accomplice.service.dev`), one port, one lock and one Keychain password. Starting the
  new profile means stopping the old one.
- **Never open the old folder with a newer build.** A newer build upgrades the database as it
  starts, and the older build can't read it afterwards. The steps use a separate checkout.
- **Set import depth before connecting Slack.** It is 30 days unless changed first.
  The setter refuses a connected source or an existing history run. It supports the
  existing profile and rehearsal modes and the installed command
  `node tools/reingestion/set-depth.mjs --installed 35`. The installed mode resolves the
  account DB and reads only the fixed bundled-helper bearer, requires ready loopback
  HTTP, and rejects redirects. A successful PUT alone never prints success; only
  matching readback from `GET /v1/config/slack` does. This is a script guard, not an
  API rule against a concurrent manual Slack connection. A scratch run on main with
  connected Slack and no history run issued PUT and printed success after a
  missing per-key GET. The regression fixture now checks that condition sends no
  PUT, and that a failed or different namespace readback cannot print success.
- **Build from `ea8b021` or later, and never from `7340d7e`.** `ea8b021` (#219) includes #151,
  so the AI reads the clean text from the start and doesn't sort and summarize twice. The
  installed app built from `7340d7e` can't start its service: a package it needs is missing.

## Rehearse it

You need a checkout of this repository, and `fnm`, which supplies the right Node and pnpm.
Everything here is made up. The rehearsal service has its own folder, port, password and lock.
It has no network, and can't call Slack or a model.

Run every command from the root of the checkout. Allow about 10 minutes. Every new terminal
needs this line first, or `node` and `pnpm` may be missing or the wrong version:

```sh
eval "$(fnm env)"; fnm use --install-if-missing
```

1. Build the service, then choose an empty place for the rehearsal. It must be outside
   `~/Library`.

   ```sh
   pnpm install --frozen-lockfile
   pnpm nx run @accomplice/service:build
   REHEARSAL="$(mktemp -d)"; echo "$REHEARSAL"
   ```

   Use the same `$REHEARSAL` in every step. In a new terminal, run the `fnm` line above again
   and set `REHEARSAL` to the path that was printed.

2. Start a profile to stand in for the old one, and connect its made-up Slack. Leave the
   service running in the background.

   ```sh
   node tools/reingestion/rehearse.mjs "$REHEARSAL/old" > "$REHEARSAL/old.log" 2>&1 &
   sleep 10; cat "$REHEARSAL/old.log"
   node tools/reingestion/connect-made-up-slack.mjs "$REHEARSAL/old/profile"
   ```

   The log shows an address and `Profile: …/old/profile`. The last command prints
   `Connected to the made-up workspace. The import has started.`

3. Wait for the import. It takes 3 to 4 minutes, because it keeps to Slack's speed limit. Run
   this about once a minute until the last line starts with `PASS`. Until then it says
   `NOT YET`, which is normal.

   ```sh
   node tools/reingestion/report.mjs "$REHEARSAL/old/profile"
   ```

   There are 400 made-up messages. The finished report shows 399 kept and 1 deleted in Slack.

4. Stop the old profile, as you would before switching. It prints `Stopped.`

   ```sh
   node tools/reingestion/rehearse.mjs "$REHEARSAL/old" --stop
   ```

5. Start the new, empty profile. Set its import depth **before** connecting Slack.

   ```sh
   node tools/reingestion/rehearse.mjs "$REHEARSAL/new" > "$REHEARSAL/new.log" 2>&1 &
   sleep 10; cat "$REHEARSAL/new.log"
   node tools/reingestion/report.mjs "$REHEARSAL/new/profile"
   node tools/reingestion/set-depth.mjs "$REHEARSAL/new/profile" 35
   node tools/reingestion/connect-made-up-slack.mjs "$REHEARSAL/new/profile"
   ```

   The report says `not started (Slack is not connected)`, with 0 messages and 0 on every AI
   line. That is the proof that nothing came along. Its last line is `NOT YET`, as expected.
   Then it prints `Import depth set to 35 days.` and Slack connects.

6. Interrupt the import once. After about a minute, stop the service and start it again. The
   import carries on where it was. Don't connect Slack again.

   ```sh
   sleep 60
   node tools/reingestion/rehearse.mjs "$REHEARSAL/new" --stop
   node tools/reingestion/rehearse.mjs "$REHEARSAL/new" >> "$REHEARSAL/new.log" 2>&1 &
   sleep 10; tail -3 "$REHEARSAL/new.log"
   ```

   It prints `Stopped.`, then the address of the restarted service. The address is new each
   time.

7. Wait for `PASS` again, as in step 3. Allow about 4 minutes.

   ```sh
   node tools/reingestion/report.mjs "$REHEARSAL/new/profile"
   ```

   Check that `WITHOUT a clean version` is 0, `Gaps Slack would not fill` is 0, `Depth (days)`
   is 35, and every AI line is 0. The number of messages is the same as before, because the
   made-up workspace has nothing older than 30 days.

8. Check the messages themselves, and that both imports gave the same result. The last line
   is `PASS: the made-up import is right.`

   ```sh
   node tools/reingestion/check-made-up.mjs "$REHEARSAL/new/profile" "$REHEARSAL/old/profile"
   ```

9. Look at it. This shows the real interface in a browser, connected only to the rehearsal.
   Open the address it prints. On each first-run page choose **Skip**, scrolling down if you
   can't see it. On the last page, "Topics you own", choose **Finish**. Then choose
   **All conversations** in the left column.

   ```sh
   node tools/reingestion/show-app.mjs "$REHEARSAL/new/profile"
   ```

   With AI off, look for the conversation titled `Build passed`, without Slack's
   formatting marks. It can be anywhere in the list. It is in `#launch` and has five
   messages: `Build passed`, `launch-notes.pdf`, `Edited plan here`, `Plain text only :shipit:`,
   and `Morning @Robin Vale, see #planning :shipit:` with a party emoji. The deleted message
   isn't there. Press Control-C in the terminal when done.

10. Go back to the old profile. Stop the new one first. The old one's report still says
    `PASS`, with the same number of messages.

    ```sh
    node tools/reingestion/rehearse.mjs "$REHEARSAL/new" --stop
    node tools/reingestion/rehearse.mjs "$REHEARSAL/old" >> "$REHEARSAL/old.log" 2>&1 &
    sleep 10
    node tools/reingestion/report.mjs "$REHEARSAL/old/profile"
    node tools/reingestion/rehearse.mjs "$REHEARSAL/old" --stop
    ```

Delete the `$REHEARSAL` folder when you no longer need it.

## Do it for real

The owner runs these in Terminal, not an agent. They stop the running service and write a
launch agent, and the Mac's security software can quarantine an agent session that does that.

One script does the switching: `tools/reingestion/switch.sh`. It remembers both profiles, so
you can close Terminal, restart the Mac or come back days later. It checks before each change,
and prints `STOPPED:` with the reason if something is wrong. Fix the reason and run the same
command again; that is always safe. If it says the service is still running, run `stop` first. Its tests use stand-ins for the Mac's launch agent, so the
first real switch is the first time it meets the real one.

You need `fnm`, Rust and the Tauri command for the Mac app, and 20 GB free. Step 3
checks all but `fnm`.

1. **Write down what you want to set again** from the list in
   [What to know first](#what-to-know-first).

2. **Build the new version in its own folder.** The old service keeps running. Do this after
   the change that added this page is on `main`. If installing or building fails, fix the
   cause and run the block again without its first line.

   ```sh
   git clone https://github.com/markdstafford/accomplice.git "$HOME/accomplice-clean" &&
     cd "$HOME/accomplice-clean" &&
     eval "$(fnm env)" && fnm use --install-if-missing &&
     pnpm install --frozen-lockfile &&
     pnpm nx run-many -t build
   ```

   Every later command starts from this folder: `cd "$HOME/accomplice-clean"`.

3. **Save the way back.** Nothing running changes.

   ```sh
   tools/reingestion/switch.sh prepare
   ```

   It prints the old profile, the old build and the new profile's folder, then `Ready.` Check
   that the old profile is the one you use now. If it isn't, delete `~/accomplice-way-back` and
   find out what the launch agent is running before you go on.

   From here on, don't use `accomplice-debug`. Its `update` changes the old build, even when
   it then says nothing was stopped, and its `client` opens the wrong app after the switch.
   Don't update, rebuild or delete the old build yourself either. Only that build can read the
   old profile, and going back refuses to run if it has changed.

4. **Quit the Accomplice app, then stop the old service.** An open app can start the service
   again.

   ```sh
   tools/reingestion/switch.sh stop
   ```

   This can take two minutes. If it says the service is still running, check that the app is
   closed and run it again. Don't disconnect Slack in the old profile, and don't revoke its
   tokens. If the Mac restarts, the profile you last started comes back by itself, so run
   `stop` again.

5. **Start the new profile.** It also copies the local search model from the old profile,
   which saves a 1.2 GB download.

   ```sh
   tools/reingestion/switch.sh start
   ```

   It ends with a report. That must say `not started (Slack is not connected)`, 0 messages,
   and 0 on every AI line. Its last line is `NOT YET`, as expected. If anything else shows,
   [go back](#go-back).

6. **Decide the import depth now.** It is 30 days, and it can't change once Slack connects.
   For more, choose a number using [Time and size](#time-and-size), and run this with it:

   ```sh
   tools/reingestion/switch.sh depth 60
   ```

7. **Open the app.** This keeps its Terminal window busy, so use another window for later
   steps. The first time, it takes several minutes to build. macOS will probably ask for your
   login password so the new app can read Accomplice's Keychain item. Choose **Always Allow**.

   ```sh
   tools/reingestion/switch.sh app
   ```

8. **Connect Slack.** In first-run, choose Slack, then **I already have both tokens**. Paste
   the same **User OAuth Token** and **App-level token** as before. They are on the Slack
   app's pages, under **OAuth & Permissions** and **Basic Information**. Don't regenerate
   them, or the old profile stops working.

9. **Skip "Set up AI".** Leave it alone until the import passes.
   Manager, VIPs and topics are safe to fill in now or later.

10. **Leave the Mac awake and online.** `caffeinate -i` in a spare Terminal window does it. A
    restart or a dropped connection is fine, and the import carries on. Check on it with:

    ```sh
    tools/reingestion/switch.sh report
    ```

    Settings › Sources shows the same progress. The conversation list stays short, or nearly
    empty, until the import finishes. That is normal.

**If you chose the wrong depth,** quit the app and run this, then carry on from step 6. The
import begins again in another new folder.

```sh
tools/reingestion/switch.sh stop &&
  tools/reingestion/switch.sh start-over &&
  tools/reingestion/switch.sh start
```

**If you lose track,** `tools/reingestion/switch.sh status` says which profile is in use and
whether it is running.

## Check the result

Run the report. The last line must start with `PASS`. It only counts; it never prints
messages or names.

```sh
tools/reingestion/switch.sh report
```

- **Clean versions:** `WITHOUT a clean version` must be 0.
- **AI stayed off:** every AI line must be 0. Accomplice still makes search vectors on the Mac
  itself with the local model. That is free, sends nothing out, and isn't counted here.
- **Gaps:** `Gaps Slack would not fill` should be 0. If it isn't, Settings › Sources ›
  **Coverage details** lists the periods. The rest of the import is still good.
- **Blank messages:** `Clean but blank` counts messages that hold only something Accomplice
  can't read. Up to 1 in 100 is normal. More than that suggests a bug, so report it before
  you set everything else up.

### Look at a few messages

In the app, open **All conversations** and check that:

- no message says "Message unavailable";
- mentions show names, and channels show their names, not codes such as `U012AB3CD`;
- standard emoji show as pictures;
- a thread shows its replies in order;
- an edited message shows its latest text, and a deleted one doesn't appear;
- a message that is only a file shows the file's name.

## Go back

Everything the old profile had is still there, and it catches up with Slack when it starts.
Messages deleted in Slack while it was off stay visible in it. Edits to older messages can take
a day or more to arrive. Quit the app first, then:

```sh
cd "$HOME/accomplice-clean" &&
  tools/reingestion/switch.sh stop &&
  tools/reingestion/switch.sh go-back &&
  tools/reingestion/switch.sh app
```

It prints `The old profile is running.` and then opens the old build's app. Your old conversations, settings and views are there.

The new profile stays too. To return to it, quit the app and run this:

```sh
cd "$HOME/accomplice-clean" &&
  tools/reingestion/switch.sh stop &&
  tools/reingestion/switch.sh start
```

Don't delete the old folder, the old build or `~/accomplice-way-back` until
you have used the new profile for a while.

## Time and size

**These are estimates from made-up data**, measured on an Apple silicon Mac on 2026-12-22. Real
messages are longer or shorter, and real channels are busier or quieter.

| Made-up import | Messages | Places | Days | Time | Database |
| --- | --- | --- | --- | --- | --- |
| Small | 400 | 4 | 30 | 3 min | 11 MB |
| Large | 10,000 | 12 | 30 | 9 min | 109 MB |
| One unbroken conversation | 1,500 | 4 | 30 | 3 min | 484 MB |

- **Size:** roughly 110 MB for each 10,000 messages. The clean versions are about 13 MB of that.
  The search vectors are extra, at about 4 KB each, and were not measured. The model file is
  another 1.2 GB.
- **Time depends on channels and days, not messages.** Slack allows 40 history reads a minute,
  and each channel or direct message needs at least one read for each day. So the minutes are
  about **places × days ÷ 40**. For 200 places, 30 days is about 2.5 hours and 90 days is about
  7.5 hours. Busy days and threads add more reads.
- **Long unbroken conversations:** the 484 MB rehearsal predates #204. A channel run
  continues when the next gap is equal to or less than 45 minutes by default. On #204,
  jobs-off measurements show roughly proportional size and writer CPU for one run.
  The service import and live delivery measurements below use jobs on. Old
  rows remain on upgrade; check the report during the first trial hour.

### One-conversation measurement (#204)

Apple silicon macOS, Node 26.13.1. One channel, fixed clock, one synthetic text message
per minute, one CommonRecords transaction per message, production conversation and
grouping intake hooks. Newest-first uses the initial-history marker; oldest-first uses
ordinary intake with no marker. Jobs were enqueued but not started; no service, providers,
extra Slack records or model work. CPU is process user + system during intake (not setup,
count queries or connection close). The file was measured after closing the last
connection and checkpointing its WAL. Candidate sizes include both 0044 indexes.

| Writer | Delivery | Messages | Member-history rows | Database (decimal MB) | Intake CPU (s) |
| --- | --- | ---: | ---: | ---: | ---: |
| Main `53672ef` | Newest first | 1,500 | 1,125,750 | 484.04 | 189.31 |
| Main `53672ef` | Oldest first | 1,500 | 1,125,750 | 484.21 | 87.37 |
| Main `53672ef` | Newest first | 6,000 | 18,003,000 (extrapolated) | 7,741 (extrapolated) | 2,494 (extrapolated) |
| Main `53672ef` | Oldest first | 6,000 | 18,003,000 (extrapolated) | 7,744 (extrapolated) | 1,398 (extrapolated) |
| #204 | Newest first | 1,500 | 1,500 | 9.56 | 12.94 |
| #204 | Newest first | 6,000 | 6,000 | 31.26 | 53.02 |
| #204 | Oldest first | 1,500 | 1,500 | 9.39 | 15.06 |
| #204 | Oldest first | 6,000 | 6,000 | 30.49 | 57.39 |

The 6,000-message baseline was not run. Rows follow `n(n+1)/2`; the
byte estimate scales the measured 1,500-byte count by the ratio of those row counts
(the old audit rows dominated size). For CPU, repeat the operator's measured baseline
500→1,000 doubling factor twice: `49.0/13.5` newest first and `34.0/8.5` oldest first.
These are order-of-magnitude extrapolations, not service limits.

**Size:** 4× the input produced 4× the member-history rows and 3.27× / 3.25× the
candidate file bytes (newest / oldest). A fresh reimport avoids old redundant history;
installing 0044 does not reclaim it.

**Processor time:** 4× the input used 4.10× / 3.81× the controlled intake CPU. This
supports bounded structural intake, not proportional service CPU through settlement.
Grouping jobs still materialize parts; normal live intake can synchronously project and
reconcile the changed row.

**Wired service, jobs on:** measured on the finished build with `rehearse.mjs --one-conversation`,
newest first, until replies stopped growing. CPU is the whole process.

| Build | Messages | Member-history rows | Reply records | Database (decimal MB) | CPU (s) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Main `53672ef` | 1,500 | 1,110,823 | 374 | 687 | about 286 (one restart) |
| #204 | 1,500 | 1,500 | 374 | 23.6 | 181 |
| #204 | 3,000 | 3,000 | 749 | 45.8 | 409 |
| #204 | 6,000 | 6,000 | 1,499 | 107.1 | 3,221 |

Size grows in proportion. **Service CPU does not:** each `attention.judge.background`,
`conversations.refresh` and grouping pass rereads the whole conversation, and long imports run
about one pass for every few messages. In a 3,000-message profile, judging was 58% of CPU.
Main runs the same jobs. The owner scoped that cost out of #204. Live delivery has the same
cause: about 175 processor seconds for 300 back-to-back messages on both main and #204.
Grouping work also saves its input list (57,088 `conversation_grouping_support` rows, about
31 MB of the 107 MB), so that table will dominate well past 6,000 messages.

**Same result after interruption or upgrade:** with fixed made-up messages, these runs ended
with identical conversations, units and unit boundaries, and passed SQLite's integrity check:
main; #204; #204 killed (`kill -9`) at 402 and 906 of 1,500 messages; and a main database killed
at 706 and finished by #204. A one-conversation import killed at 510 and 1,105 also matched.

**Repeat on the trial host before reimport:**

1. Build with `pnpm nx run @accomplice/conversations:build`. For each matrix
   row, pass a nonexistent folder under a dedicated synthetic scratch root to
   `node tools/reingestion/measure-formation.mjs "$scratch/newest-1500" --order newest --messages 1500`.
   Repeat for `oldest` and 6,000 on the candidate. Copy the same driver into an
   archive of `53672ef`, install/build there, and run **only** 1,500 for both orders.
   Use the same toolchain and remove the dedicated folders afterward.
2. Build the service. Follow [Rehearse it](#rehearse-it), adding
   `--one-conversation --messages 1500` to the fresh-directory launch.
   For 6,000 use at least six places to satisfy the generator's size check.
   The fake workspace also has ten named records (including its thread and
   references), fake people and extra places; these are not in the controlled
   matrix. Leave the normal job worker enabled and fake Slack, AI and vectors
   isolated as in the rehearsal. Wait for import and derived jobs to settle,
   then stop and record the rehearsal CPU and file size.
3. For oldest-first settlement, use the made-up socket from
   `apps/service/src/sources/source-live.int.test.ts`: seed a typed empty channel,
   finish fixture history, and deliver one top-level synthetic message per minute
   in ascending source-time order via the live socket, not reversed history pages
   or direct inserts. Record CPU up to the last committed intake, after grouping,
   projection and Views reconcile settle, and the final checkpointed size. Report
   blocked model lanes separately; do not use real providers. Stop the fixture and
   delete its dedicated profiles.

The made-up Slack check was attempted here but failed to bind loopback (`listen EPERM`)
before starting a service, so the service figures above come from the host. Oldest-first
service settlement is not measured. No actual Slack or provider was contacted.

The same two pinned-main partition and address tests passed on the archived baseline
and on the candidate. The new choice and saved-view pin regression passed with
indexed and forced full placement, and its full-placement assertions passed on
archived main `53672ef`. The two unchanged emitted #201 cases in
`source-formation.int.test.ts` also passed in the focused round-two run.
Candidate Conversations, Attention, Views, Browse preparation and conversation
HTTP/reservation suites passed; the migration drift check found no additional SQL.
`pnpm verify` could not run static-unit, browser, integration or native-mac: the
sandbox refused pnpm's store operation lock. Packaging was not selected.

## Known limits

- **Plain-text messages keep `:shortcode:` text for good.** Slack sends some messages, often
  from bots, with no structure. `:shipit:` stays as typed.
- **No formatting in the app** until #154: bold and links show as plain text. Both are stored.
- **Custom emoji** show as pictures in message bodies when Slack grants `emoji:read`,
  Accomplice can prove workspace ownership for the reader, and a valid local download is
  available. Otherwise the app shows the exact `:shortcode:`.
- **List titles with AI off** use a short excerpt of the normalized message. Mentions
  use permitted names or neutral wording such as `@someone` and `#channel`. If
  there is no usable normalized excerpt, the title is `Conversation`.
- **People Slack no longer lists** show as an unknown person, not a name.
- **Deleted before the import** means gone. Slack doesn't return those messages, even if the
  old profile still has them.

## The tools

All are in `tools/reingestion/`. The first three work on real profiles. The rest refuse
anything but a rehearsal.

| File | What it does |
| --- | --- |
| `switch.sh` | Switches the launch agent between the old and new profile. Tested by `tools/verify/reingestion-switch.test.mjs`, on a Mac only. |
| `report.mjs` | Counts messages, clean versions, AI use and size. Read-only. |
| `set-depth.mjs` | Prechecks Slack connection and first-import state in one read-only snapshot, writes with a fresh receipt key, then checks the saved namespace record. |
| `rehearse.mjs` | Runs the built service on made-up Slack. `--stop` stops it. |
| `measure-formation.mjs` | Runs a synthetic, jobs-off CommonRecords stream into a new folder. |
| `connect-made-up-slack.mjs` | Connects the made-up workspace. |
| `check-made-up.mjs` | Checks the messages, and compares two profiles. |
| `show-app.mjs`, `app/` | Shows the real interface for a rehearsal. The Mac app itself can't be used, because it always follows the account's launch agent. |
| `made-up-slack.mjs` | The made-up workspace and the Slack replies. |

## Recipe v2 is not another import

A clean paired-body profile needs no second Slack import for #151. The v2 space
rebuilds from local normalized Markdown. Pre-paired history still needs the clean
import procedure above. Keep language AI off during upgrade rehearsal. Before
enabling paid routes, review ordinary admission costs per 1,000 messages: roughly
50–200 newly admitted pair calls, 0–100 initial split windows plus dirty cuts,
0–100 topic judgments and 0–100 outcomes under the example in the approved spec.
These are not caps or billing measurements. Rebuild and promotion use local work
for the default profile; count downstream title, property, summary, ask and attention
calls separately from those estimates. Report startup, rebuild, promotion and
downstream counts separately. Use the corresponding phase name as the optional
second argument to `report.mjs` to capture counts by recipe without printing source text.

Run both builds in fresh synthetic roots with `--messages 1500 --places 4 --one-conversation`.
After work settles, compare the two profiles with `check-made-up.mjs`, then compare
service user-plus-system CPU. Do not roll out on a structural difference, unexplained
paid call, or repeatable slowdown.

### #151 verification results

Both checks this section used to list as outstanding are done (2026-12-24, #219):

- **Before and after comparison**, AI off, 1,500 messages. Conversations were identical.

  | Service processor time | Before #151 | With #151 |
  | --- | --- | --- |
  | Without a topic | 98.2 s | 102.7 s |
  | With a topic | 124.5 s (Mac was busier) | 95.2 s |

- **Full verification.** Every CI job passed on the commit that merged, including the signed
  Mac package.

Isolated measurements of 750 and 1,500 messages in one conversation, with jobs off: placement
history grew one row per message, each pass read 6 and 12 batches, and a warm pass parsed
nothing. Processor time was 0.210 s cold and 0.003 s warm at 750, and 0.338 s and 0.007 s at
1,500.

### Invented custom emoji trial

Run the same `tools/reingestion/rehearse.mjs` workload in separate folders with and
without `--emoji-pictures`. Connect the invented source with the existing rehearsal
commands. The opt-in fixture serves a checked GIF and an alias through the development
transport; the default answers without the grant. Neither trial contacts Slack, an image
origin, or a model. Compare first layout and decode separately: no grant uses the
shortcode; a granted, published occurrence reserves 16 px before bytes finish. Reopen
after the first picture pass; publication never updates the already-open document.

Measure the same emoji-heavy preview, All near 1,000 conversations, import processor time
and database size in both folders. Record preview message/occurrence counts, All row and
attempt counts, imported messages, CPU used, and SQLite and WAL bytes separately. Measure
cache population separately from settled All and import. Report unmeasured combinations
rather than extrapolating from a tiny GIF or from the TypeScript fixture.

#### Build-round sample (2026-12-26)

The in-process measurement in `apps/service/src/preview-emoji.test.ts` can be
repeated with `ACCOMPLICE_EMOJI_MEASURE=1` and the service's Vitest unit project.
These are one-run comparisons with invented data and an empty versus populated
private cache, not claims about a real workspace:

| Sample | Empty cache | With pictures |
| --- | ---: | ---: |
| Emoji-heavy preview HTTP admission (128 messages; 123 approved descriptors) | 40.9 ms, 40.2 ms reader CPU | 35.5 ms, 35.0 ms reader CPU |
| All HTTP admission (1,000 conversations, 1,127 messages) | 121.4 ms, 12 turns, no restarts | 122.2 ms, 12 turns, no restarts |
| Shared import map-and-store processor (256 invented Slack messages, eight batches) | 414.5 ms CPU | 364.7 ms CPU |
| SQLite file / WAL at sample point | 3,653,632 / 4,157,112 bytes | 3,653,632 / 4,157,112 bytes |

The All sample injected 41 private commits after preparation. Its response, fence and
log head were unchanged; the 43-byte picture and catalog rows fit in the file/WAL
allocation already present. This does not estimate a full cache. The import sample is
the shared mapping and write path, not an end-to-end Slack import. Neither the HTTP
sample nor the client decode-gate unit tests measure browser first paint.

The pinned `pnpm verify` entry point started but could not run static-unit, browser,
integration or native-mac: the sandbox denied pnpm's store operation lock. Packaging
was unavailable on this host. Direct typecheck, lint, focused unit, migration-generation
and OpenAPI checks used the matching local dependency tree. The separate browser
attempt reached Chromium launch, but macOS denied its Mach-port registration; native
first paint and a signed Mac run remain unverified.
