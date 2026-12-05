#!/usr/bin/env bash
# EP09 test page: print the SHA-256 of the HTML served at /torva-volt-20.
# Run it before Agent Run #1 and again after Run #3: the two hashes must match.
#
# usage: bash scripts/ep09-page-hash.sh [base-url]
#   base-url defaults to https://iamahmedfarid.com (pass a preview origin to check that instead)
set -euo pipefail

BASE="${1:-https://iamahmedfarid.com}"
URL="${BASE%/}/torva-volt-20"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

# -f: fail on any HTTP error; -L: follow redirects; no --compressed, so the bytes are the HTML itself.
CODE="$(curl -sSL -f -H 'Cache-Control: no-cache' -o "$TMP" -w '%{http_code}' "$URL")"
HASH="$(shasum -a 256 "$TMP" | cut -d' ' -f1)"
BYTES="$(wc -c < "$TMP" | tr -d ' ')"

echo "url:     $URL"
echo "status:  $CODE, $BYTES bytes, fetched $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "sha256:  $HASH"

# Compare with the committed file when run from a checkout.
REPO_FILE="$(cd "$(dirname "$0")/.." && pwd)/torva-volt-20.html"
if [ -f "$REPO_FILE" ]; then
  LOCAL="$(shasum -a 256 "$REPO_FILE" | cut -d' ' -f1)"
  if [ "$LOCAL" = "$HASH" ]; then echo "repo:    matches torva-volt-20.html"; else echo "repo:    DIFFERS from torva-volt-20.html ($LOCAL)"; fi
fi
