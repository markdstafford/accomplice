#!/bin/sh
# A fake Claude Code. Someone signs in when a test writes an email to `browser`.
config=${CLAUDE_CONFIG_DIR:?}
[ -z "${DISABLE_AUTOUPDATER+x}${DISABLE_UPDATES+x}${CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC+x}" ] || exit 68
[ -d "$config" ] || exit 67
case "$*" in
  --version) printf '%s\n' '12.10.1000 (Claude Code)' ;;
  'auth login --claudeai')
    [ ! -e "$HOME/stubborn" ] || trap '' TERM
    printf '%s' "$$" > "$config/pid"
    while ! IFS= read -r email < "$config/../browser"; do :; done
    printf '%s' "$email" > "$config/signed-in"
    ;;
  'auth logout')
    [ ! -e "$HOME/offline" ] || exit 1
    printf '%s\n' "$config" >> "$HOME/logouts"
    rm -f "$config/signed-in"
    ;;
  '--setting-sources  auth status --json')
    if [ ! -f "$config/signed-in" ]; then
      printf '%s\n' '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}'
      exit 1
    fi
    printf '{"loggedIn":true,"email":"%s"}\n' "$(cat "$config/signed-in")"
    ;;
  *) exit 63 ;;
esac
