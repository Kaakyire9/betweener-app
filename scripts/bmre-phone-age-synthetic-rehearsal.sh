#!/bin/sh
# Fixed, disposable rehearsal only: never use this script for real backups,
# real identities, customer media or production data. No inputs are accepted.
# A phone terminal and age tools must already be set up. The version check is
# not an authenticity check; obtain tools through a trusted package source.

set -eu
umask 077

fail() { printf '%s\n' "Rehearsal failed: $1" >&2; exit 1; }
[ "$#" -eq 0 ] || fail 'no arguments are accepted'
for tool in age age-keygen mktemp cmp dd wc rm rmdir; do
  command -v "$tool" >/dev/null 2>&1 || fail "missing required tool: $tool"
done

[ "$(age --version 2>/dev/null)" = 'v1.3.2' ] || fail 'unsupported age version'
[ "$(age-keygen --version 2>/dev/null)" = 'v1.3.2' ] || fail 'unsupported age-keygen version'

tmp_root=${TMPDIR:-/tmp}
workdir=$(mktemp -d "$tmp_root/bmre-age-synthetic.XXXXXXXX") || fail 'cannot create temporary directory'
cleanup() {
  case "$workdir" in
    "$tmp_root"/bmre-age-synthetic.*)
      rm -f -- "$workdir/source" "$workdir/key" "$workdir/wrong-key" \
        "$workdir/ciphertext" "$workdir/restored" "$workdir/wrong-output" \
        "$workdir/truncated" "$workdir/damaged-output"
      rmdir -- "$workdir" ;;
    *) printf '%s\n' 'Temporary directory did not match cleanup guard.' >&2 ;;
  esac
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# All paths and content are fixed under the private, newly created directory.
printf '%s\n' 'Synthetic test data only. No user media.' > "$workdir/source"
age-keygen -o "$workdir/key" >/dev/null 2>&1 || fail 'could not create disposable key'
age-keygen -o "$workdir/wrong-key" >/dev/null 2>&1 || fail 'could not create disposable wrong key'
recipient=$(age-keygen -y "$workdir/key" 2>/dev/null) || fail 'could not derive test recipient'
age -r "$recipient" -o "$workdir/ciphertext" "$workdir/source" >/dev/null 2>&1 || fail 'encryption failed'
age -d -i "$workdir/key" -o "$workdir/restored" "$workdir/ciphertext" >/dev/null 2>&1 || fail 'decryption failed'
cmp -s "$workdir/source" "$workdir/restored" || fail 'restored data differs'

if age -d -i "$workdir/wrong-key" -o "$workdir/wrong-output" "$workdir/ciphertext" >/dev/null 2>&1; then
  fail 'wrong key was accepted'
fi
bytes=$(wc -c < "$workdir/ciphertext")
[ "$bytes" -gt 1 ] || fail 'ciphertext unexpectedly short'
dd if="$workdir/ciphertext" of="$workdir/truncated" bs=1 count="$((bytes - 1))" 2>/dev/null || fail 'could not prepare damaged test'
if age -d -i "$workdir/key" -o "$workdir/damaged-output" "$workdir/truncated" >/dev/null 2>&1; then
  fail 'damaged ciphertext was accepted'
fi
cleanup
[ ! -e "$workdir" ] || fail 'temporary test files could not be removed'
trap - EXIT
printf '%s\n' 'PASS: synthetic round trip, wrong-key rejection and damaged-data rejection.'
printf '%s\n' 'Disposable test files removed. This did not test Bitwarden or a real backup.'
