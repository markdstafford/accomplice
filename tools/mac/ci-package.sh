#!/bin/bash
set -euo pipefail
umask 077
test "$(uname -m)" = arm64
scratch=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/accomplice-ci.XXXXXX")
keychain="$scratch/package.keychain-db"
mounts="$scratch/mounts"
mkdir "$mounts"
original_keychains=()
restore_search_list=false
cleanup() {
  local status=$?
  local mount
  # mountedImage has normal cleanup; this is the fallback if the job is
  # interrupted or a detach fails. Never touch mounts outside this job.
  for mount in "$mounts"/accomplice-image-*; do
    [[ -d "$mount" ]] || continue
    if ! rmdir "$mount" 2>/dev/null; then
      /usr/bin/hdiutil detach "$mount" >/dev/null 2>&1 ||
        /usr/bin/hdiutil detach -force "$mount" >/dev/null 2>&1 ||
        { echo 'Could not detach the package test image.' >&2; status=1; }
    fi
  done
  if [[ "$restore_search_list" == true ]]; then
    /usr/bin/security list-keychains -d user -s ${original_keychains[@]+"${original_keychains[@]}"} ||
      { echo 'Could not restore the user keychain search list.' >&2; status=1; }
  fi
  /usr/bin/security delete-keychain "$keychain" >/dev/null 2>&1 || true
  # Do not recurse into a mount left behind by a failed detach.
  for mount in "$mounts"/accomplice-image-*; do
    [[ ! -d "$mount" ]] || rmdir "$mount" || exit 1
  done
  rm -rf "$scratch"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Record the list before creating the keychain: security can add newly
# created keychains to the search list itself.
search=$(/usr/bin/security list-keychains -d user)
while IFS= read -r line; do
  [[ -n "$line" ]] || continue
  if [[ "$line" =~ ^[[:space:]]*\"(.*)\"[[:space:]]*$ ]]; then
    original_keychains+=("${BASH_REMATCH[1]}")
  else
    echo 'Could not read the user keychain search list.' >&2
    exit 1
  fi
done <<< "$search"

pass=$(/usr/bin/openssl rand -hex 24)
# An X.509 common name holds at most 64 characters, and the UUID takes 36.
name="Accomplice CI Signing $(uuidgen)"
test "${#name}" -le 64
printf '%s\n' '[req]' 'distinguished_name = dn' 'x509_extensions = codesign' \
  '[dn]' '[codesign]' 'keyUsage = digitalSignature' \
  'extendedKeyUsage = codeSigning' > "$scratch/openssl.cnf"
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes \
  -config "$scratch/openssl.cnf" -subj "/CN=$name" -days 1 \
  -keyout "$scratch/key.pem" -out "$scratch/cert.pem" >/dev/null 2>"$scratch/req.log" ||
  { cat "$scratch/req.log" >&2; echo 'Could not create the signing certificate.' >&2; exit 1; }
/usr/bin/openssl pkcs12 -export -inkey "$scratch/key.pem" -in "$scratch/cert.pem" \
  -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -out "$scratch/signing.p12" \
  -passout "pass:$pass" >/dev/null
restore_search_list=true
/usr/bin/security create-keychain -p "$pass" "$keychain" >/dev/null
/usr/bin/security list-keychains -d user -s "$keychain" ${original_keychains[@]+"${original_keychains[@]}"}
/usr/bin/security unlock-keychain -p "$pass" "$keychain" >/dev/null
/usr/bin/security set-keychain-settings -lut 3600 "$keychain"
/usr/bin/security import "$scratch/signing.p12" -k "$keychain" -f pkcs12 \
  -P "$pass" -T /usr/bin/codesign >/dev/null
/usr/bin/security set-key-partition-list -S apple-tool:,apple:,codesign: -s \
  -k "$pass" "$keychain" >/dev/null

# Restrict identity selection to the disposable keychain. The designated
# requirement pins its leaf; this does not add permanent trust settings.
export ACCOMPLICE_SIGN_KEYCHAIN="$keychain" ACCOMPLICE_SIGN_IDENTITY="$name"
export ACCOMPLICE_IMAGE_TEMP="$mounts"
pnpm nx run mac:package
pnpm nx run service:bundle
node tools/mac/smoke-service.mjs image tools/mac/dist/package/Accomplice.dmg
