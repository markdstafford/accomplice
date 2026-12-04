#!/bin/bash
# Resolve provider paths without using the caller's HOME or evaluating config.
set -euo pipefail
cd -- "$(/usr/bin/dirname -- "$0")/../.."
original_path="${PATH:-/usr/bin:/bin}"
node_pin=$(/bin/cat .node-version)
pnpm_bin=
node_bin=
fnm_provider=
rust_provider=
cargo_provider=
pnpm_store=
account_home=

if [[ "$(/usr/bin/uname -s)" == Darwin ]]; then
  account_home=$(/usr/bin/dscacheutil -q user -a uid "$(/usr/bin/id -u)" |
    /usr/bin/sed -n 's/^dir: //p')
  if [[ "$account_home" == /* && "$account_home" != *$'\n'* ]]; then
    config="$account_home/.config/accomplice/verify.conf"
    if [[ -f "$config" ]]; then
      while IFS= read -r line || [[ -n "$line" ]]; do
        case "$line" in ''|\#*) continue;; esac
        key=${line%%=*}
        value=${line#*=}
        if [[ "$value" != /* || "$value" == *:* || "$key" == "$line" ]]; then
          echo 'verify bootstrap: expected KEY=/absolute/path in verify.conf' >&2
          exit 1
        fi
        case "$key" in
          NODE_BIN) node_bin=$value ;;
          PNPM_BIN) pnpm_bin=$value ;;
          FNM_DIR) fnm_provider=$value ;;
          RUSTUP_HOME) rust_provider=$value ;;
          CARGO_HOME) cargo_provider=$value ;;
          PNPM_STORE) pnpm_store=$value ;;
          *) echo "verify bootstrap: unknown key in verify.conf: $key" >&2; exit 1 ;;
        esac
      done < "$config"
    fi
  fi
fi

if [[ "$account_home" == /* && "$account_home" != *$'\n'* ]]; then
  rust_provider=${rust_provider:-"${RUSTUP_HOME:-$account_home/.rustup}"}
fi
export PATH="${node_bin:+$node_bin:}${pnpm_bin:+$pnpm_bin:}${fnm_provider:+$fnm_provider/node-versions/v$node_pin/installation/bin:}$original_path"
export VERIFY_RUSTUP_PROVIDER="$rust_provider"
export VERIFY_CARGO_CACHE="${cargo_provider:+$cargo_provider/registry}"
export VERIFY_PNPM_STORE="$pnpm_store"
# --list is metadata only. A runnable check requires pinned Node.
fallback=
while IFS= read -r node; do
  [[ "$node" == /* && -x "$node" ]] || continue
  fallback=${fallback:-"$node"}
  if [[ "$("$node" --version 2>/dev/null)" == "v$node_pin" ]]; then
    exec "$node" tools/verify/verify.mjs "$@"
  fi
done < <(type -a -p node || true)
if [[ -n "$fallback" && "$#" == 1 && "$1" == --list ]]; then
  exec "$fallback" tools/verify/verify.mjs "$@"
fi
if [[ "$#" -ge 3 && ( "$1" == setup || "$1" == run ) ]]; then
  echo "$2: could not run — verify bootstrap requires Node $node_pin on PATH or in NODE_BIN/FNM_DIR" >&2
else
  echo "verify bootstrap: could not run — Node $node_pin is required on PATH or in NODE_BIN/FNM_DIR" >&2
fi
exit 1
