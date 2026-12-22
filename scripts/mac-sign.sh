#!/bin/sh
# The macOS code signature. One lasting certificate keeps the permissions that macOS gave the app across updates; an
# ad-hoc signature is new in each build. APPLE_SIGNING_IDENTITY overrides the certificate.
# usage: mac-sign.sh identity            print the identity, "-" (ad-hoc) on a machine without the certificate
#        mac-sign.sh check               fail unless a real identity signs without a prompt
#        mac-sign.sh sign <id> <file>    sign one binary under a fixed identifier
set -eu
cert="duckdock self-signed"
usage="usage: mac-sign.sh identity | check | sign <id> <file>"

identity() {
  if [ -n "${APPLE_SIGNING_IDENTITY:-}" ]; then
    echo "$APPLE_SIGNING_IDENTITY"
  elif security find-identity -p codesigning | grep -qF "\"$cert\""; then
    echo "$cert"
  else
    echo "mac-sign: no \"$cert\" certificate, the signature is ad-hoc" >&2
    echo -
  fi
}

case "${1:-} $#" in
  "identity 1") identity ;;
  "check 1")
    id=$(identity)
    [ "$id" != - ] || exit 1
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    cp /bin/ls "$tmp/probe"
    codesign --force -s "$id" "$tmp/probe"
    ;;
  "sign 3") codesign --force --identifier "$2" -s "$(identity)" "$3" ;;
  *) echo "$usage" >&2; exit 2 ;;
esac
