#!/bin/bash
set -euo pipefail
umask 077
test "$(uname -m)" = arm64
scratch=$(mktemp -d)
keychain="$scratch/package.keychain-db"
cleanup() {
  /usr/bin/security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT
pass=$(/usr/bin/openssl rand -hex 24)
name="Accomplice Disposable Signing $(uuidgen)"
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes \
  -subj "/CN=$name" -days 1 -addext 'extendedKeyUsage=codeSigning' \
  -keyout "$scratch/key.pem" -out "$scratch/cert.pem" >/dev/null 2>&1
/usr/bin/openssl pkcs12 -export -inkey "$scratch/key.pem" -in "$scratch/cert.pem" \
  -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -out "$scratch/signing.p12" \
  -passout "pass:$pass" >/dev/null
/usr/bin/security create-keychain -p "$pass" "$keychain" >/dev/null
/usr/bin/security unlock-keychain -p "$pass" "$keychain" >/dev/null
/usr/bin/security import "$scratch/signing.p12" -k "$keychain" -f pkcs12 \
  -P "$pass" -T /usr/bin/codesign >/dev/null
/usr/bin/security set-key-partition-list -S apple-tool:,apple:,codesign: -s \
  -k "$pass" "$keychain" >/dev/null

# Select only the disposable keychain. The explicit designated requirement
# pins the leaf; the script does not add certificate trust exceptions.
export ACCOMPLICE_SIGN_KEYCHAIN="$keychain" ACCOMPLICE_SIGN_IDENTITY="$name"
pnpm nx run mac:package
pnpm nx run service:bundle
node tools/mac/smoke-service.mjs image tools/mac/dist/package/Accomplice.dmg
