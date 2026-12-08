#!/bin/sh
# Asks for the production secrets and stores them on the server.
set -eu
cd "$(dirname "$0")"
umask 077
mkdir -p secrets

ask() {
  printf '%s: ' "$1" >&2
  stty -echo
  trap 'stty echo' EXIT
  read -r value
  stty echo
  printf '\n' >&2
  [ -n "$value" ] || { echo 'Nothing entered; stopping.' >&2; exit 1; }
}

ask 'Cloudflare TURN key ID'; id=$value
ask 'Cloudflare TURN key secret'; secret=$value
printf 'TURN_KEY_ID=%s\nTURN_KEY_API_TOKEN=%s\n' "$id" "$secret" > secrets/turn.env
echo 'Saved. Values are not shown.'
