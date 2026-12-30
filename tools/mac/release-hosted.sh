#!/bin/bash
# Invoked only by the protected main workflow's disposable hosted jobs.
set -euo pipefail
umask 077
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "$(uname -m)" == arm64 ]] || exit 1
[[ "$#" == 4 ]] || exit 1
phase="$1" tag="$2" commit="$3" destination="$4"
case "$phase" in
  rehearse | build)
    [[ "${GITHUB_WORKFLOW_REF:-}" == markdstafford/accomplice/.github/workflows/release-mac.yml@refs/heads/main ]] || exit 1 ;;
  trial)
    [[ "${GITHUB_WORKFLOW_REF:-}" == markdstafford/accomplice/.github/workflows/rehearse-mac-update.yml@refs/heads/main &&
       "${GITHUB_ACTOR:-}" == markdstafford && "${AUTHORIZED_DISPOSABLE_TRUST:-}" == true ]] || exit 1 ;;
  *) exit 1 ;;
esac
unset ACCOMPLICE_TRIAL_TRUST
scratch="$(mktemp -d "$RUNNER_TEMP/accomplice-release.XXXXXX")"
export RELEASE_SCRATCH="$scratch" ACCOMPLICE_IMAGE_TEMP="$scratch/mounts"
mkdir -m 700 "$ACCOMPLICE_IMAGE_TEMP" "$scratch/home"
export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}" RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
export HOME="$scratch/home"
mkdir -p "$HOME/Library/Preferences"
keychain="$scratch/signing.keychain-db"
original=()
restore=false
cleanup() {
  local status=$?
  local mount
  for mount in "$ACCOMPLICE_IMAGE_TEMP"/accomplice-image-*; do
    [[ ! -d "$mount" ]] || /usr/bin/hdiutil detach "$mount" -force || status=1
  done
  if "$restore"; then
    /usr/bin/security list-keychains -d user -s ${original[@]+"${original[@]}"} || status=1
  fi
  if [[ -e "$keychain" ]]; then /usr/bin/security delete-keychain "$keychain" || status=1; fi
  # Only the job's disposable disk may contain these files. Do not recurse
  # into mounts: detach above, and delete private key material explicitly.
  for file in "$scratch"/{signing.p12,leaf.key,updater.key}; do
    if [[ -f "$file" ]]; then /bin/rm "$file"; fi
  done
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

search="$(/usr/bin/security list-keychains -d user)"
while IFS= read -r line; do
  [[ -z "$line" ]] && continue
  [[ "$line" =~ ^[[:space:]]*\"(.*)\"[[:space:]]*$ ]] || exit 1
  original+=("${BASH_REMATCH[1]}")
done <<< "$search"

pass="$(/usr/bin/openssl rand -hex 24)"
if [[ "$phase" != build ]]; then
  name="Accomplice Rehearsal $(uuidgen)"
  printf '%s\n' '[req]' 'distinguished_name = dn' 'x509_extensions = codesign' \
    '[dn]' '[codesign]' 'keyUsage = digitalSignature' \
    'extendedKeyUsage = codeSigning' > "$scratch/openssl.cnf"
  days=1
  [[ "$phase" != trial ]] || days=14
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes \
    -config "$scratch/openssl.cnf" -subj "/CN=$name" -days "$days" \
    -keyout "$scratch/leaf.key" -out "$scratch/leaf.crt" 2>"$scratch/openssl.log" ||
    { cat "$scratch/openssl.log" >&2; exit 1; }
  /usr/bin/openssl pkcs12 -export -inkey "$scratch/leaf.key" -in "$scratch/leaf.crt" \
    -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -out "$scratch/signing.p12" -passout "pass:$pass"
  export ACCOMPLICE_SIGN_IDENTITY="$name"
  identity_password="$pass"
else
  printf '%s' "${MAC_SIGNING_P12:?Missing signing identity export}" | /usr/bin/base64 -D > "$scratch/signing.p12"
  identity_password="${MAC_SIGNING_PASSWORD:?Missing signing export password}"
  unset MAC_SIGNING_P12 MAC_SIGNING_PASSWORD
  export ACCOMPLICE_SIGN_IDENTITY="$(node -p 'require("./tools/mac/release-trust.json").signingLeaf')"
fi

restore=true
/usr/bin/security create-keychain -p "$pass" "$keychain"
/usr/bin/security list-keychains -d user -s "$keychain"
/usr/bin/security unlock-keychain -p "$pass" "$keychain"
/usr/bin/security set-keychain-settings -lut 7200 "$keychain"
/usr/bin/security import "$scratch/signing.p12" -k "$keychain" -f pkcs12 \
  -P "$identity_password" -T /usr/bin/codesign >/dev/null
/usr/bin/security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pass" "$keychain" >/dev/null
/bin/rm "$scratch/signing.p12"
unset identity_password pass
export ACCOMPLICE_SIGN_KEYCHAIN="$keychain"

if [[ "$phase" != build ]]; then
  node --test tools/mac/release.test.mjs
  # The existing packager creates the disposable seed without any owner's app.
  export ACCOMPLICE_RELEASE_VERSION=1.0.0
  pnpm nx run mac:package --args=--no-earlier-install
  /bin/cp tools/mac/dist/package/Accomplice.dmg "$scratch/seed.dmg"
  cargo-tauri signer generate --ci --write-keys "$scratch/updater.key"
  export TAURI_SIGNING_PRIVATE_KEY="$(cat "$scratch/updater.key")"
  export PREFLIGHT_UPDATER_PUBLIC_KEY="$scratch/updater.key.pub"
  if [[ "$phase" == trial ]]; then
    node tools/mac/release-pipeline.mjs trial "$commit" "$scratch/seed.dmg" "$destination"
  else
    node tools/mac/release-pipeline.mjs rehearse "$tag" "$commit" "$scratch/seed.dmg"
  fi
else
  node tools/mac/release-pipeline.mjs build "$tag" "$commit" "$destination"
fi
