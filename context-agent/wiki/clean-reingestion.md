# Clean reingestion

How to start a new, empty profile and import Slack again, so that every message has the clean
version from #147. Messages saved before #147 have none and show "Message unavailable."

There are two halves. [Rehearse it](#rehearse-it) uses a made-up Slack workspace and can't
touch a real profile. [Do it for real](#do-it-for-real) replaces the profile that is running.
A profile is one data folder: the database, its logs and the local search model.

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
- **Import depth is fixed when Slack connects.** It is 30 days unless you change it first.
- **#151 should not need a second Slack import.** Each message keeps its original structure
  beside the clean version, so a later change to the clean text can be made locally. But the
  new text would change what the AI sees, so it would sort and summarize again. Keep AI off
  until #151 lands, or you pay for that work twice.

## Rehearse it

You need this repository checked out with the pinned Node and pnpm (see
[commands](commands.md)). Everything here is made up. The rehearsal service has its own folder,
port, password and lock. It has no network, and can't call Slack or a model.

Run every command from the root of the checkout. Allow about 10 minutes.

1. Build the service, then choose an empty place for the rehearsal. It must be outside
   `~/Library`.

   ```sh
   pnpm install --frozen-lockfile
   pnpm nx run @accomplice/service:build
   REHEARSAL="$(mktemp -d)"; echo "$REHEARSAL"
   ```

   Use the same `$REHEARSAL` in every step. If you open a new terminal, set it again to the
   path that was printed.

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

   The report says `not started`, with 0 messages and 0 on every AI line. That is the proof
   that nothing came along. Then the depth is set to 35 days and Slack connects.

6. Interrupt the import once. After about a minute, stop the service and start it again. The
   import carries on where it was. Don't connect Slack again.

   ```sh
   sleep 60
   node tools/reingestion/rehearse.mjs "$REHEARSAL/new" --stop
   node tools/reingestion/rehearse.mjs "$REHEARSAL/new" >> "$REHEARSAL/new.log" 2>&1 &
   ```

7. Wait for `PASS` again, as in step 3. Allow 4 to 5 minutes.

   ```sh
   node tools/reingestion/report.mjs "$REHEARSAL/new/profile"
   ```

   Check that `WITHOUT a clean version` is 0, `Gaps Slack would not fill` is 0, `Depth (days)`
   is 35, and every AI line is 0.

8. Check the messages themselves, and that both imports gave the same result. The last line
   is `PASS: the made-up import is right.`

   ```sh
   node tools/reingestion/check-made-up.mjs "$REHEARSAL/new/profile" "$REHEARSAL/old/profile"
   ```

9. Look at it. This shows the real interface in a browser, connected only to the rehearsal.
   Open the address it prints. Skip each first-run step, choose **Finish**, then
   choose **All conversations** in the left column.

   ```sh
   node tools/reingestion/show-app.mjs "$REHEARSAL/new/profile"
   ```

   Open the conversation titled `Build *passed*`. It is in the channel `launch` and has five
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

The owner runs these in Terminal, not an agent. Steps 5 and 6 stop the running service and
write a launch agent, and the Mac's security software can quarantine an agent session that
does that. Those steps can't be rehearsed without replacing the running profile. Their
commands are the ones already used to install the service.

1. **Name both profiles.** Use the same Terminal window for all the steps.

   ```sh
   PLIST="$HOME/Library/LaunchAgents/com.accomplice.service.dev.plist"
   OLD="$(/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:ACCOMPLICE_DATA_DIR' "$PLIST")"
   NEW="$HOME/Library/Application Support/Accomplice-clean-$(date +%Y%m%d)"
   echo "$OLD"; echo "$NEW"; ls -d "$NEW"
   /usr/libexec/PlistBuddy -c 'Print :ProgramArguments:1' "$PLIST"
   ```

   `ls` must say `No such file or directory`. The last line is the old build. Don't update,
   rebuild or delete that checkout while you may still want to go back. In particular, don't
   run `accomplice-debug update`.

2. **Build the new version in its own checkout.** The old service keeps running.

   ```sh
   git clone https://github.com/markdstafford/accomplice.git "$HOME/accomplice-clean"
   cd "$HOME/accomplice-clean"
   eval "$(fnm env)"; fnm use --install-if-missing
   pnpm install --frozen-lockfile
   pnpm nx run-many -t build
   ```

3. **Note the old import depth**, and write down any settings you want to set again.

   ```sh
   node tools/reingestion/report.mjs "$OLD"
   ```

4. **Save the way back.** This copies the old launch agent file.

   ```sh
   mkdir -m 700 "$HOME/accomplice-way-back"
   cp -p "$PLIST" "$HOME/accomplice-way-back/"
   ```

5. **Stop the old service.** Quit the Accomplice app first. Repeat the second command until
   it prints nothing, which can take up to two minutes.

   ```sh
   launchctl kill SIGTERM "gui/$(id -u)/com.accomplice.service.dev"
   lsof -nP -iTCP:43127 -sTCP:LISTEN
   ```

   Don't disconnect Slack in the old profile, and don't revoke its tokens.

6. **Start the new profile.** The first two lines copy the local search model, which saves a
   1.2 GB download. The model is the same file in both.

   ```sh
   mkdir -m 700 "$NEW" "$NEW/models"
   cp "$OLD"/models/*.gguf "$NEW/models/"
   ACCOMPLICE_DATA_DIR="$NEW" pnpm nx run service:install-agent
   sleep 15; node tools/reingestion/report.mjs "$NEW"
   ```

   The report must say `not started`, 0 messages, and 0 on every AI line. If it doesn't, stop
   and [go back](#go-back).

7. **Set the import depth now**, if you want more than 30 days. It can't change later. See
   [Time and size](#time-and-size) before choosing a large number.

   ```sh
   node tools/reingestion/set-depth.mjs "$NEW" 90
   ```

8. **Connect Slack.** Start the app from the new checkout with `pnpm nx run mac:dev`. In
   first-run, choose Slack, then **I already have both tokens**. Paste the same **User OAuth
   Token** and **App-level token** as before. They are on the Slack app's pages, under
   **OAuth & Permissions** and **Basic Information**. Don't regenerate them, or the old
   profile stops working.

9. **Skip "Set up AI".** Leave it alone until the import passes, and preferably until #151.

10. **Leave the Mac awake and online.** `caffeinate -i` in a spare Terminal window does it. A
    restart or a dropped connection is fine, and the import carries on. Check it with the
    report from step 6. Settings › Sources shows the same progress. The
    conversation list stays short, or nearly empty, until the import finishes. That is normal.

## Check the result

Run the report. The last line must start with `PASS`. It only counts; it never prints
messages or names.

```sh
node tools/reingestion/report.mjs "$NEW"
```

- **Clean versions:** `WITHOUT a clean version` must be 0.
- **AI stayed off:** every AI line must be 0. Accomplice still makes search vectors on the Mac
  itself with the local model. That is free, sends nothing out, and isn't counted here.
- **Gaps:** `Gaps Slack would not fill` should be 0. If it isn't, Settings › Sources ›
  **Coverage details** lists the periods. The rest of the import is still good.
- **Blank messages:** a few are normal, for messages that hold only something Accomplice can't
  read. If it is more than about 1 in 100, tell the owner before going on.

### Look at a few messages

In the app, open **All conversations** and check that:

- no message says "Message unavailable";
- mentions show names, and channels show their names, not codes such as `U012AB3CD`;
- standard emoji show as pictures;
- a thread shows its replies in order;
- an edited message shows its latest text, and a deleted one doesn't appear;
- a message that is only a file shows the file's name.

## Go back

This loses nothing in the old profile. It catches up with Slack when it starts. Quit the app
first.

```sh
PLIST="$HOME/Library/LaunchAgents/com.accomplice.service.dev.plist"
launchctl kill SIGTERM "gui/$(id -u)/com.accomplice.service.dev"
lsof -nP -iTCP:43127 -sTCP:LISTEN
```

Repeat the last line until it prints nothing. Then put the old launch agent back:

```sh
launchctl bootout "gui/$(id -u)/com.accomplice.service.dev"
cp -p "$HOME/accomplice-way-back/com.accomplice.service.dev.plist" "$PLIST"
launchctl bootstrap "gui/$(id -u)" "$PLIST"
```

Start the app from the old checkout. The new profile's folder stays, and you can return to it
by repeating step 6 without its first two lines. Don't delete the old folder until you have
used the new profile for a while.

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
- **Long unbroken conversations cost far more.** A conversation continues while gaps stay
  under 45 minutes. In a channel that posts all day and night, such as build alerts, space and
  work grow with the square of its length: 1,500 messages took 484 MB, and 3,000 would take
  about 2 GB. Have at least 20 GB free, and check the size in the report during the first
  hour. The result is still correct.

## Known limits

- **Plain-text messages keep `:shortcode:` text for good.** Slack sends some messages, often
  from bots, with no structure. `:shipit:` stays as typed.
- **No formatting in the app** until #154: bold and links show as plain text. Both are stored.
- **Custom emoji** show as their `:shortcode:` text in the app for now. They are stored properly.
- **Raw codes in list titles:** with AI off, a title is the start of the message as Slack sent
  it, so it can show `<@U012AB3CD>`. The message itself shows the name.
- **People Slack no longer lists** show as an unknown person, not a name.
- **Deleted before the import** means gone. Slack doesn't return those messages, even if the
  old profile still has them.

## The tools

All are in `tools/reingestion/`. The first two work on any profile. The rest refuse anything
but a rehearsal.

| File | What it does |
| --- | --- |
| `report.mjs` | Counts messages, clean versions, AI use and size. Read-only. |
| `set-depth.mjs` | Sets the import depth, and refuses once the import has started. |
| `rehearse.mjs` | Runs the built service on made-up Slack. `--stop` stops it. |
| `connect-made-up-slack.mjs` | Connects the made-up workspace. |
| `check-made-up.mjs` | Checks the messages, and compares two profiles. |
| `show-app.mjs`, `app/` | Shows the real interface for a rehearsal. The Mac app itself can't be used, because it always follows the account's launch agent. |
| `made-up-slack.mjs` | The made-up workspace and the Slack replies. |
