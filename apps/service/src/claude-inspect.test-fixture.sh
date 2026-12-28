#!/bin/sh
# A fake Claude Code executable. Record only the username after the allowlist checks.
fixture_dir=${0%/*}
if [ "$*" = '--version' ] || [ -n "${CLAUDE_CONFIG_DIR-}" ]; then
  [ -z "${DISABLE_AUTOUPDATER+x}${DISABLE_UPDATES+x}" ] || exit 68
  [ "${CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC-}" = 1 ] || exit 68
  [ -d "${CLAUDE_CONFIG_DIR-}" ] || exit 67
fi
case "$*" in
  --version)
    printf '%s\n' '12.10.1000 (Claude Code)'
    exit 0
    ;;
  '--setting-sources  auth status --json') mode=auth ;;
  '--model claude-haiku-5-5') mode=sdk ;;
  *) exit 63 ;;
esac

IFS= read -r expected_user < "$fixture_dir/expected-user" || exit 63
[ -n "$expected_user" ] && [ "${USER-}" = "$expected_user" ] || exit 64
[ "$PATH" = /usr/bin:/bin:/usr/sbin:/sbin ] || exit 65
[ -z "${LOGNAME+x}${ANTHROPIC_API_KEY+x}${ANTHROPIC_AUTH_TOKEN+x}${CLAUDE_CODE_USE_BEDROCK+x}${ANTHROPIC_BASE_URL+x}${HTTPS_PROXY+x}${HTTP_PROXY+x}${ALL_PROXY+x}" ] || exit 65

case "${CLAUDE_CONFIG_DIR-}" in
  */claude-sign-ins/usual/config) [ -d "$CLAUDE_CONFIG_DIR" ] || exit 67 ;;
  *) exit 67 ;;
esac

printf '%s\n' "$USER" > "$fixture_dir/$mode-user" || exit 66
if [ "$mode" = auth ]; then
  printf '%s\n' '{"loggedIn":true,"apiProvider":"firstParty","authMethod":"oauth","subscriptionType":"Team","email":"sample@example.test","orgId":"fixture-id","orgName":"Sample team"}'
fi
